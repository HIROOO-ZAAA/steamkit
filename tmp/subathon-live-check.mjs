import fs from "node:fs";

const lines = fs.readFileSync(".env.local", "utf8").split(/\r?\n/);
function readEnv(name) {
  const line = lines.find((value) => value.startsWith(name + "="));
  if (!line) throw new Error("Missing environment variable: " + name);
  let value = line.slice(name.length + 1).trim();
  if (value.length >= 2 && ((value[0] === "\"" && value.at(-1) === "\"") || (value[0] === "'" && value.at(-1) === "'"))) value = value.slice(1, -1);
  return value;
}

const base = readEnv("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
const anon = readEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
const service = readEnv("SUPABASE_SERVICE_ROLE_KEY");
const checks = [];
async function check(name, path, key, method = "GET", payload) {
  const headers = { apikey: key, Authorization: "Bearer " + key };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(base + path, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const raw = await response.text();
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  checks.push({ name, status: response.status, ok: response.ok, error: response.ok ? undefined : { code: body.code, message: body.message } });
}

await check("anonymous subathon table read/schema", "/rest/v1/subathons?select=user_id,remaining_seconds,is_paused,ends_at&limit=0", anon);
await check("service-role subathon table read/schema", "/rest/v1/subathons?select=user_id,remaining_seconds,is_paused,ends_at&limit=0", service);
await check("anonymous owner RPC access denied", "/rest/v1/rpc/streamkit_ensure_subathon", anon, "POST", {});
await check("service-role owner RPC access denied", "/rest/v1/rpc/streamkit_ensure_subathon", service, "POST", {});

const report = { testedAt: new Date().toISOString(), table: "public.subathons", checks };
fs.writeFileSync("tmp/subathon-live-check.json", JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(JSON.stringify(report));