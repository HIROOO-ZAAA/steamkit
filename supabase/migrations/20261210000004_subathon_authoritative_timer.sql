-- Phase 11: make the Subathon timer authoritative and donation-aware.

alter table public.subathons
  add column if not exists ends_at timestamptz;

do $migration$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.subathons'::regclass
      and conname = 'subathons_remaining_seconds_nonnegative'
  ) then
    alter table public.subathons
      add constraint subathons_remaining_seconds_nonnegative
      check (remaining_seconds >= 0);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.subathons'::regclass
      and conname = 'subathons_minutes_per_dollar_positive'
  ) then
    alter table public.subathons
      add constraint subathons_minutes_per_dollar_positive
      check (minutes_per_dollar > 0);
  end if;
end
$migration$;

revoke all on table public.subathons from anon, authenticated;
grant select on table public.subathons to anon, authenticated;
grant all on table public.subathons to service_role;

drop policy if exists "Subathons viewable by all" on public.subathons;
drop policy if exists "Subathons public read" on public.subathons;
create policy "Subathons public read"
  on public.subathons
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Users manage subathons" on public.subathons;
drop policy if exists "Users manage own subathon" on public.subathons;
create policy "Users manage own subathon"
  on public.subathons
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.streamkit_ensure_subathon()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.subathons (user_id)
  values (auth.uid())
  on conflict (user_id) do nothing;
end
$function$;

revoke all on function public.streamkit_ensure_subathon() from public, anon, service_role;
grant execute on function public.streamkit_ensure_subathon() to authenticated;

create or replace function public.streamkit_set_subathon_paused(p_paused boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row public.subathons%rowtype;
  v_seconds integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_paused is null then
    raise exception 'Pause state is required';
  end if;

  insert into public.subathons (user_id)
  values (auth.uid())
  on conflict (user_id) do nothing;

  select *
  into v_row
  from public.subathons
  where user_id = auth.uid()
  for update;

  v_seconds := case
    when v_row.is_paused or v_row.ends_at is null then greatest(v_row.remaining_seconds, 0)
    else greatest(0, ceil(extract(epoch from (v_row.ends_at - now())))::integer)
  end;

  if p_paused then
    update public.subathons
    set remaining_seconds = v_seconds,
        is_paused = true,
        ends_at = null
    where user_id = auth.uid();
  else
    if v_seconds <= 0 then
      raise exception 'Add time before starting the countdown';
    end if;
    update public.subathons
    set remaining_seconds = v_seconds,
        is_paused = false,
        ends_at = now() + (v_seconds * interval '1 second')
    where user_id = auth.uid();
  end if;
end
$function$;

revoke all on function public.streamkit_set_subathon_paused(boolean) from public, anon, service_role;
grant execute on function public.streamkit_set_subathon_paused(boolean) to authenticated;

create or replace function public.streamkit_add_subathon_time(p_minutes integer)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row public.subathons%rowtype;
  v_seconds integer;
  v_next_seconds integer;
  v_running boolean;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'Minutes must be between 1 and 1440';
  end if;

  insert into public.subathons (user_id)
  values (auth.uid())
  on conflict (user_id) do nothing;

  select *
  into v_row
  from public.subathons
  where user_id = auth.uid()
  for update;

  v_running := not v_row.is_paused and v_row.ends_at is not null and v_row.ends_at > now();
  v_seconds := case
    when v_running then greatest(0, ceil(extract(epoch from (v_row.ends_at - now())))::integer)
    else greatest(v_row.remaining_seconds, 0)
  end;
  v_next_seconds := v_seconds + (p_minutes * 60);

  update public.subathons
  set remaining_seconds = v_next_seconds,
      is_paused = not v_running,
      ends_at = case
        when v_running then now() + (v_next_seconds * interval '1 second')
        else null
      end
  where user_id = auth.uid();
end
$function$;

revoke all on function public.streamkit_add_subathon_time(integer) from public, anon, service_role;
grant execute on function public.streamkit_add_subathon_time(integer) to authenticated;

create or replace function public.streamkit_update_subathon_rate(p_minutes_per_dollar numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if p_minutes_per_dollar is null or p_minutes_per_dollar <= 0 or p_minutes_per_dollar > 1440 then
    raise exception 'Minutes per USD must be between 0 and 1440';
  end if;

  insert into public.subathons (user_id, minutes_per_dollar)
  values (auth.uid(), p_minutes_per_dollar)
  on conflict (user_id) do update
    set minutes_per_dollar = excluded.minutes_per_dollar;
end
$function$;

revoke all on function public.streamkit_update_subathon_rate(numeric) from public, anon, service_role;
grant execute on function public.streamkit_update_subathon_rate(numeric) to authenticated;

create or replace function public.streamkit_reset_subathon()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.subathons (user_id, remaining_seconds, is_paused, ends_at)
  values (auth.uid(), 0, true, null)
  on conflict (user_id) do update
    set remaining_seconds = 0,
        is_paused = true,
        ends_at = null;
end
$function$;

revoke all on function public.streamkit_reset_subathon() from public, anon, service_role;
grant execute on function public.streamkit_reset_subathon() to authenticated;

create or replace function public.streamkit_extend_subathon_from_tip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row public.subathons%rowtype;
  v_current_seconds integer;
  v_added_seconds integer;
  v_next_seconds integer;
  v_running boolean;
begin
  if new.payment_status is distinct from 'successful'
    or new.payment_transaction_id is null
    or new.amount is null
    or new.amount <= 0 then
    return new;
  end if;

  select *
  into v_row
  from public.subathons
  where user_id = new.creator_id
  for update;

  if not found then
    return new;
  end if;

  v_added_seconds := pg_catalog.floor(
    (case when pg_catalog.upper(new.currency) = 'KHR'
      then new.amount / 4000
      else new.amount
    end) * v_row.minutes_per_dollar * 60
  )::integer;

  if v_added_seconds <= 0 then
    return new;
  end if;

  v_running := not v_row.is_paused and v_row.ends_at is not null and v_row.ends_at > now();
  v_current_seconds := case
    when v_running then greatest(0, pg_catalog.ceil(extract(epoch from (v_row.ends_at - now())))::integer)
    else greatest(v_row.remaining_seconds, 0)
  end;
  v_next_seconds := v_current_seconds + v_added_seconds;

  update public.subathons
  set remaining_seconds = v_next_seconds,
      is_paused = not v_running,
      ends_at = case
        when v_running then now() + (v_next_seconds * interval '1 second')
        else null
      end
  where user_id = new.creator_id;

  return new;
end
$function$;

revoke all on function public.streamkit_extend_subathon_from_tip() from public, anon, authenticated, service_role;

drop trigger if exists streamkit_extend_subathon_after_tip on public.tips;
create trigger streamkit_extend_subathon_after_tip
  after insert on public.tips
  for each row
  execute function public.streamkit_extend_subathon_from_tip();
