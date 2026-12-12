import type { createAdminClient } from "@/lib/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function resolveSubscriberId(
  supabase: ReturnType<typeof createAdminClient>,
  donorName: string | null | undefined,
  creatorId: string | null | undefined,
): Promise<string | null> {
  const candidate = donorName?.trim();
  if (!candidate || !creatorId || !UUID_PATTERN.test(candidate)) {
    return null;
  }

  const { data, error } = await supabase
    .from("subscriptions")
    .select("user_id")
    .eq("creator_id", creatorId)
    .eq("user_id", candidate)
    .maybeSingle();

  if (error || !data?.user_id) {
    return null;
  }

  return data.user_id;
}
