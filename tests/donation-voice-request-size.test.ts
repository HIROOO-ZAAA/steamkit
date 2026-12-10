import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  isDeclaredDonationVoiceBodyTooLarge,
  MAX_DONATION_VOICE_REQUEST_BYTES,
} from "../src/lib/voice/donation-voice-size.ts";

test("accepts an absent or bounded content length", () => {
  assert.equal(isDeclaredDonationVoiceBodyTooLarge(null), false);
  assert.equal(
    isDeclaredDonationVoiceBodyTooLarge(
      String(MAX_DONATION_VOICE_REQUEST_BYTES),
    ),
    false,
  );
});

test("rejects oversized or malformed declared content lengths", () => {
  assert.equal(
    isDeclaredDonationVoiceBodyTooLarge(
      String(MAX_DONATION_VOICE_REQUEST_BYTES + 1),
    ),
    true,
  );
  assert.equal(isDeclaredDonationVoiceBodyTooLarge("-1"), true);
  assert.equal(isDeclaredDonationVoiceBodyTooLarge("unknown"), true);
});

test("checks declared size before multipart parsing and caps the proxy route", () => {
  const route = readFileSync("src/app/api/donation-voice/route.ts", "utf8");
  const nginx = readFileSync("nginx.conf", "utf8");
  const sizeCheck = route.indexOf("isDeclaredDonationVoiceBodyTooLarge");
  const parse = route.indexOf("request.formData()");

  assert.notEqual(sizeCheck, -1);
  assert.ok(parse > sizeCheck);
    assert.match(
      nginx,
      /location = \/api\/donation-voice\s*\{[^}]*client_max_body_size 2m;/,
    );
});
