-- Migration: 20261210000002_youtube_oauth_tokens.sql
-- Description: YouTube OAuth tokens table for YouTube Live Streaming API access

create table if not exists public.youtube_oauth_tokens (
  creator_id uuid primary key references auth.users(id) on delete cascade not null,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamp with time zone not null,
  scope text[],
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.youtube_oauth_tokens enable row level security;

drop policy if exists "Creators manage own youtube oauth tokens" on public.youtube_oauth_tokens;
create policy "Creators manage own youtube oauth tokens"
  on public.youtube_oauth_tokens
  for all
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);

drop policy if exists "Service role can manage youtube oauth tokens" on public.youtube_oauth_tokens;
create policy "Service role can manage youtube oauth tokens"
  on public.youtube_oauth_tokens
  for all
  to service_role
  using (true)
  with check (true);

grant all on table public.youtube_oauth_tokens to service_role;
grant select, insert, update, delete on table public.youtube_oauth_tokens to authenticated;

create or replace function public.streamkit_set_youtube_oauth_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at = now();
  return new;
end
$function$;

drop trigger if exists youtube_oauth_tokens_updated_at on public.youtube_oauth_tokens;
create trigger youtube_oauth_tokens_updated_at
  before update on public.youtube_oauth_tokens
  for each row execute function public.streamkit_set_youtube_oauth_updated_at();