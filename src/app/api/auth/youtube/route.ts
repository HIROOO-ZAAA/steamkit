import { createClient } from "@/lib/supabase/server";
import { GOOGLE_OAUTH_SCOPES, GOOGLE_OAUTH_OPTIONS } from "@/config/auth";

export const runtime = "nodejs";

function redirect(url: string, status = 302) {
  return new Response(null, {
    status,
    headers: { Location: url },
  });
}

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return redirect("/login?redirect=/dashboard/integrations/youtube-live");
  }

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const redirectUri = process.env.NEXT_PUBLIC_GOOGLE_REDIRECT_URI || `${process.env.NEXT_PUBLIC_APP_URL}/api/auth/youtube/callback`;

  if (!clientId) {
    return redirect("/dashboard/integrations/youtube-live?error=oauth_not_configured");
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_OAUTH_SCOPES,
    access_type: GOOGLE_OAUTH_OPTIONS.queryParams.access_type,
    prompt: GOOGLE_OAUTH_OPTIONS.queryParams.prompt,
    state: user.id,
  });

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  return redirect(authUrl);
}