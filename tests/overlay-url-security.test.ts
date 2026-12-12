import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildSecureOverlayUrl,
  secureOverlayOrigin,
} from "../src/lib/overlay/secure-url.ts";

test("upgrades public HTTP origins to HTTPS", () => {
  assert.equal(
    secureOverlayOrigin("http://streamkit.example"),
    "https://streamkit.example",
  );
});

test("keeps loopback HTTP origins usable for local OBS development", () => {
  assert.equal(secureOverlayOrigin("http://localhost:3000"), "http://localhost:3000");
  assert.equal(secureOverlayOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(secureOverlayOrigin("http://[::1]:3000"), "http://[::1]:3000");
});

test("rejects unsupported protocols, credentials, and public custom ports", () => {
  assert.equal(secureOverlayOrigin("javascript:alert(1)"), null);
  assert.equal(secureOverlayOrigin("https://user:pass@streamkit.example"), null);
  assert.equal(secureOverlayOrigin("http://streamkit.example:8080"), null);
});

test("encodes token values and refuses cross-origin overlay paths", () => {
  assert.equal(
    buildSecureOverlayUrl(
      "http://streamkit.example",
      "/overlay/alerts",
      "token&value=1",
    ),
    "https://streamkit.example/overlay/alerts?token=token%26value%3D1",
  );
  assert.equal(
    buildSecureOverlayUrl("https://streamkit.example", "//evil.example/path", "secret"),
    null,
  );
});

test("all dashboard OBS link builders use the secure URL helper", () => {
  const sources = [
    "src/app/dashboard/ObsLinkRow.tsx",
    "src/components/dashboard/ObsLinkRow.tsx",
    "src/app/dashboard/widgets/alerts/page.tsx",
    "src/app/dashboard/widgets/goals/page.tsx",
    "src/app/dashboard/widgets/leaderboard/page.tsx",
    "src/app/dashboard/widget-overlays/page.tsx",
    "src/app/dashboard/payments/tips/page.tsx",
  ];

  for (const path of sources) {
    assert.match(readFileSync(path, "utf8"), /buildSecureOverlayUrl/);
  }
});
