-- Security hardening for manual spin authorization and rate-limit retention.
-- Apply only after confirming this migration is pending on the intended project.
begin;

create index if not exists payment_request_limits_window_started_at_idx
  on public.payment_request_limits (window_started_at);

create or replace function public.streamkit_allow_payment_request(
  p_fingerprint text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_hit_count integer;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit';
  end if;

  delete from public.payment_request_limits as stale
  where stale.fingerprint in (
    select expired.fingerprint
    from public.payment_request_limits as expired
    where expired.window_started_at < now() - interval '24 hours'
    order by expired.window_started_at
    limit 200
    for update skip locked
  );

  insert into public.payment_request_limits (fingerprint, window_started_at, hit_count)
  values (p_fingerprint, timezone('utc'::text, now()), 1)
  on conflict (fingerprint) do update
  set window_started_at = case
        when public.payment_request_limits.window_started_at <= timezone('utc'::text, now()) - make_interval(secs => p_window_seconds) then timezone('utc'::text, now())
        else public.payment_request_limits.window_started_at
      end,
      hit_count = case
        when public.payment_request_limits.window_started_at <= timezone('utc'::text, now()) - make_interval(secs => p_window_seconds) then 1
        else public.payment_request_limits.hit_count + 1
      end
  returning hit_count into v_hit_count;

  return v_hit_count <= p_limit;
end
$function$;

revoke all on function public.streamkit_allow_payment_request(text, integer, integer) from public, anon, authenticated;
grant execute on function public.streamkit_allow_payment_request(text, integer, integer) to service_role;
create or replace function public.streamkit_spin_wheel(
  p_token text,
  p_tip_id uuid default null
)
returns table (
  picked_index integer,
  picked_label text,
  spin_id uuid,
  should_spin boolean,
  -- The slice set the index refers to. The overlay keeps its own copy of the
  -- wheel to render, and if that ever drifts from the database the returned
  -- index would point at the wrong slice on screen while the audit trail
  -- records a different one. Returning the slices with the draw makes that
  -- impossible: the overlay renders exactly what was drawn from.
  slices jsonb
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_creator uuid;
  v_wheel public.spin_wheels;
  v_slices jsonb;
  v_count integer;
  v_index integer;
  v_label text;
  v_amount numeric;
  v_currency text;
  v_min numeric;
  v_spin_id uuid;
begin
  -- Reuses the credentials table rather than inventing a second token store.
  select c.creator_id into v_creator
  from public.streamkit_overlay_credentials as c
  where c.token = p_token;

  if v_creator is null then
    raise exception 'unknown overlay token' using errcode = '42501';
  end if;

  if p_tip_id is null and auth.uid() is distinct from v_creator then
    raise exception 'creator authentication required for manual spin' using errcode = '42501';
  end if;

  select * into v_wheel
  from public.spin_wheels as w
  where w.user_id = v_creator;

  if not found then
    raise exception 'no spin wheel configured' using errcode = 'P0002';
  end if;

  v_slices := v_wheel.slices;
  if v_slices is null or jsonb_array_length(v_slices) = 0 then
    raise exception 'the spin wheel has no slices' using errcode = 'P0001';
  end if;
  v_count := jsonb_array_length(v_slices);

  -- A tip is optional so the creator can spin manually. When one is supplied it
  -- must be a real donation to this creator and large enough to trigger --
  -- otherwise anyone holding the overlay token could spin at will.
  v_amount := null;
  if p_tip_id is not null then
    select t.amount, t.currency into v_amount, v_currency
    from public.tips as t
    where t.id = p_tip_id
      and t.creator_id = v_creator
      and t.payment_status in ('successful', 'test')
      and t.created_at > now() - interval '30 minutes';

    if not found then
      raise exception 'no qualifying donation for this spin' using errcode = 'P0001';
    end if;

    -- Per-currency threshold: comparing a KHR amount against the USD column
    -- would make every Khmer tip trigger.
    if v_currency = 'KHR' then
      v_min := v_wheel.min_tip_to_trigger_khr;
    else
      v_min := v_wheel.min_tip_to_trigger;
    end if;

    if v_amount < v_min then
      -- Not an error: a small tip is a normal outcome, and the overlay should
      -- simply not spin. Returning a row rather than raising keeps the
      -- overlay's path identical to its old `if (amount >= 1.0)` check.
      return query select null::integer, null::text, null::uuid, false, v_slices;
      return;
    end if;
  end if;

  -- Checked before drawing rather than left to the unique index to reject.
  -- Realtime re-fires buffered inserts on resubscribe, so the overlay can
  -- legitimately ask about a tip it has already spun. Letting the INSERT fail
  -- would surface a raw unique-violation as an error on the stream; returning
  -- "do not spin" is the same quiet outcome as a sub-threshold tip.
  if p_tip_id is not null and exists (
    select 1
    from public.spin_wheel_spins as s
    where s.tip_id = p_tip_id
  ) then
    return query select null::integer, null::text, null::uuid, false, v_slices;
    return;
  end if;

  -- The unique index on tip_id still backstops a genuine race between two
  -- concurrent calls that both passed the check above; that one is allowed to
  -- raise, because it is a real double-spin attempt rather than a replay.
  v_index := floor(random() * v_count)::integer;
  v_label := v_slices -> v_index ->> 'label';

  insert into public.spin_wheel_spins (user_id, tip_id, slice_index, slice_label)
  values (v_creator, p_tip_id, v_index, v_label)
  returning id into v_spin_id;

  return query select v_index, v_label, v_spin_id, true, v_slices;
end
$function$;
revoke all on function public.streamkit_spin_wheel(text, uuid) from public;
grant execute on function public.streamkit_spin_wheel(text, uuid) to anon, authenticated;

select pg_notify('pgrst', 'reload schema');
commit;