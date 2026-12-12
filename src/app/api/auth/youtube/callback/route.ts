import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function redirect(url: string, status = 302) {
  return new Response(null, {
    status,
    headers: { Location: url },
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const error = searchParams.get("error");
  const state = searchParams.get("state");

  if (error) {
    console.error("[youtube-oauth-callback] OAuth error:", error);
    return redirect(`/dashboard/integrations/youtube-live?error=${encodeURIComponent(error)}`);
  }

  if (!code) {
    return redirect("/dashboard/integrations/youtube-live?error=no_code");
  }

  if (!state) {
    return redirect("/dashboard/integrations/youtube-live?error=no_state");
  }

  const creatorId = state;

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.NEXT_PUBLIC_GOOGLE_REDIRECT_URI || `${process.env.NEXT_PUBLIC_APP_URL}/api/auth/youtube/callback`;

  if (!clientId || !clientSecret) {
    console.error("[youtube-oauth-callback] Missing Google OAuth credentials");
    return redirect("/dashboard/integrations/youtube-live?error=oauth_not_configured");
  }

  try {
    // Exchange authorization code for tokens
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.json().catch(() => ({}));
      console.error("[youtube-oauth-callback] Token exchange failed:", err);
      return redirect(`/dashboard/integrations/youtube-live?error=token_exchange_failed`);
    }

    const tokens = await tokenRes.json();

    const accessToken = tokens.access_token;
    const refreshToken = tokens.refresh_token;
    const expiresIn = tokens.expires_in || 3600;
    const scope = tokens.scope?.split(" ") || [];
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    // Store tokens in database
    const supabase = createAdminClient();

    const { error: upsertError } = await supabase
      .from("youtube_oauth_tokens")
      .upsert({
        creator_id: creatorId,
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_at: expiresAt,
        scope,
        updated_at: new Date().toISOString(),
      }, {
        onConflict: "creator_id",
      });

    if (upsertError) {
      console.error("[youtube-oauth-callback] Database upsert failed:", upsertError);
      return redirect("/dashboard/integrations/youtube-live?error=db_error");
    }

    // Also fetch and store channel info in streamer_settings for quick access
    const channelRes = await fetch(
      `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true&access_token=${accessToken}`,
      { cache: "no-store" }
    );

    if (channelRes.ok) {
      const channelData = await channelRes.json();
      const channel = channelData.items?.[0];
      if (channel) {
        await supabase
          .from("streamer_settings")
          .upsert({
            user_id: creatorId,
            youtube_api_key: channel.id, // Store channel ID for reference
            updated_at: new Date().toISOString(),
          }, {
            onConflict: "user_id",
          });
      }
    }

    return redirect("/dashboard/integrations/youtube-live?connected=true");
  } catch (e) {
    console.error("[youtube-oauth-callback] Unexpected error:", e);
    return redirect("/dashboard/integrations/youtube-live?error=unexpected");
  }
}