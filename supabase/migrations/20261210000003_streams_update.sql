-- Migration: 20261210000003_streams_update.sql
-- Description: Update streams table for YouTube Live integration - add updated_at, expand live_status values, add youtube_broadcast_id and youtube_live_chat_id

-- Add youtube_broadcast_id column (separate from youtube_video_id for stream key)
alter table public.streams
add column if not exists youtube_broadcast_id text;

-- Add youtube_live_chat_id column (for chat overlay)
alter table public.streams
add column if not exists youtube_live_chat_id text;

-- Add updated_at column
alter table public.streams
add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now()) not null;

-- Update live_status check constraint to include 'completed' and 'testing'
alter table public.streams
drop constraint if exists streams_live_status_check;

alter table public.streams
add constraint streams_live_status_check
check (live_status in ('none', 'live', 'upcoming', 'completed', 'testing'));

-- Create updated_at trigger function
create or replace function public.streamkit_set_streams_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at = now();
  return new;
end
$function$;

-- Create updated_at trigger
drop trigger if exists streams_updated_at on public.streams;
create trigger streams_updated_at
  before update on public.streams
  for each row execute function public.streamkit_set_streams_updated_at();

-- Grant updated_at permissions
grant update (updated_at) on table public.streams to authenticated;
grant update (updated_at) on table public.streams to service_role;

-- Add unique index for YouTube broadcast upsert
create unique index if not exists idx_streams_creator_broadcast
  on public.streams (creator_id, youtube_broadcast_id)
  where youtube_broadcast_id is not null;