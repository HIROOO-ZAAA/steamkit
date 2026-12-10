import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { validateYouTubeVideo } from "@/lib/mediashare/youtube";
import { broadcastMediaShare } from "@/lib/mediashare/sse";
import { resolveObsWidgetCreator } from "@/lib/mediashare/creator-auth";

export const runtime = "nodejs";

type AdminClient = ReturnType<typeof createAdminClient>;

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function tipBelongsToCreator(
  admin: AdminClient,
  tipId: string,
  creatorId: string
): Promise<boolean> {
  const { data, error } = await admin
    .from("tips")
    .select("id")
    .eq("id", tipId)
    .eq("creator_id", creatorId)
    .maybeSingle();

  return !error && data?.id === tipId;
}

export async function GET(request: NextRequest) {
  try {
    const creatorId = await resolveObsWidgetCreator(request);
    if (!creatorId) {
      return json({ error: "Unauthorized access to media share queue." }, 401);
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("media_share")
      .select(
        "id, creator_id, tipper_name, youtube_url, youtube_video_id, title, thumbnail_url, duration_seconds, status, created_at, played_at, skipped_at"
      )
      .eq("creator_id", creatorId)
      .in("status", ["pending", "playing"])
      .order("created_at", { ascending: true });

    if (error) {
      return json({ error: "Failed to load media queue." }, 503);
    }

    const items = data ?? [];
    const current = items.find((item) => item.status === "playing") || null;

    return json({
      success: true,
      items,
      current,
    });
  } catch {
    return json({ error: "Failed to load media queue." }, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const admin = createAdminClient();

    // 1. Action dispatch: skip, play, played, delete
    if (body.action) {
      const { action, id } = body;
      if (!id || typeof id !== "string") {
        return json({ error: "Valid media request ID is required." }, 400);
      }

      const creatorId = await resolveObsWidgetCreator(request, body.token);

      if (!creatorId) {
        return json({ error: "Unauthorized to update queue." }, 401);
      }

      const now = new Date().toISOString();

      if (action === "skip") {
        const { data, error } = await admin
          .from("media_share")
          .update({ status: "skipped", skipped_at: now })
          .eq("id", id)
          .eq("creator_id", creatorId)
          .select()
          .maybeSingle();

        if (error || !data) {
          return json({ error: "Failed to skip media request." }, 404);
        }

        broadcastMediaShare(creatorId, { type: "skip", id });
        return json({ success: true, item: data });
      }

      if (action === "play") {
        const { data, error } = await admin
          .from("media_share")
          .update({ status: "playing", played_at: now })
          .eq("id", id)
          .eq("creator_id", creatorId)
          .select()
          .maybeSingle();

        if (error || !data) {
          return json({ error: "Failed to set media playing." }, 404);
        }

        broadcastMediaShare(creatorId, { type: "play", item: data });
        return json({ success: true, item: data });
      }

      if (action === "played") {
        const { data, error } = await admin
          .from("media_share")
          .update({ status: "played", played_at: now })
          .eq("id", id)
          .eq("creator_id", creatorId)
          .select()
          .maybeSingle();

        if (error || !data) {
          return json({ error: "Failed to complete media request." }, 404);
        }

        broadcastMediaShare(creatorId, { type: "played", id });
        return json({ success: true, item: data });
      }

      if (action === "delete") {
        const { error } = await admin
          .from("media_share")
          .delete()
          .eq("id", id)
          .eq("creator_id", creatorId);

        if (error) {
          return json({ error: "Failed to delete media request." }, 500);
        }

        broadcastMediaShare(creatorId, { type: "queue_updated", id });
        return json({ success: true });
      }

      return json({ error: `Unknown queue action: ${action}` }, 400);
    }

    // 2. Queue addition: validate and enqueue
    const youtubeUrl = body.youtube_url || body.url;
    if (!youtubeUrl || typeof youtubeUrl !== "string") {
      return json({ error: "YouTube URL is required." }, 400);
    }

    const creatorId = await resolveObsWidgetCreator(request, body.token);
    if (!creatorId) {
      return json({ error: "Unauthorized access to media share queue." }, 401);
    }

    const tipId = body.tip_id || body.tipId || null;
    if (tipId !== null) {
      if (typeof tipId !== "string") {
        return json({ error: "Invalid tip association." }, 400);
      }

      const tipOwnerMatches = await tipBelongsToCreator(admin, tipId, creatorId);
      if (!tipOwnerMatches) {
        return json({ error: "Invalid tip association." }, 403);
      }
    }

    // Validate YouTube URL
    const apiKey = process.env.YOUTUBE_API_KEY;
    const validation = await validateYouTubeVideo(youtubeUrl, apiKey);
    if (!validation.valid || !validation.videoId) {
      return json({ error: validation.error || "Invalid YouTube video." }, 400);
    }

    const tipperName = (body.tipper_name || body.tipperName || "Anonymous").trim().slice(0, 50);
    const title = validation.title || "YouTube Video";
    const thumbnailUrl = validation.thumbnailUrl || null;
    const durationSeconds = validation.durationSeconds || body.duration_seconds || 180;

    const { data, error } = await admin
      .from("media_share")
      .insert({
        creator_id: creatorId,
        tipper_name: tipperName,
        youtube_url: youtubeUrl,
        youtube_video_id: validation.videoId,
        title,
        thumbnail_url: thumbnailUrl,
        duration_seconds: durationSeconds,
        status: "pending",
        tip_id: tipId,
      })
      .select()
      .single();

    if (error || !data) {
      return json({ error: "Failed to enqueue media request." }, 500);
    }

    broadcastMediaShare(creatorId, { type: "queue_added", item: data });

    return json({ success: true, item: data }, 201);
  } catch {
    return json({ error: "Failed to manage media queue." }, 500);
  }
}
