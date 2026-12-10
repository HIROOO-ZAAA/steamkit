-- Bind the actor argument to the authenticated caller for subscription cancel.
-- The trusted service_role remains able to call this RPC from server processes.

begin;

create or replace function public.streamkit_cancel_subscription(
  p_subscription_id uuid,
  p_actor_id uuid,
  p_immediate boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_subscription public.subscriptions%rowtype;
  v_tier public.subscription_tiers%rowtype;
begin
  if p_actor_id is null then
    raise exception 'Actor is required' using errcode = '42501';
  end if;

  if coalesce(auth.role(), '') <> 'service_role'
    and auth.uid() is distinct from p_actor_id then
    raise exception 'Actor must match the authenticated user' using errcode = '42501';
  end if;

  select * into v_subscription
  from public.subscriptions
  where id = p_subscription_id
  for update;

  if not found then
    raise exception 'Subscription not found';
  end if;

  select * into v_tier
  from public.subscription_tiers
  where id = v_subscription.tier_id;

  if v_tier.user_id <> p_actor_id and v_subscription.user_id <> p_actor_id then
    raise exception 'Insufficient permissions to cancel this subscription' using errcode = '42501';
  end if;

  if p_immediate then
    update public.subscriptions
    set status = 'cancelled',
        cancelled_at = now(),
        updated_at = now()
    where id = p_subscription_id;

    return jsonb_build_object('status', 'cancelled', 'cancelled_at', now());
  end if;

  update public.subscriptions
  set cancel_at_period_end = true,
      updated_at = now()
  where id = p_subscription_id;

  return jsonb_build_object(
    'status', 'active',
    'cancel_at_period_end', true,
    'period_end', v_subscription.current_period_end
  );
end
$function$;

revoke all on function public.streamkit_cancel_subscription(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.streamkit_cancel_subscription(uuid, uuid, boolean)
  to authenticated, service_role;

select pg_notify('pgrst', 'reload schema');
commit;
