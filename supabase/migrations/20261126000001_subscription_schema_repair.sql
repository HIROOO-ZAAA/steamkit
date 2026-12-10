-- Reconcile the subscription schema for databases where an earlier migration
-- was recorded but its intended objects are incomplete. This is forward-only.

begin;

do $migration$
begin
  create type public.subscription_status as enum (
    'pending', 'trialing', 'active', 'past_due', 'cancelled', 'expired', 'refunded'
  );
exception when duplicate_object then null;
end
$migration$;

do $migration$
begin
  create type public.payment_provider as enum ('bakong', 'aba_payway');
exception when duplicate_object then null;
end
$migration$;

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  tier_id uuid not null references public.subscription_tiers(id) on delete restrict,
  creator_id uuid not null references public.profiles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status public.subscription_status not null default 'pending',
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  trial_end timestamptz,
  payment_provider public.payment_provider not null,
  provider_subscription_id text,
  provider_customer_id text,
  last_payment_id uuid references public.payment_transactions(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subscriptions_no_self_sub check (user_id <> creator_id)
);

-- A partial legacy table cannot be repaired safely by inventing identities or
-- subscription periods. Stop transactionally and require a data-aware repair.
do $migration$
declare
  v_missing text[];
begin
  select array_agg(required.column_name order by required.column_name)
    into v_missing
  from (values
    ('id'), ('tier_id'), ('creator_id'), ('user_id'), ('status'),
    ('current_period_start'), ('current_period_end'), ('cancel_at_period_end'),
    ('payment_provider'), ('created_at'), ('updated_at')
  ) as required(column_name)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'subscriptions'
      and c.column_name = required.column_name
  );

  if v_missing is not null then
    raise exception 'subscriptions is missing required columns: %', array_to_string(v_missing, ', ');
  end if;

  if not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'subscriptions'
      and c.column_name = 'status' and c.udt_name = 'subscription_status'
  ) or not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'subscriptions'
      and c.column_name = 'payment_provider' and c.udt_name = 'payment_provider'
  ) then
    raise exception 'subscriptions status/provider types do not match the canonical enums';
  end if;

  if exists (
    select required.enum_name, required.enum_value
    from (values
      ('subscription_status', 'pending'), ('subscription_status', 'trialing'),
      ('subscription_status', 'active'), ('subscription_status', 'past_due'),
      ('subscription_status', 'cancelled'), ('subscription_status', 'expired'),
      ('subscription_status', 'refunded'), ('payment_provider', 'bakong'),
      ('payment_provider', 'aba_payway')
    ) as required(enum_name, enum_value)
    where not exists (
      select 1 from pg_type t
      join pg_namespace n on n.oid = t.typnamespace
      join pg_enum e on e.enumtypid = t.oid
      where n.nspname = 'public' and t.typname = required.enum_name
        and e.enumlabel = required.enum_value
    )
  ) then
    raise exception 'subscription enum labels do not match the canonical contract';
  end if;
end
$migration$;

alter table public.subscriptions
  add column if not exists cancelled_at timestamptz,
  add column if not exists trial_end timestamptz,
  add column if not exists provider_subscription_id text,
  add column if not exists provider_customer_id text,
  add column if not exists last_payment_id uuid references public.payment_transactions(id) on delete set null,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table public.subscription_tiers
  add column if not exists deleted_at timestamptz,
  add column if not exists currency text not null default 'USD';
alter table public.subscription_tiers
  alter column currency set not null;

alter table public.payment_transactions
  add column if not exists subscription_id uuid references public.subscriptions(id) on delete set null,
  add column if not exists subscription_type text;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.subscription_tiers'::regclass
      and conname = 'subscription_tiers_currency_check'
  ) then
    alter table public.subscription_tiers
      add constraint subscription_tiers_currency_check check (currency in ('USD', 'KHR'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.subscriptions'::regclass
      and conname = 'subscriptions_no_self_sub'
  ) then
    alter table public.subscriptions
      add constraint subscriptions_no_self_sub check (user_id <> creator_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.payment_transactions'::regclass
      and conname = 'payment_transactions_subscription_type_check'
  ) then
    alter table public.payment_transactions
      add constraint payment_transactions_subscription_type_check
      check (subscription_type is null or subscription_type in ('new', 'renewal'));
  end if;
end
$migration$;

create index if not exists subscriptions_creator_idx on public.subscriptions(creator_id);
create index if not exists subscriptions_user_idx on public.subscriptions(user_id);
create index if not exists subscriptions_tier_idx on public.subscriptions(tier_id);
create index if not exists subscriptions_status_idx on public.subscriptions(status);
create index if not exists subscriptions_provider_sub_idx on public.subscriptions(provider_subscription_id);
create index if not exists subscriptions_period_end_idx
  on public.subscriptions(current_period_end)
  where status in ('active', 'trialing', 'past_due');
create unique index if not exists subscriptions_active_tier_user_unique
  on public.subscriptions(tier_id, user_id)
  where status in ('active', 'trialing', 'past_due');
create unique index if not exists subscriptions_provider_sub_unique
  on public.subscriptions(provider_subscription_id)
  where provider_subscription_id is not null;

alter table public.subscriptions enable row level security;
revoke all on table public.subscriptions from public, anon, authenticated;
grant select on table public.subscriptions to authenticated;
grant all on table public.subscriptions to service_role;

drop policy if exists "Creator views own tier subscriptions" on public.subscriptions;
create policy "Creator views own tier subscriptions"
  on public.subscriptions for select to authenticated
  using (
    exists (
      select 1 from public.subscription_tiers st
      where st.id = subscriptions.tier_id
        and st.user_id = auth.uid()
        and (st.deleted_at is null or st.deleted_at > now())
    )
  );

drop policy if exists "Member views own subscriptions" on public.subscriptions;
create policy "Member views own subscriptions"
  on public.subscriptions for select to authenticated
  using (user_id = auth.uid());

drop trigger if exists set_subscriptions_updated_at on public.subscriptions;
create trigger set_subscriptions_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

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
