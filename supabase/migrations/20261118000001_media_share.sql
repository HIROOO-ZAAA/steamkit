-- Migration: 20261118000001_media_share.sql
-- Description: Media Share table with RLS and queue view for StreamKit overlay

-- The legacy media_share_queue object may be a table or a view. Preserve table
-- rows by copying them into media_share before renaming the old table aside.
create table if not exists public.media_share (
  id uuid default gen_random_uuid() primary key,
  creator_id uuid references auth.users(id) on delete cascade not null,
  tipper_name text default 'Anonymous' not null,
  youtube_url text not null,
  youtube_video_id text not null,
  title text default 'YouTube Video' not null,
  thumbnail_url text,
  duration_seconds integer default 0 not null check (duration_seconds >= 0),
  status text default 'pending' not null check (status in ('pending', 'playing', 'played', 'skipped', 'cancelled')),
  tip_id uuid references public.tips(id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  played_at timestamp with time zone,
  skipped_at timestamp with time zone
);

do $migration$
declare
  v_relkind "char";
  v_legacy_name text;
begin
  select c.relkind
  into v_relkind
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relname = 'media_share_queue';

  if v_relkind = 'v' then
    execute 'drop view public.media_share_queue';
  elsif v_relkind = 'r' then
    insert into public.media_share (
      id, creator_id, tipper_name, youtube_url, youtube_video_id, title,
      thumbnail_url, duration_seconds, status, tip_id, created_at
    )
    select
      q.id,
      q.creator_id,
      coalesce(nullif(trim(q.tipper_name), ''), 'Anonymous'),
      q.youtube_url,
      q.video_id,
      'YouTube Video',
      null,
      greatest(coalesce(q.duration_seconds, 0), 0),
      case
        when q.status in ('pending', 'playing', 'played', 'skipped', 'cancelled')
          then q.status
        else 'pending'
      end,
      q.tip_id,
      coalesce(q.created_at, timezone('utc'::text, now()))
    from public.media_share_queue q
    on conflict (id) do nothing;

    if to_regclass('public.media_share_queue_legacy') is null then
      v_legacy_name := 'media_share_queue_legacy';
    else
      v_legacy_name := 'media_share_queue_legacy_' ||
        to_char(timezone('utc'::text, now()), 'YYYYMMDDHH24MISS');
    end if;

    execute format(
      'alter table public.media_share_queue rename to %I',
      v_legacy_name
    );
  end if;
end
$migration$;

create index if not exists idx_media_share_creator_status on public.media_share (creator_id, status, created_at);
create index if not exists idx_media_share_created_at on public.media_share (created_at);

-- Enable Row Level Security
alter table public.media_share enable row level security;

-- Policies for media_share
drop policy if exists "Creators manage own media share" on public.media_share;
create policy "Creators manage own media share"
  on public.media_share
  for all
  to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);

drop policy if exists "Public view active media share" on public.media_share;
create policy "Public view active media share"
  on public.media_share
  for select
  to anon
  using (status in ('pending', 'playing'));

-- Grants
grant all on table public.media_share to service_role;
grant select, insert, update, delete on table public.media_share to authenticated;
grant select on table public.media_share to anon;

-- Updatable view for media_share_queue backward compatibility. security_invoker
-- keeps the base-table RLS policies in force instead of running as the view owner.
create or replace view public.media_share_queue
  with (security_invoker = true) as
  select * from public.media_share;

grant all on public.media_share_queue to service_role, authenticated;
grant select on public.media_share_queue to anon;

-- Notify PostgREST
notify pgrst, 'reload schema';
