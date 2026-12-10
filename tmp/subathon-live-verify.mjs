import fs from "node:fs";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

function loadEnv(file) {
  const values = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || match[1].startsWith("#")) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function errorText(error) {
  if (!error) return "";
  const parts = [error.message, error.code, error.status].filter(Boolean);
  return parts.join(" | ").slice(0, 240);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function unwrap(result, label) {
  if (result.error) throw new Error(label + ": " + errorText(result.error));
  return result.data;
}

function scrub(value) {
  if (value instanceof Error) return value.message;
  return String(value).slice(0, 300);
}

const env = loadEnv(new URL("../.env.local", import.meta.url));
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey =
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
assert(url && anonKey && serviceKey, "Supabase environment is incomplete");

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const stamp = Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
const password = "Sk-" + crypto.randomBytes(18).toString("base64url") + "a1!";
const emailA = "subathon-live-a-" + stamp + "@example.invalid";
const emailB = "subathon-live-b-" + stamp + "@example.invalid";
const results = [];
let failures = 0;
let userA;
let userB;
let clientA;
let clientB;
let paymentId;
let tipId;

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "PASS", detail: detail ?? "" });
  } catch (error) {
    failures += 1;
    results.push({ name, status: "FAIL", detail: scrub(error) });
  }
}

async function note(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "INFO", detail: detail ?? "" });
  } catch (error) {
    failures += 1;
    results.push({ name, status: "FAIL", detail: scrub(error) });
  }
}

async function getRow(client, userId) {
  return unwrap(
    await client
      .from("subathons")
      .select("user_id, remaining_seconds, minutes_per_dollar, is_paused, ends_at")
      .eq("user_id", userId)
      .maybeSingle(),
    "subathons select",
  );
}

async function signIn(email) {
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const authData = unwrap(
    await client.auth.signInWithPassword({ email, password }),
    "password sign-in",
  );
  assert(
    authData?.user?.id && authData?.session?.access_token,
    "sign-in returned no authenticated session",
  );
  return { client, user: authData.user };
}

try {
  const createdA = unwrap(
    await admin.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
      user_metadata: { display_name: "Subathon live verification A" },
    }),
    "create disposable user A",
  );
  const createdB = unwrap(
    await admin.auth.admin.createUser({
      email: emailB,
      password,
      email_confirm: true,
      user_metadata: { display_name: "Subathon live verification B" },
    }),
    "create disposable user B",
  );
  userA = createdA.user;
  userB = createdB.user;
  assert(userA?.id && userB?.id, "admin user creation returned no IDs");
  ({ client: clientA, user: userA } = await signIn(emailA));
  ({ client: clientB, user: userB } = await signIn(emailB));

  await check("authenticated sessions", async () => {
    const a = unwrap(await clientA.auth.getUser(), "get authenticated user A");
    const b = unwrap(await clientB.auth.getUser(), "get authenticated user B");
    assert(a.user?.id === userA.id && b.user?.id === userB.id, "session user mismatch");
    return "two disposable password sessions established";
  });

  await check("owner create/read through RPC and table select", async () => {
    unwrap(await clientA.rpc("streamkit_ensure_subathon"), "ensure_subathon");
    const row = await getRow(clientA, userA.id);
    assert(row?.user_id === userA.id, "owner row was not created");
    assert(typeof row.remaining_seconds === "number", "remaining_seconds is missing");
    assert("ends_at" in row, "ends_at is missing from live table");
    return "owner RPC created a row and authenticated SELECT returned it";
  });

  await note("direct owner table writes", async () => {
    const insert = await clientB
      .from("subathons")
      .insert({ user_id: userB.id, remaining_seconds: 30 })
      .select("user_id")
      .maybeSingle();
    const update = await clientA
      .from("subathons")
      .update({ remaining_seconds: 123 })
      .eq("user_id", userA.id)
      .select("user_id")
      .maybeSingle();
    const directDelete = await clientA
      .from("subathons")
      .delete()
      .eq("user_id", userA.id)
      .select("user_id")
      .maybeSingle();
    const denied = [insert.error, update.error, directDelete.error].filter(Boolean);
    if (denied.length === 3) {
      return "direct INSERT/UPDATE/DELETE denied as designed; owner writes use RPCs";
    }
    if (!insert.error || !update.error || !directDelete.error) {
      await clientA.rpc("streamkit_ensure_subathon");
      await clientB.rpc("streamkit_ensure_subathon");
      throw new Error("one or more direct table writes were unexpectedly allowed");
    }
    throw new Error("direct write results were inconsistent");
  });

  await check("RLS owner mutation boundary", async () => {
    const before = await getRow(clientA, userA.id);
    const update = await clientB
      .from("subathons")
      .update({ remaining_seconds: 999 })
      .eq("user_id", userA.id)
      .select("user_id")
      .maybeSingle();
    const remove = await clientB
      .from("subathons")
      .delete()
      .eq("user_id", userA.id)
      .select("user_id")
      .maybeSingle();
    const after = await getRow(clientA, userA.id);
    assert(update.error || update.data == null, "other user update was not rejected");
    assert(remove.error || remove.data == null, "other user delete was not rejected");
    assert(after?.remaining_seconds === before?.remaining_seconds, "other user changed the owner row");
    return "other authenticated user could not mutate or delete the owner row";
  });

  await note("RLS read policy", async () => {
    const crossRead = await getRow(clientB, userA.id);
    assert(crossRead?.user_id === userA.id, "public read did not return the owner row");
    return "cross-user SELECT is public by design; mutation remains owner-only";
  });

  await check("owner update RPC and refresh state", async () => {
    unwrap(
      await clientA.rpc("streamkit_update_subathon_rate", {
        p_minutes_per_dollar: 2,
      }),
      "update_subathon_rate",
    );
    const row = await getRow(clientA, userA.id);
    assert(Number(row.minutes_per_dollar) === 2, "rate did not persist");
    return "rate RPC persisted 2 minutes per USD";
  });

  await check("reset RPC", async () => {
    unwrap(await clientA.rpc("streamkit_reset_subathon"), "reset_subathon");
    const row = await getRow(clientA, userA.id);
    assert(row.remaining_seconds === 0, "reset did not clear remaining seconds");
    assert(row.is_paused === true && row.ends_at === null, "reset state is not paused/null");
    return "reset cleared seconds, paused the timer, and cleared ends_at";
  });

  await check("add/start/pause RPCs", async () => {
    unwrap(await clientA.rpc("streamkit_add_subathon_time", { p_minutes: 1 }), "add_subathon_time");
    const added = await getRow(clientA, userA.id);
    assert(added.remaining_seconds === 60 && added.is_paused === true, "add RPC state mismatch");
    unwrap(
      await clientA.rpc("streamkit_set_subathon_paused", { p_paused: false }),
      "start_subathon",
    );
    const started = await getRow(clientA, userA.id);
    assert(started.is_paused === false && started.ends_at, "start RPC did not set ends_at");
    return "add and start RPCs produced a running 60-second snapshot";
  });

  await check("OBS polling read path", async () => {
    const anonRow = unwrap(
      await createClient(url, anonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      })
        .from("subathons")
        .select("remaining_seconds, is_paused, ends_at")
        .eq("user_id", userA.id)
        .maybeSingle(),
      "anonymous overlay poll",
    );
    assert(anonRow?.is_paused === false && anonRow?.ends_at, "anonymous poll did not see running state");
    return "anonymous SELECT returned the running timer fields used by the OBS overlay";
  });

  await check("expiry and refresh handling", async () => {
    const started = await getRow(clientA, userA.id);
    const deadline = new Date(started.ends_at).getTime();
    assert(Number.isFinite(deadline), "running row has no valid ends_at");
    let expired = false;
    while (Date.now() <= deadline + 2500) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    const expiredSnapshot = await getRow(clientA, userA.id);
    expired = new Date(expiredSnapshot.ends_at).getTime() <= Date.now();
    assert(expired, "timer did not reach its live expiry boundary");
    unwrap(
      await clientA.rpc("streamkit_set_subathon_paused", { p_paused: true }),
      "pause expired timer",
    );
    const paused = await getRow(clientA, userA.id);
    assert(paused.remaining_seconds === 0 && paused.is_paused && paused.ends_at === null, "expired pause did not settle at zero");
    return "live expiry was observed, then pause RPC refreshed it to zero/null";
  });

  await check("donation extension trigger", async () => {
    unwrap(await clientA.rpc("streamkit_reset_subathon"), "reset before tip");
    unwrap(
      await clientA.rpc("streamkit_update_subathon_rate", {
        p_minutes_per_dollar: 1,
      }),
      "rate before tip",
    );
    paymentId = crypto.randomUUID();
    const tipPayment = unwrap(
      await admin
        .from("payment_transactions")
        .insert({
          id: paymentId,
          creator_id: userA.id,
          donor_name: "Subathon verification",
          amount: 2,
          currency: "USD",
          provider: "aba_payway",
          status: "successful",
          expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        })
        .select("id")
        .single(),
      "insert disposable successful payment",
    );
    assert(tipPayment?.id === paymentId, "payment fixture was not inserted");
    const tip = unwrap(
      await admin
        .from("tips")
        .insert({
          creator_id: userA.id,
          tipper_name: "Subathon verification",
          amount: 2,
          currency: "USD",
          message: "isolated trigger check",
          payment_method: "aba",
          payment_status: "successful",
          payment_transaction_id: paymentId,
        })
        .select("id")
        .single(),
      "insert disposable successful tip",
    );
    tipId = tip.id;
    const row = await getRow(clientA, userA.id);
    assert(row.remaining_seconds === 120, "successful tip did not add 120 seconds");
    return "successful $2 USD tip added exactly 120 seconds";
  });
} catch (error) {
  failures += 1;
  results.push({ name: "test harness", status: "FAIL", detail: scrub(error) });
} finally {
  if (tipId) await admin.from("tips").delete().eq("id", tipId);
  if (paymentId) await admin.from("payment_transactions").delete().eq("id", paymentId);
  if (userA?.id) await admin.from("subathons").delete().eq("user_id", userA.id);
  if (userB?.id) await admin.from("subathons").delete().eq("user_id", userB.id);
  if (userA?.id) await admin.auth.admin.deleteUser(userA.id);
  if (userB?.id) await admin.auth.admin.deleteUser(userB.id);
}

console.log(JSON.stringify({
  target: new URL(url).hostname,
  disposableUsersCleaned: Boolean(userA?.id && userB?.id),
  failures,
  results,
}, null, 2));
if (failures > 0) process.exitCode = 1;
