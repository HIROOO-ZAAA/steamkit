begin;

create or replace function public.spend_fan_points(
  p_creator_id uuid,
  p_redeem_id uuid,
  p_subscriber_id uuid,
  p_input_text text,
  p_input_data jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_redeem public.redeems%rowtype;
  v_fan_points public.fan_points%rowtype;
  v_claim public.redeem_claims%rowtype;
  v_creator_id uuid;
  v_cooldown_blocked boolean := false;
  v_stream_limit_ok boolean := true;
  v_user_limit_ok boolean := true;
begin
  select * into v_redeem
  from public.redeems
  where id = p_redeem_id
  for update;

  if not found then
    raise exception 'Redeem not found';
  end if;

  if v_redeem.status <> 'active' then
    raise exception 'Redeem not active';
  end if;

  v_creator_id := v_redeem.creator_id;

  if p_creator_id is distinct from v_creator_id then
    raise exception 'Unauthorized creator for redeem';
  end if;

  select * into v_fan_points
  from public.fan_points
  where creator_id = v_creator_id
    and subscriber_id = p_subscriber_id
  for update;

  if not found then
    raise exception 'Subscriber points account does not belong to creator';
  end if;

  if v_fan_points.balance < v_redeem.cost then
    raise exception 'Insufficient points';
  end if;

  if v_redeem.cooldown_seconds > 0 then
    select exists (
      select 1
      from public.redeem_claims
      where redeem_id = p_redeem_id
        and subscriber_id = p_subscriber_id
        and status in ('pending', 'fulfilled')
        and created_at > current_timestamp - (v_redeem.cooldown_seconds || ' seconds')::interval
    ) into v_cooldown_blocked;

    if v_cooldown_blocked then
      raise exception 'On cooldown';
    end if;
  end if;

  if v_redeem.max_per_stream is not null then
    select count(*) < v_redeem.max_per_stream into v_stream_limit_ok
    from public.redeem_claims
    where redeem_id = p_redeem_id
      and created_at > current_timestamp - interval '24 hours';

    if not v_stream_limit_ok then
      raise exception 'Stream limit reached';
    end if;
  end if;

  if v_redeem.max_per_user_per_stream is not null then
    select count(*) < v_redeem.max_per_user_per_stream into v_user_limit_ok
    from public.redeem_claims
    where redeem_id = p_redeem_id
      and subscriber_id = p_subscriber_id
      and created_at > current_timestamp - interval '24 hours';

    if not v_user_limit_ok then
      raise exception 'User stream limit reached';
    end if;
  end if;

  update public.fan_points
  set balance = balance - v_redeem.cost,
      total_spent = total_spent + v_redeem.cost,
      updated_at = current_timestamp
  where creator_id = v_creator_id
    and subscriber_id = p_subscriber_id;

  insert into public.redeem_claims (
    redeem_id,
    creator_id,
    subscriber_id,
    points_spent,
    input_text,
    input_data,
    status
  ) values (
    p_redeem_id,
    v_creator_id,
    p_subscriber_id,
    v_redeem.cost,
    p_input_text,
    p_input_data,
    'pending'
  )
  returning * into v_claim;

  return jsonb_build_object(
    'claim_id', v_claim.id,
    'redeem_id', p_redeem_id,
    'title', v_redeem.title,
    'type', v_redeem.type,
    'cost', v_redeem.cost,
    'config', v_redeem.config,
    'input_text', p_input_text,
    'input_data', p_input_data,
    'status', 'pending',
    'new_balance', v_fan_points.balance - v_redeem.cost
  );
end;
$function$;

alter function public.spend_fan_points(uuid, uuid, uuid, text, jsonb) owner to postgres;

revoke all on function public.spend_fan_points(uuid, uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;

grant execute on function public.spend_fan_points(uuid, uuid, uuid, text, jsonb)
  to service_role;

revoke all on function public.spend_fan_points(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
