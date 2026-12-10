import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const limiter = readFileSync("src/lib/payments/rate-limit.ts", "utf8");
const nginx = readFileSync("nginx.conf", "utf8");
const compose = readFileSync("docker-compose.yml", "utf8");
const migration = readFileSync(
  "supabase/migrations/20261125000000_security_hardening.sql",
  "utf8",
);
const bootstrap = readFileSync("supabase_schema.sql", "utf8");
const shareCodeMigration = readFileSync(
  "supabase/migrations/20261126000002_share_code_contract.sql",
  "utf8",
);
const voiceCloneMigration = readFileSync(
  "supabase/migrations/20261126000000_voice_clone_label_compat.sql",
  "utf8",
);
const subscriberResolver = readFileSync(
  "src/lib/payments/subscriber.ts",
  "utf8",
);

test("payment rate limits use the proxy-provided address helper", () => {
  assert.match(limiter, /getTrustedRateLimitAddress\(request\.headers\)/);
  assert.doesNotMatch(limiter, /x-forwarded-for/i);
  assert.doesNotMatch(nginx, /proxy_add_x_forwarded_for/);
  assert.match(nginx, /proxy_set_header X-Forwarded-For \$remote_addr;/);
});

test("the app is private behind loopback Nginx ingress", () => {
  assert.doesNotMatch(compose, /3000:3000/);
  assert.match(compose, /127\.0\.0\.1:80:80/);
});

test("manual null-tip spins require the authenticated creator", () => {
  assert.match(
    migration,
    /p_tip_id is null and auth\.uid\(\) is distinct from v_creator/i,
  );
  assert.match(
    migration,
    /grant execute on function public\.streamkit_spin_wheel\(text, uuid\) to anon, authenticated/i,
  );
  assert.match(
    migration,
    /t\.created_at > now\(\) - interval '30 minutes'/i,
  );
});

test("rate-limit cleanup is indexed, batched, and service-role only", () => {
  assert.match(migration, /payment_request_limits_window_started_at_idx/);
  assert.match(migration, /limit 200\s+for update skip locked/i);
  assert.match(
    migration,
    /grant execute on function public\.streamkit_allow_payment_request\(text, integer, integer\) to service_role/i,
  );
  assert.match(bootstrap, /limit 200\s+for update skip locked/i);
});

test("share-code imports require confirmation before replacing existing sections", () => {
  assert.match(shareCodeMigration, /p_confirm_replace boolean default false/i);
  assert.match(shareCodeMigration, /v_replace_sections text\[\]/i);
  assert.match(
    shareCodeMigration,
    /Import would replace existing % settings/i,
  );
  assert.match(
    shareCodeMigration,
    /streamkit_import_share_code\(text, text\[\], boolean\)/i,
  );
});

test("voice-clone label backfill cannot leave null labels", () => {
  assert.match(voiceCloneMigration, /'Voice ' \|\| id::text/);
  assert.match(voiceCloneMigration, /alter column label set not null/i);
  assert.doesNotMatch(voiceCloneMigration, /set label = coalesce\(label, name\)/);
});

test("subscriber identity resolution is creator-scoped and deterministic", () => {
  assert.match(subscriberResolver, /UUID_PATTERN\.test\(candidate\)/);
  assert.match(subscriberResolver, /\.eq\("creator_id", creatorId\)/);
  assert.match(subscriberResolver, /\.eq\("user_id", candidate\)/);
  assert.doesNotMatch(subscriberResolver, /display_name\.ilike/);
  assert.doesNotMatch(subscriberResolver, /username\.ilike/);
});
