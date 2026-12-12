import assert from "node:assert/strict";
import test from "node:test";

import { POST } from "../src/app/api/payments/aba/verify/route.ts";

function makeRequest(url: string): Request {
  return new Request("http://localhost/api/payments/aba/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
}

test("rejects a provider-looking URL with a custom port before fetching", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("fetch must not be called");
  });

  const response = await POST(makeRequest("https://link.payway.com.kh:8443/x") as never);

  assert.equal(response.status, 422);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("refuses a redirect to a non-ABA host before making a second request", async (t) => {
  const calls: string[] = [];
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      assert.equal(init?.redirect, "manual");
      return new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/private" },
      });
    },
  );

  const response = await POST(makeRequest("https://link.payway.com.kh/x") as never);

  assert.equal(response.status, 422);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(calls, ["https://link.payway.com.kh/x"]);
});

test("refuses an HTTPS-to-HTTP redirect even when the hostname is allowlisted", async (t) => {
  const calls: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      assert.equal(init?.redirect, "manual");
      return new Response(null, {
        status: 302,
        headers: { Location: "http://checkout.payway.com.kh/next" },
      });
    },
  );

  const response = await POST(makeRequest("https://link.payway.com.kh/x") as never);

  assert.equal(response.status, 422);
  assert.equal(calls.length, 1);
});

test("follows a bounded redirect only while every host remains allowlisted", async (t) => {
  const calls: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      assert.equal(init?.redirect, "manual");
    if (calls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://checkout.payway.com.kh/next" },
      });
    }
    return new Response("<html></html>", { status: 200 });
  });

  const response = await POST(makeRequest("https://link.payway.com.kh/x") as never);

  assert.equal(response.status, 422);
  assert.deepEqual(calls, [
    "https://link.payway.com.kh/x",
    "https://checkout.payway.com.kh/next",
  ]);
});
