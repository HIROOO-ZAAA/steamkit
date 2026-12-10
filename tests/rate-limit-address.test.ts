import assert from "node:assert/strict";
import test from "node:test";

import { getTrustedRateLimitAddress } from "../src/lib/payments/rate-limit-address.ts";

test("uses the proxy-provided real address and ignores forwarded chains", () => {
  const headers = new Headers({
    "x-real-ip": "203.0.113.7",
    "x-forwarded-for": "198.51.100.99, 203.0.113.7",
  });

  assert.equal(getTrustedRateLimitAddress(headers), "203.0.113.7");
});

test("uses a single proxy-provided IPv6 address", () => {
  assert.equal(
    getTrustedRateLimitAddress(new Headers({ "x-real-ip": "2001:db8::8" })),
    "2001:db8::8",
  );
});

test("falls back to one shared safe bucket for missing or malformed proxy values", () => {
  assert.equal(getTrustedRateLimitAddress(new Headers()), "unknown");
  assert.equal(
    getTrustedRateLimitAddress(
      new Headers({ "x-forwarded-for": "198.51.100.22" }),
    ),
    "unknown",
  );
  assert.equal(
    getTrustedRateLimitAddress(new Headers({ "x-real-ip": "not-an-ip" })),
    "unknown",
  );
});
