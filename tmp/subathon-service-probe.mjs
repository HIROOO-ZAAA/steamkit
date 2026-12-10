import { createClient } from "@supabase/supabase-js";

const client = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const result = await client
  .from("subathons")
  .select("user_id")
  .limit(1);

console.log(
  JSON.stringify({
    target: new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host,
    ok: !result.error,
    status: result.error?.status ?? null,
    code: result.error?.code ?? null,
    message: result.error?.message ?? null,
  }),
);

if (result.error) process.exitCode = 1;
