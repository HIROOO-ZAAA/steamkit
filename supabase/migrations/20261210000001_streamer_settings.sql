-- Migration: 20261210000001_streamer_settings.sql
-- Description: Streamer settings table for YouTube API keys and future settings

create table if not exists public.streamer_settings (
  user_id uuid primary key references auth.users(id) on delete cascade not null,
  youtube_api_key text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.streamer_settings enable row level security;

drop policy if exists "Creators manage own streamer settings" on public.streamer_settings;
create policy "Creators manage own streamer settings"
  on public.streamer_settings
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Service role can manage streamer settings" on public.streamer_settings;
create policy "Service role can manage streamer settings"
  on public.streamer_settings
  for all
  to service_role
  using (true)
  with check (true);

grant all on table public.streamer_settings to service_role;
grant select, insert, update, delete on table public.streamer_settings to authenticated;

create or replace function public.streamkit_set_streamer_settings_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at = now();
  return new;
end
$function$;

drop trigger if exists streamer_settings_updated_at on public.streamer_settings;
create trigger streamer_settings_updated_at
  before update on public.streamer_settings
  for each row execute function public.streamkit_set_streamer_settings_updated_at();