// StreamKit YouTube Live Background Sync Worker
//
// Polls YouTube Live Streaming API for broadcast status of all connected creators
// and updates the streams table in Supabase.
// Runs as a pm2-managed background worker.
//
// Run: node scripts/youtube-live-sync.mjs
// Required env:
//   NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL)
//   SUPABASE_SERVICE_ROLE_KEY
//   GOOGLE_CLIENT_ID
//   GOOGLE_CLIENT_SECRET

import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("[youtube-live-sync] Missing Supabase env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.error("[youtube-live-sync] Missing Google OAuth env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

// Full sync for all creators: every 5 minutes
const FULL_SYNC_INTERVAL_MS = 5 * 60 * 1000;

async function refreshAccessToken(refreshToken) {
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error?.message || `Token refresh failed: ${response.status}`);
  }

  return response.json();
}

async function getValidAccessToken(creatorId) {
  const { data: tokens, error } = await supabase
    .from("youtube_oauth_tokens")
    .select("access_token, refresh_token, expires_at")
    .eq("creator_id", creatorId)
    .maybeSingle();

  if (error || !tokens) {
    throw new Error("No OAuth tokens found for creator");
  }

  // Check if token expires within 5 minutes
  const expiresAt = new Date(tokens.expires_at).getTime();
  const now = Date.now();
  const fiveMinutes = 5 * 60 * 1000;

  if (expiresAt - now > fiveMinutes) {
    return tokens.access_token;
  }

  // Refresh token
  console.log(`[youtube-live-sync] Refreshing token for creator ${creatorId}`);
  const refreshed = await refreshAccessToken(tokens.refresh_token);

  const newExpiresAt = new Date(now + refreshed.expires_in * 1000).toISOString();

  const { error: updateError } = await supabase
    .from("youtube_oauth_tokens")
    .update({
      access_token: refreshed.access_token,
      expires_at: newExpiresAt,
      scope: refreshed.scope?.split(" ") ?? [],
      updated_at: new Date().toISOString(),
    })
    .eq("creator_id", creatorId);

  if (updateError) {
    console.error(`[youtube-live-sync] Failed to store refreshed token for ${creatorId}:`, updateError);
    throw updateError;
  }

  return refreshed.access_token;
}

async function fetchBroadcasts(accessToken) {
  const params = new URLSearchParams({
    part: "snippet,status,contentDetails",
    mine: "true",
    broadcastStatus: "active",
    maxResults: "50",
  });

  const response = await fetch(`${YOUTUBE_API_BASE}/liveBroadcasts?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error?.message || `YouTube API error: ${response.status}`);
  }

  return response.json();
}

async function updateStreamRecord(creatorId, broadcast) {
  const lifeCycleStatus = broadcast.status?.lifeCycleStatus;
  const liveChatId = broadcast.snippet?.liveChatId;
  const concurrentViewers = broadcast.status?.concurrentViewers ?? 0;
  const broadcastId = broadcast.id;

  if (!lifeCycleStatus) {
    console.warn(`[youtube-live-sync] Broadcast ${broadcastId} missing lifeCycleStatus`);
    return;
  }

  // Map YouTube lifeCycleStatus to our live_status enum
  let liveStatus;
  switch (lifeCycleStatus) {
    case "live":
      liveStatus = "live";
      break;
    case "testing":
      liveStatus = "testing";
      break;
    case "ready":
      liveStatus = "scheduled";
      break;
    case "complete":
      liveStatus = "ended";
      break;
    case "created":
      liveStatus = "created";
      break;
    default:
      liveStatus = lifeCycleStatus;
  }

  // Use the database function to upsert
  const { error } = await supabase.rpc("streamkit_update_stream_from_broadcast", {
    p_creator_id: creatorId,
    p_broadcast_id: broadcastId,
    p_life_cycle_status: liveStatus,
    p_live_chat_id: liveChatId,
    p_concurrent_viewers: concurrentViewers,
  });

  if (error) {
    console.error(`[youtube-live-sync] Failed to update stream for ${creatorId}/${broadcastId}:`, error);
    throw error;
  }

  console.log(`[youtube-live-sync] Updated stream: creator=${creatorId} broadcast=${broadcastId} status=${liveStatus} viewers=${concurrentViewers}`);
}

async function syncCreator(creatorId) {
  try {
    const accessToken = await getValidAccessToken(creatorId);
    const broadcastsData = await fetchBroadcasts(accessToken);

    if (!broadcastsData.items || broadcastsData.items.length === 0) {
      // No active broadcasts - could mark streams as ended if they were live
      return;
    }

    for (const broadcast of broadcastsData.items) {
      await updateStreamRecord(creatorId, broadcast);
    }
  } catch (error) {
    console.error(`[youtube-live-sync] Error syncing creator ${creatorId}:`, error.message);
    // Don't throw - continue with other creators
  }
}

async function fullSync() {
  console.log("[youtube-live-sync] Starting full sync...");

  const { data: tokens, error } = await supabase
    .from("youtube_oauth_tokens")
    .select("creator_id")
    .gt("expires_at", new Date(Date.now() + 5 * 60 * 1000).toISOString());

  if (error) {
    console.error("[youtube-live-sync] Failed to fetch OAuth tokens:", error);
    return;
  }

  if (!tokens || tokens.length === 0) {
    console.log("[youtube-live-sync] No connected creators with valid tokens");
    return;
  }

  console.log(`[youtube-live-sync] Syncing ${tokens.length} creators...`);

  // Process in parallel with some concurrency limit
  const BATCH_SIZE = 5;
  for (let i = 0; i < tokens.length; i += BATCH_SIZE) {
    const batch = tokens.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map(t => syncCreator(t.creator_id)));
  }

  console.log("[youtube-live-sync] Full sync complete");
}

async function main() {
  console.log("[youtube-live-sync] Worker started");

  // Initial full sync
  await fullSync();

  // Set up intervals
  const fullSyncInterval = setInterval(fullSync, FULL_SYNC_INTERVAL_MS);

  // For active streams, poll more frequently
  // This is handled by the full sync checking 'active' broadcasts

  async function shutdown() {
    console.log("[youtube-live-sync] Shutting down...");
    clearInterval(fullSyncInterval);
    process.exit(0);
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("[youtube-live-sync] Fatal error:", error);
  process.exit(1);
});