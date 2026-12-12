-- Add token rotation support to streamkit_overlay_credentials (Audit Lead 2)
-- This enables rotating overlay tokens without breaking active OBS sources

-- 1. Add rotation tracking column
alter table public.streamkit_overlay_credentials
  add column if not exists rotation_version integer default 0 not null;

-- 2. Add rotation timestamp
alter table public.streamkit_overlay_credentials
  add column if not exists rotated_at timestamptz;

-- 3. Create RPC to rotate a creator's overlay token
create or replace function public.streamkit_rotate_overlay_token(p_creator_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new_token text;
  v_old_token text;
  v_creator_uid uuid;
begin
  -- Enforce that only the creator may rotate their own token
  select auth.uid() into v_creator_uid;
  if v_creator_id is distinct from v_creator_uid then
    raise exception 'Forbidden: may only rotate your own overlay token using streamkit_rotate_overlay_token';
  end if;

  -- Generate a new token
  v_new_token := gen_random_uuid()::text;

  -- Update the credential with new token and rotation version
  update public.streamkit_overlay_credentials
  set token = v_new_token,
      rotation_version = rotation_version + 1,
      rotated_at = now()
  where creator_id = p_creator_id;

  -- Return the new token
  return v_new_token;
end
$$;

revoke all on function public.streamkit_rotate_overlay_token(uuid) from public;
grant execute on function public.streamkit_rotate_overlay_token(uuid) to authenticated;

-- 4. Create RPC to get current active token for a creator
create or replace function public.streamkit_get_active_overlay_token(p_creator_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
begin
  return (
    select token
    from public.streamkit_overlay_credentials
    where creator_id = p_creator_id
    order by rotation_version desc, rotated_at desc
    limit 1
  );
end
$function$;

revoke all on function public.streamkit_get_active_overlay_token(uuid) from public;
grant execute on function public.streamkit_get_active_overlay_token(uuid) to authenticated;

-- 5. Add comment documenting the rotation model
comment on column public.streamkit_overlay_credentials.rotation_version is 'Incremented each time token is rotated; highest version is the active token';
comment on column public.streamkit_overlay_credentials.rotated_at is 'Timestamp of last rotation';

-- 6. Notify PostgREST to reload schema
notify pgrst, 'reload schema';