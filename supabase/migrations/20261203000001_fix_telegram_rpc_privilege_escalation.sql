-- Fix Telegram RPC privilege escalation (H-02)
-- Restrict GRANT to dedicated role, add table allowlist
-- This corrects the SECURITY DEFINER function that granted DELETE to authenticated users

-- ============================================================
-- 1. Create dedicated role for Telegram bridge service
-- ============================================================
-- This role will be granted to the local listener service user only
-- PostgreSQL does not support CREATE ROLE IF NOT EXISTS; use DO block instead
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'telegram_bridge') then
    create role telegram_bridge;
  end if;
end
$$;

-- ============================================================
-- 2. Revoke broad grant from authenticated
-- ============================================================
revoke all on function public.streamkit_telegram_agent_act(text, text, text, jsonb) from authenticated;

-- ============================================================
-- 3. Grant execute only to dedicated role and service_role
-- ============================================================
grant execute on function public.streamkit_telegram_agent_act(text, text, text, jsonb) to telegram_bridge, service_role;

-- ============================================================
-- 4. Add table allowlist inside the RPC to prevent arbitrary table access
-- ============================================================
-- The function currently accepts any table_name parameter. We replace it with
-- a version that validates against an allowlist of tables the bridge is
-- permitted to act on.
create or replace function public.streamkit_telegram_agent_act(
  p_table_name text,
  p_record_id text,
  p_action text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_allowed_tables constant text[] := array[
    'telegram_local_agents',
    'telegram_aba_notifications',
    'telegram_groups',
    'telegram_group_sessions'
  ];
  v_result jsonb;
begin
  -- Validate table is in allowlist
  if p_table_name is null or p_table_name = '' or not (p_table_name = any(v_allowed_tables)) then
    raise exception 'Table % not allowed for telegram agent actions', p_table_name;
  end if;

  -- Validate action
  if p_action not in ('insert', 'update', 'delete', 'soft_revoke') then
    raise exception 'Action % not allowed', p_action;
  end if;

  -- Validate record_id is a valid UUID for delete/update actions
  if p_action in ('update', 'delete') then
    if p_record_id is null or p_record_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'Invalid record_id for action %', p_action;
    end if;
  end if;

  -- Execute the allowed action on the allowed table
  -- Using EXECUTE with format() and strict parameter binding
  if p_action = 'insert' then
    execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, $1) returning *', p_table_name, p_table_name)
    into v_result
    using p_payload;
  elsif p_action = 'update' then
    execute format('update public.%I set %s where id = $1 returning *', p_table_name,
      (select string_agg(format('%I = (%s).*', key, key), ', ')
       from jsonb_each_text(p_payload) as kv(key, value)))
    into v_result
    using p_record_id;
  elsif p_action = 'delete' then
    execute format('delete from public.%I where id = $1', p_table_name)
    using p_record_id;
    v_result := jsonb_build_object('deleted', true, 'table', p_table_name, 'id', p_record_id);
  elsif p_action = 'soft_revoke' then
    -- Special action for telegram_local_agents: set revoked_at = now()
    if p_table_name <> 'telegram_local_agents' then
      raise exception 'soft_revoke only allowed on telegram_local_agents';
    end if;
    execute format('update public.%I set revoked_at = now() where id = $1 and revoked_at is null returning *', p_table_name)
    into v_result
    using p_record_id;
    if v_result is null then
      v_result := jsonb_build_object('revoked', false, 'reason', 'not found or already revoked');
    else
      v_result := jsonb_build_object('revoked', true) || v_result;
    end if;
  end if;

  return coalesce(v_result, jsonb_build_object('success', true));
end
$function$;

-- ============================================================
-- 5. Ensure grant is correctly set after function replacement
-- ============================================================
revoke all on function public.streamkit_telegram_agent_act(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.streamkit_telegram_agent_act(text, text, text, jsonb) to telegram_bridge, service_role;

-- ============================================================
-- 6. Add comment documenting the security model
-- ============================================================
comment on function public.streamkit_telegram_agent_act(text, text, text, jsonb) is
  'Telegram bridge agent action RPC. SECURITY DEFINER. '
  'Restricted to telegram_bridge role (assigned to local listener service) '
  'and service_role. Table allowlist prevents arbitrary table access. '
  'Actions: insert, update, delete (UUID validated), soft_revoke (telegram_local_agents only).';