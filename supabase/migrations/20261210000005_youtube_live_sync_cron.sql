-- Migration: 20261210000005_youtube_live_sync_cron.sql
-- Description: Background sync job for YouTube Live broadcast status

-- Enable pg_cron extension (run once in Supabase)
-- create extension if not exists pg_cron;

-- Function to sync a single creator's YouTube live status
create or replace function public.streamkit_sync_youtube_live_status(
  p_creator_id uuid
)
returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_tokens record;
  v_broadcasts jsonb;
  v_broadcast record;
  v_stream record;
begin
  -- Get OAuth tokens for this creator
  select * into v_tokens
  from public.youtube_oauth_tokens
  where creator_id = p_creator_id;

  if v_tokens is null then
    return; -- Not connected
  end if;

  -- Call YouTube API to list broadcasts (using edge function or external service)
  -- This is a placeholder - actual sync will be done via a separate worker/service
  -- that has access to the YouTube API with the stored tokens

  -- Update local streams table based on YouTube broadcast status
  -- This would be called by an external worker with valid access_token

  return;
end
$function$;

-- Function to be called by external worker with access token
create or replace function public.streamkit_update_stream_from_broadcast(
  p_creator_id uuid,
  p_broadcast_id text,
  p_life_cycle_status text,
  p_live_chat_id text,
  p_concurrent_viewers int default 0
)
returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_stream_id uuid;
begin
  -- Find or create stream record
  select id into v_stream_id
  from public.streams
  where creator_id = p_creator_id
    and youtube_broadcast_id = p_broadcast_id;

  if v_stream_id is null then
    insert into public.streams (creator_id, youtube_broadcast_id, youtube_live_chat_id, live_status)
    values (p_creator_id, p_broadcast_id, p_live_chat_id, p_life_cycle_status)
    on conflict (creator_id, youtube_broadcast_id) do update
      set youtube_live_chat_id = excluded.youtube_live_chat_id,
          live_status = excluded.live_status,
          updated_at = now();
  else
    update public.streams
    set youtube_live_chat_id = p_live_chat_id,
        live_status = p_life_cycle_status,
        viewer_count = p_concurrent_viewers,
        updated_at = now()
    where id = v_stream_id;
  end if;
end
$function$;

-- Grant execute to service_role for worker access
grant execute on function public.streamkit_update_stream_from_broadcast(uuid, text, text, text, int) to service_role;
grant execute on function public.streamkit_sync_youtube_live_status(uuid) to service_role;

-- Note: pg_cron job should be created after extension is enabled:
-- select cron.schedule('youtube-live-sync', '*/2 * * * *', $$
--   select public.streamkit_sync_youtube_live_status(creator_id)
--   from public.youtube_oauth_tokens
--   where expires_at > now() + interval '5 minutes';
-- $$);