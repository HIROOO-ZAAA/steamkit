import "server-only";

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth?.user) return json({ error: "unauthorized" }, 401);

  const url = new URL(request.url);
  const cloneId = url.pathname.split("/").at(-2);

  // Verify the clone belongs to the authenticated user
  const { data: clone, error: lookupError } = await supabase
    .from("voice_clones")
    .select("id, owner_id, voicestudio_voice_id, consent_revoked_at")
    .eq("id", cloneId)
    .single();

  if (lookupError) return json({ error: "Voice clone not found." }, 404);
  if (clone.owner_id !== auth.user.id) return json({ error: "Forbidden." }, 403);

  if (clone.consent_revoked_at) return json({ error: "Consent already revoked." }, 400);

  // Mark consent as revoked in the DB
  const { error: updateError } = await supabase
    .from("voice_clones")
    .update({ consent_revoked_at: new Date().toISOString() })
    .eq("id", cloneId);

  if (updateError) return json({ error: "Could not revoke consent." }, 503);

  // Delete the upstream VoiceStudio voice if one was created
  if (clone.voicestudio_voice_id) {
    try {
      const { deleteVoiceStudioVoice } = await import("@/lib/voice/voicestudio");
      await deleteVoiceStudioVoice(clone.voicestudio_voice_id);
    } catch (error) {
      console.error(
        `[voice-clones] revoke clone ${cloneId}: provider voice deletion failed:`,
        error,
      );
      // Don't fail the whole request — the DB record is what matters.
    }
  }

  return json({ ok: true, revokedAt: clone.consent_revoked_at }, 200);
}