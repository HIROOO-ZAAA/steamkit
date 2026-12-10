import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { donationSeconds, subathonSecondsLeft } from "../src/lib/subathon/timer.ts";

test("subathon timer preserves paused state and expires running state", () => {
  const now = Date.parse("2026-12-10T00:00:00.000Z");

  assert.equal(
    subathonSecondsLeft({
      remaining_seconds: 120,
      is_paused: true,
      ends_at: "2026-12-10T00:00:01.000Z",
    }, now),
    120,
  );
  assert.equal(
    subathonSecondsLeft({
      remaining_seconds: 120,
      is_paused: false,
      ends_at: "2026-12-10T00:00:06.500Z",
    }, now),
    7,
  );
  assert.equal(
    subathonSecondsLeft({
      remaining_seconds: 120,
      is_paused: false,
      ends_at: "2026-12-09T23:59:59.000Z",
    }, now),
    0,
  );
});

test("donation conversion supports USD and KHR and rejects invalid values", () => {
  assert.equal(donationSeconds(2, "USD", 1.5), 180);
  assert.equal(donationSeconds(8_000, "KHR", 1), 120);
  assert.equal(donationSeconds(0, "USD", 1), 0);
  assert.equal(donationSeconds(10, "USD", 0), 0);
});

test("dashboard mutations use authoritative Subathon RPCs", () => {
  const dashboard = readFileSync("src/app/dashboard/widgets/subathon/page.tsx", "utf8");

  for (const rpc of [
    "streamkit_ensure_subathon",
    "streamkit_set_subathon_paused",
    "streamkit_add_subathon_time",
    "streamkit_update_subathon_rate",
    "streamkit_reset_subathon",
  ]) {
    assert.match(dashboard, new RegExp(rpc));
  }
  assert.doesNotMatch(dashboard, /\.upsert\(/);
});

test("overlay polls persisted state and uses shared expiry logic", () => {
  const overlay = readFileSync("src/app/overlay/subathon/page.tsx", "utf8");

  assert.match(overlay, /subathonSecondsLeft/);
  assert.match(overlay, /setInterval\(\(\) => void refreshTimer\(\), 2500\)/);
  assert.match(overlay, /ends_at/);
});

test("Subathon migration enforces ownership and trusted donation extension", () => {
  const migration = readFileSync(
    "supabase/migrations/20261210000004_subathon_authoritative_timer.sql",
    "utf8",
  );

  assert.match(migration, /grant select on table public\.subathons to anon, authenticated/i);
  assert.match(migration, /with check \(auth\.uid\(\) = user_id\)/i);
  assert.match(migration, /new\.payment_status is distinct from 'successful'/i);
  assert.match(migration, /new\.payment_transaction_id is null/i);
  assert.match(migration, /new\.currency\) = 'KHR'/i);
  assert.match(migration, /create trigger streamkit_extend_subathon_after_tip/i);
});
