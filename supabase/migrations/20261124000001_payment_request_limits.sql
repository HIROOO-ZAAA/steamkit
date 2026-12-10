-- Versioned prerequisite for streamkit_allow_payment_request.
-- The bootstrap also creates this table for a fresh schema-first replay.

begin;

create table if not exists public.payment_request_limits (
  fingerprint text primary key,
  window_started_at timestamptz not null,
  hit_count integer not null check (hit_count > 0)
);

create index if not exists payment_request_limits_window_started_at_idx
  on public.payment_request_limits (window_started_at);

alter table public.payment_request_limits enable row level security;
revoke all on table public.payment_request_limits from public, anon, authenticated;
grant all on table public.payment_request_limits to service_role;

select pg_notify('pgrst', 'reload schema');
commit;
