-- Add rate limiting to streamkit_resolve_overlay RPC (M-01)
-- Limits token resolution to 10 requests per minute per IP
-- Also ensures generic error message (no validity oracle)

-- ============================================================
-- 1. Create rate limiting table for overlay token resolution
-- ============================================================
create table if not exists public.overlay_token_rate_limits (
  id bigserial primary key,
  client_ip inet not null,
  request_count int not null default 1,
  window_start timestamptz not null default now(),
  unique (client_ip, window_start)
);

create index if not exists overlay_token_rate_limits_ip_window_idx
  on public.overlay_token_rate_limits (client_ip, window_start desc);

alter table public.overlay_token_rate_limits enable row level security;
revoke all on table public.overlay_token_rate_limits from anon, authenticated;
grant select, insert, update on table public.overlay_token_rate_limits to service_role;

-- Service role manages the rate limit table
create policy "Service role manages overlay token rate limits"
  on public.overlay_token_rate_limits for all to service_role
  using (true)
  with check (true);

-- ============================================================
-- 2. Create rate limit check function
-- ============================================================
create or replace function public.streamkit_check_overlay_token_rate_limit(p_client_ip inet)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_limit constant int := 10;          -- 10 requests
  v_window_minutes constant int := 1;  -- per minute
  v_current_count int;
  v_cutoff timestamptz;
begin
  v_cutoff := now() - (v_window_minutes || ' minutes')::interval;

  -- Clean up old windows and get current count
  delete from public.overlay_token_rate_limits
  where window_start < v_cutoff;

  select coalesce(sum(request_count), 0) into v_current_count
  from public.overlay_token_rate_limits
  where client_ip = p_client_ip
    and window_start >= v_cutoff;

  if v_current_count >= v_limit then
    return false;  -- rate limited
  end if;

  -- Increment or insert
  insert into public.overlay_token_rate_limits (client_ip, request_count, window_start)
  values (p_client_ip, 1, date_trunc('minute', now()))
  on conflict (client_ip, window_start)
  do update set request_count = overlay_token_rate_limits.request_count + 1;

  return true;  -- allowed
end
$function$;

revoke all on function public.streamkit_check_overlay_token_rate_limit(inet) from public, anon, authenticated;
grant execute on function public.streamkit_check_overlay_token_rate_limit(inet) to service_role;

-- ============================================================
-- 3. Update streamkit_resolve_overlay to include rate limiting
-- ============================================================
-- Note: This function is called from overlay pages (anon/authenticated context)
-- The rate limit check runs with service_role via SECURITY DEFINER
-- We need to get the client IP from the request context
create or replace function public.streamkit_resolve_overlay(p_token text)
returns table (
  creator_id uuid,
  duration_seconds integer,
  sound_url text,
  animation_type text,
  font_color text,
  tts_enabled boolean,
  language text,
  pitch numeric,
  speed numeric
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_client_ip inet;
  v_allowed boolean;
  v_result record;
begin
  -- Get client IP from request context (set by PostgREST via X-Forwarded-For)
  -- In a real deployment behind nginx, this should be the trusted client IP
  v_client_ip := nullif(current_setting('request.headers.x-forwarded-for', true), '')::inet;
  if v_client_ip is null then
    v_client_ip := nullif(current_setting('request.headers.x-real-ip', true), '')::inet;
  end if;

  -- If we have a client IP, check rate limit
  if v_client_ip is not null then
    v_allowed := public.streamkit_check_overlay_token_rate_limit(v_client_ip);
    if not v_allowed then
      -- Return empty result (generic error - no validity oracle)
      return;
    end if;
  end if;

  -- Original resolution logic
  select
    credentials.creator_id,
    coalesce(alerts.duration_seconds, 6),
    coalesce(alerts.sound_url, 'https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3'),
    coalesce(alerts.animation_type, 'bounce'),
    coalesce(alerts.font_color, '#10b981'),
    coalesce(alerts.tts_enabled, true),
    coalesce(voices.language, 'km-KH'),
    coalesce(voices.pitch, 1.0),
    coalesce(voices.speed, 1.0)
  into v_result
  from public.streamkit_overlay_credentials as credentials
  left join public.alert_settings as alerts on alerts.user_id = credentials.creator_id
  left join public.voice_settings as voices on voices.user_id = credentials.creator_id
  where credentials.token = p_token;

  if v_result is null then
    -- Generic error: same empty result whether token invalid or expired
    return;
  end if;

  return next v_result;
end
$function$;

-- ============================================================
-- 4. Ensure grants are correct
-- ============================================================
revoke all on function public.streamkit_resolve_overlay(text) from public, anon, authenticated, service_role;
grant execute on function public.streamkit_resolve_overlay(text) to anon, authenticated, service_role;

-- ============================================================
-- 5. Add comment documenting the security model
-- ============================================================
comment on function public.streamkit_resolve_overlay(text) is
  'Resolve overlay token to creator configuration. SECURITY DEFINER. '
  'Rate limited to 10 requests/minute per client IP (service_role check). '
  'Returns empty result for both invalid and expired tokens (no validity oracle). '
  'Granted to anon, authenticated, service_role for overlay access.';