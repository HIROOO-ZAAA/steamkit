-- Subscription tier follow-up: soft deletion, currency, and final access policies.
-- The subscription enums/table and payment linkage are established by
-- 20261111000008_subscriptions.sql; payment lifecycle RPCs follow in 09.
-- Keep this migration additive so it can be replayed after the corrected base.

begin;

alter table public.subscription_tiers
  add column if not exists deleted_at timestamptz;

alter table public.subscription_tiers
  add column if not exists currency text not null default 'USD';

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.subscription_tiers'::regclass
      and conname = 'subscription_tiers_currency_check'
  ) then
    alter table public.subscription_tiers
      add constraint subscription_tiers_currency_check check (currency in ('USD', 'KHR'));
  end if;
end $$;

alter table public.payment_transactions
  add column if not exists subscription_id uuid references public.subscriptions(id) on delete set null,
  add column if not exists subscription_type text check (subscription_type in ('new', 'renewal'));

create unique index if not exists subscriptions_provider_sub_unique
  on public.subscriptions(provider_subscription_id)
  where provider_subscription_id is not null;

alter table public.subscription_tiers enable row level security;
revoke all on table public.subscription_tiers from public, anon, authenticated;
grant select on table public.subscription_tiers to anon, authenticated;
grant insert, update, delete on table public.subscription_tiers to authenticated;
grant all on table public.subscription_tiers to service_role;

drop policy if exists "Tiers viewable by all" on public.subscription_tiers;
create policy "Tiers viewable by all"
  on public.subscription_tiers for select to anon, authenticated
  using (deleted_at is null or deleted_at > now());

drop policy if exists "Users manage tiers" on public.subscription_tiers;
create policy "Users manage tiers"
  on public.subscription_tiers for all to authenticated
  using (auth.uid() = user_id and (deleted_at is null or deleted_at > now()))
  with check (auth.uid() = user_id);

select pg_notify('pgrst', 'reload schema');
commit;
