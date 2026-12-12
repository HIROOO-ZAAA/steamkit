import { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

function resolveOverlayCreator(data: unknown): string | null {
  const row = (Array.isArray(data) ? data[0] : data) as {
    creator_id?: unknown;
  } | null;
  const creatorId = row?.creator_id;
  return typeof creatorId === "string" && creatorId ? creatorId : null;
}

// Resolve creator identity from an OBS overlay token only.
// Intended for low-privilege OBS-facing widget access (event subscriptions,
// queue reads). Does NOT grant access to sensitive creator-management
// operations such as sending go-live notifications or reading financial data.
export async function resolveObsWidgetCreator(
  request: NextRequest,
  bodyToken?: unknown,
): Promise<string | null> {
  const tokens: string[] = [];
  if (typeof bodyToken === "string" && bodyToken) {
    tokens.push(bodyToken);
  }

  const queryToken = request.nextUrl.searchParams.get("token");
  if (queryToken && !tokens.includes(queryToken)) {
    tokens.push(queryToken);
  }

  for (const token of tokens) {
    try {
      const admin = createAdminClient();
      const { data, error } = await admin.rpc("streamkit_resolve_overlay", {
        p_token: token,
      });
      if (error) {
        continue;
      }
      const creatorId = resolveOverlayCreator(data);
      if (creatorId) {
        return creatorId;
      }
    } catch {
      continue;
    }
  }

  return null;
}

// Resolve creator identity from an authenticated Supabase Auth session only.
// Required for sensitive creator-management operations (dashboard actions,
// go-live announcements, financial data reads). Fails closed when no session
// is present; overlay tokens are not accepted here.
export async function resolveAuthenticatedCreator(
  request: NextRequest,
): Promise<string | null> {
  try {
    const sessionClient = await createClient();
    const { data: { user }, error } = await sessionClient.auth.getUser();
    if (error || !user?.id) {
      return null;
    }
    return user.id;
  } catch {
    return null;
  }
}

// Combined resolver retained for backward compatibility with OBS-facing routes
// that accept either a valid overlay token or an authenticated session.
// Not suitable for sensitive creator-management operations.
export async function resolveTrustedCreatorId(
  request: NextRequest,
  bodyToken?: unknown,
): Promise<string | null> {
  const obsCreator = await resolveObsWidgetCreator(request, bodyToken);
  if (obsCreator) {
    return obsCreator;
  }

  const sessionCreator = await resolveAuthenticatedCreator(request);
  if (sessionCreator) {
    return sessionCreator;
  }

  return null;
}
