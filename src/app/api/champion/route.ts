import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthenticatedCreator } from "@/lib/mediashare/creator-auth";
import { broadcastChampionUpdate, ChampionData } from "@/lib/overlay/chat-champion-sse";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: NextRequest) {
  try {
    const creatorId = await resolveAuthenticatedCreator(request);
    if (!creatorId) {
      return json({ error: "Creator ID is required." }, 401);
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("champion")
      .select("*")
      .eq("creator_id", creatorId)
      .maybeSingle();

    if (error) {
      return json({ error: "Failed to load champion data." }, 500);
    }

    return json({ success: true, champion: data || null });
  } catch {
    return json({ error: "Failed to load champion data." }, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const creatorId = await resolveAuthenticatedCreator(request);

    if (!creatorId) {
      return json({ error: "Creator ID is required." }, 401);
    }

    const donorName = (body.donor_name || body.donorName || "Anonymous").trim().slice(0, 50);
    const totalAmount = Number(body.total_amount ?? body.totalAmount ?? 0);
    const currency = body.currency || "USD";
    const message = body.message || null;
    const title = body.title || "Stream Champion";
    const avatarUrl = body.avatar_url || body.avatarUrl || null;

    const admin = createAdminClient();

    // Check existing champion to see previous leader
    const { data: existing, error: existingError } = await admin
      .from("champion")
      .select("donor_name, total_amount")
      .eq("creator_id", creatorId)
      .maybeSingle();

    if (existingError) {
      return json({ error: "Failed to load champion data." }, 500);
    }

    const previousDonor = existing?.donor_name || null;

    const { data, error } = await admin
      .from("champion")
      .upsert(
        {
          creator_id: creatorId,
          donor_name: donorName,
          avatar_url: avatarUrl,
          total_amount: totalAmount,
          currency,
          message,
          title,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "creator_id" }
      )
      .select()
      .single();

    if (error || !data) {
      return json({ error: "Failed to update champion." }, 500);
    }

    const payload: ChampionData = {
      ...data,
      previous_donor_name: previousDonor,
    };

    broadcastChampionUpdate(creatorId, payload);

    return json({ success: true, champion: payload });
  } catch {
    return json({ error: "Failed to update champion." }, 500);
  }
}
