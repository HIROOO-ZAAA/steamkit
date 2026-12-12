-- Voice clone consent revocation
-- When a creator revokes consent for a voice clone, the clone and its upstream VoiceStudio voice are deleted

-- ============================================================
-- 1. Add consent_revoked_at column to voice_clones
-- ============================================================
alter table public.voice_clones
  add column if not exists consent_revoked_at timestamptz;

comment on column public.voice_clones.consent_revoked_at is
  'Timestamp when the creator revoked consent for this clone. '
  'When set, the clone is no longer available for TTS and the upstream VoiceStudio voice should be deleted.';

-- ============================================================
-- 2. Create function to delete voice clone (service_role only)
-- ============================================================
create or replace function public.streamkit_delete_voice_clone(p_clone_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_clone record;
  v_owner_id uuid;
begin
  -- Get the clone and verify ownership
  select id, owner_id, voicestudio_voice_id
  into v_clone
  from public.voice_clones
  where id = p_clone_id;

  if v_clone is null then
    raise exception 'Voice clone not found' using errcode = 'P0001';
  end if;

  -- Get current user (authenticated via Supabase Auth)
  select auth.uid() into v_owner_id;
  if v_owner_id is null then
    raise exception 'Not authenticated' using errcode = 'P0001';
  end if;

  if v_clone.owner_id != v_owner_id then
    raise exception 'Forbidden: not the owner' using errcode = 'P0001';
  end if;

  -- Remove from upstream VoiceStudio first (if configured)
  -- Note: This is a placeholder; actual deletion happens in the API route
  -- because it requires the VoiceStudio HTTP client. We mark the clone as
  -- revoked here; the API route handles upstream deletion.

  -- Mark as revoked
  update public.voice_clones
  set consent_revoked_at = now()
  where id = p_clone_id;

  -- Also clear from any active_clone_id references in voice_settings
  update public.voice_settings
  set active_clone_id = null
  where active_clone_id = p_clone_id;
end
$function$;

revoke all on function public.streamkit_delete_voice_clone(uuid) from public, anon, authenticated;
grant execute on function public.streamkit_delete_voice_clone(uuid) to service_role, authenticated;

-- ============================================================
-- 3. RLS policy: authenticated users can delete their own clones
-- ============================================================
create policy "Users can revoke their own voice clones"
  on public.voice_clones for update to authenticated
  using (auth.uid() = owner_id)
  with check (
    auth.uid() = owner_id
    and consent_revoked_at is not null
    and consent_revoked_at > now() - interval '1 minute'
  );

-- Service role can do anything (for cleanup, admin)
create policy "Service role manages voice clones"
  on public.voice_clones for all to service_role
  using (true)
  with check (true);

-- ============================================================
-- 4. Modify overlay queries to exclude revoked clones
-- ============================================================
-- The streamkit_resolve_overlay RPC should already exclude revoked clones
-- because it joins voice_settings which has active_clone_id pointing to
-- voice_clones. We need to ensure voice_settings.active_clone_id doesn't
-- point to revoked clones.

-- Add check constraint to prevent setting revoked clone as active
alter table public.voice_settings
  drop constraint if exists voice_settings_active_clone_not_revoked;

alter table public.voice_settings
  add constraint voice_settings_active_clone_not_revoked
  check (
    active_clone_id is null
    or not exists (
      select 1 from public.voice_clones
      where id = voice_settings.active_clone_id
        and consent_revoked_at is not null
    )
  );

-- ============================================================
-- 5. Cleanup function for service_role: delete revoked clones older than 7 days
-- ============================================================
create or replace function public.streamkit_cleanup_revoked_voice_clones()
returns int
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_deleted int := 0;
  v_clone record;
begin
  for v_clone in
    select id, voicestudio_voice_id
    from public.voice_clones
    where consent_revoked_at is not null
      and consent_revoked_at < now() - interval '7 days'
  loop
    delete from public.voice_clones where id = v_clone.id;
    v_deleted := v_deleted + 1;
    -- Note: Upstream VoiceStudio deletion should be done by the API route
    -- when revoking, not here. This only cleans up the DB rows.
  end loop;
  return v_deleted;
end
$function$;

revoke all on function public.streamkit_cleanup_revoked_voice_clones() from public, anon, authenticated;
grant execute on function public.streamkit_cleanup_revoked_voice_clones() to service_role;

comment on function public.streamkit_cleanup_revoked_voice_clones() is
  'Delete voice_clones rows where consent was revoked more than 7 days ago. '
  'Run via pg_cron or scheduled job. Does NOT delete upstream VoiceStudio voices '
  '(those are deleted at revocation time via the API route).';