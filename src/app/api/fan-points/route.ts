import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
}

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user?.id) {
    return unauthorized();
  }

  const subscriberId = new URL(request.url).searchParams.get("subscriber_id");
  if (!subscriberId) {
    return NextResponse.json(
      { error: "subscriber_id required" },
      { status: 400 },
    );
  }

  let query = supabase
    .from("fan_points")
    .select("balance, total_earned, total_spent, created_at, updated_at")
    .eq("subscriber_id", subscriberId);

  if (subscriberId !== user.id) {
    query = query.eq("creator_id", user.id);
  }

  const { data, error } = await query.single();
  if (error && error.code !== "PGRST116") {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    balance: data?.balance ?? 0,
    total_earned: data?.total_earned ?? 0,
    total_spent: data?.total_spent ?? 0,
    created_at: data?.created_at,
    updated_at: data?.updated_at,
  });
}

export async function POST(_request: NextRequest) {
  return NextResponse.json(
    { error: "Public fan point awards are disabled." },
    { status: 403 },
  );
}
