import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const REDEEM_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const SUBSCRIBER_A = "33333333-3333-3333-3333-333333333333";
const STATE_KEY = "__streamkitCreatorSpendTestState";

type QueryCall = { table: string; filters: Record<string, unknown> };
type RpcCall = { name: string; args: Record<string, unknown> };
type PublishCall = { creatorId: string; event: string; payload: unknown };
type TestState = {
  sessionUser: { id: string } | null;
  sessionThrows: boolean;
  redeemRow: Record<string, unknown> | null;
  fanPointsRow: Record<string, unknown> | null;
  dbErrorTable: string | null;
  queryCalls: QueryCall[];
  rpcCalls: RpcCall[];
  rpcData: unknown;
  rpcError: { message: string } | null;
  publishCalls: PublishCall[];
  publishError: Error | null;
  sessionClientCalls: number;
  adminClientCalls: number;
};

function successfulClaim(): Record<string, unknown> {
  return {
    claim_id: "claim-1",
    redeem_id: REDEEM_A,
    title: "Creator A Redeem",
    type: "text",
    cost: 10,
    config: { prompt: "hello" },
    input_text: "hello",
    input_data: { answer: "yes" },
    status: "pending",
    new_balance: 15,
    creator_id: CREATOR_A,
    subscriber_id: SUBSCRIBER_A,
    points_spent: 10,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

function initialState(): TestState {
  return {
    sessionUser: null,
    sessionThrows: false,
    redeemRow: { id: REDEEM_A, creator_id: CREATOR_A, status: "active" },
    fanPointsRow: {
      creator_id: CREATOR_A,
      subscriber_id: SUBSCRIBER_A,
      balance: 25,
    },
    dbErrorTable: null,
    queryCalls: [],
    rpcCalls: [],
    rpcData: successfulClaim(),
    rpcError: null,
    publishCalls: [],
    publishError: null,
    sessionClientCalls: 0,
    adminClientCalls: 0,
  };
}

const state = initialState();
(globalThis as Record<string, unknown>)[STATE_KEY] = state;

function resetState() {
  Object.assign(state, initialState());
}

function signIn(userId: string) {
  state.sessionUser = { id: userId };
}

const moduleSources: Record<string, string> = {
  "mock:next-server": `
    export const NextResponse = {
      json: (data, init) => Response.json(data, init),
    };
  `,
  "mock:server-only": "export {};",
  "mock:server": `
    export async function createClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      state.sessionClientCalls += 1;
      return {
        auth: {
          getUser: async () => {
            if (state.sessionThrows) throw new Error("session failure");
            return { data: { user: state.sessionUser }, error: null };
          },
        },
      };
    }
  `,
  "mock:admin": `
    export function createAdminClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      state.adminClientCalls += 1;
      return {
        from: (table) => {
          const filters = {};
          const builder = {
            select: () => builder,
            eq: (column, value) => {
              filters[column] = value;
              return builder;
            },
            maybeSingle: async () => {
              state.queryCalls.push({ table, filters: { ...filters } });
              if (state.dbErrorTable === table) {
                return { data: null, error: { message: "internal query detail" } };
              }
              let row = null;
              if (table === "profiles") {
                row = state.sessionUser ? { id: state.sessionUser.id } : null;
              }
              if (table === "redeems") row = state.redeemRow;
              if (table === "fan_points") row = state.fanPointsRow;
              const matches = row && Object.entries(filters).every(
                ([key, value]) => row[key] === value
              );
              return { data: matches ? { ...row } : null, error: null };
            },
          };
          return builder;
        },
        rpc: async (name, args) => {
          state.rpcCalls.push({ name, args });
          return { data: state.rpcData, error: state.rpcError };
        },
      };
    }
  `,
  "mock:events": `
    export function publishOverlayEvent(creatorId, event, payload) {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      if (state.publishError) throw state.publishError;
      state.publishCalls.push({ creatorId, event, payload });
    }
  `,
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
  "@/lib/supabase/server": "mock:server",
  "@/lib/supabase/admin": "mock:admin",
  "@/lib/spend/authorization": new URL(
    "../src/lib/spend/authorization.ts",
    import.meta.url
  ).href,
  "@/lib/spend/event": new URL(
    "../src/lib/spend/event.ts",
    import.meta.url
  ).href,
  "@/app/api/events/route": "mock:events",
};

type HookContext = Record<string, unknown>;
type ResolveResult = { url: string; shortCircuit: boolean };
type LoadResult = { format: string; source: string; shortCircuit: boolean };
type RegisterHooks = (hooks: {
  resolve: (
    specifier: string,
    context: HookContext,
    nextResolve: (specifier: string, context: HookContext) => ResolveResult
  ) => ResolveResult;
  load: (
    url: string,
    context: HookContext,
    nextLoad: (url: string, context: HookContext) => LoadResult
  ) => LoadResult;
}) => void;

const { registerHooks } = nodeModule as unknown as {
  registerHooks: RegisterHooks;
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const mocked = mockSpecifiers[specifier];
    if (mocked) {
      return { url: mocked, shortCircuit: true };
    }
    if (specifier.startsWith("mock:")) {
      return { url: specifier, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const source = moduleSources[url];
    if (source !== undefined) {
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { POST } = await import("../src/app/api/creator/redeems/spend/route.ts");

function createPostRequest(body: Record<string, unknown>, query = "") {
  return new Request(`http://localhost/api/creator/redeems/spend${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

function spendBody(overrides: Record<string, unknown> = {}) {
  return {
    redeem_id: REDEEM_A,
    subscriber_id: SUBSCRIBER_A,
    input_text: "hello",
    input_data: { answer: "yes" },
    ...overrides,
  };
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

async function claimFromResponse(response: Response): Promise<Record<string, unknown>> {
  return (await responseBody(response)).claim as Record<string, unknown>;
}

describe("creator redeem spend session-only authorization", () => {
  beforeEach(resetState);

  it("rejects anonymous creator spend before any database operation", async () => {
    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.equal(state.sessionClientCalls, 1);
    assert.equal(state.adminClientCalls, 0);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("derives creator_id from the session and treats subscriber_id as the target", async () => {
    signIn(CREATOR_A);

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 200);
    assert.equal(state.rpcCalls.length, 1);
    assert.equal(state.rpcCalls[0]?.name, "spend_fan_points");
    assert.deepEqual(Object.keys(state.rpcCalls[0]?.args ?? {}).sort(), [
      "p_creator_id",
      "p_input_data",
      "p_input_text",
      "p_redeem_id",
      "p_subscriber_id",
    ]);
    assert.deepEqual(state.rpcCalls[0]?.args, {
      p_creator_id: CREATOR_A,
      p_redeem_id: REDEEM_A,
      p_subscriber_id: SUBSCRIBER_A,
      p_input_text: "hello",
      p_input_data: { answer: "yes" },
    });
    assert.deepEqual(state.queryCalls, [
      { table: "profiles", filters: { id: CREATOR_A } },
      { table: "redeems", filters: { id: REDEEM_A } },
      {
        table: "fan_points",
        filters: { creator_id: CREATOR_A, subscriber_id: SUBSCRIBER_A },
      },
    ]);
    assert.deepEqual(state.publishCalls.map((call) => call.creatorId), [CREATOR_A]);
  });

  it("rejects a body creator_id with HTTP 400", async () => {
    signIn(CREATOR_A);

    const response = await POST(
      createPostRequest(spendBody({ creator_id: CREATOR_A }))
    );

    assert.equal(response.status, 400);
    assert.match(
      (await responseBody(response)).error as string,
      /Forbidden authority field: creator_id/
    );
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("rejects overlay tokens in the body and query with HTTP 400", async () => {
    signIn(CREATOR_A);

    const bodyResponse = await POST(
      createPostRequest(spendBody({ token: "obs-token" }))
    );
    const queryResponse = await POST(
      createPostRequest(spendBody(), "?overlay_token=obs-token")
    );

    assert.equal(bodyResponse.status, 400);
    assert.equal(queryResponse.status, 400);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("rejects subscriber_id supplied as a query parameter", async () => {
    signIn(CREATOR_A);

    const response = await POST(
      createPostRequest(spendBody(), "?subscriber_id=" + SUBSCRIBER_A)
    );

    assert.equal(response.status, 400);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("does not let a creator spend for another creator", async () => {
    signIn(CREATOR_A);
    state.redeemRow = { id: REDEEM_A, creator_id: CREATOR_B, status: "active" };

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "Creator does not own this redeem.",
    });
    assert.deepEqual(state.rpcCalls, []);
  });
});

describe("creator redeem spend validation", () => {
  beforeEach(resetState);

  it("returns 404 when the redeem does not exist", async () => {
    signIn(CREATOR_A);
    state.redeemRow = null;

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 404);
    assert.deepEqual(await responseBody(response), { error: "Redeem not found." });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("returns 409 when the redeem is not active", async () => {
    signIn(CREATOR_A);
    state.redeemRow = { id: REDEEM_A, creator_id: CREATOR_A, status: "deleted" };

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 409);
    assert.deepEqual(await responseBody(response), {
      error: "Redeem is not active.",
    });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("requires the fan-points relationship for the creator and target subscriber", async () => {
    signIn(CREATOR_A);
    state.fanPointsRow = null;

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "Subscriber points account is invalid for this creator.",
    });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("does not add a subscription requirement", () => {
    const routeSource = readFileSync(
      "src/app/api/creator/redeems/spend/route.ts",
      "utf8"
    );
    const helperSource = readFileSync("src/lib/spend/authorization.ts", "utf8");

    assert.doesNotMatch(routeSource, /subscriptions/);
    assert.doesNotMatch(helperSource, /subscriptions/);
  });
});

describe("creator redeem spend RPC and event contract", () => {
  beforeEach(resetState);

  it("maps known RPC failures to controlled client responses", async () => {
    const cases = [
      ["Redeem not found", 404, "Redeem not found."],
      ["Redeem not active", 409, "Redeem is not active."],
      ["Unauthorized creator for redeem", 403, "Creator does not own this redeem."],
      [
        "Subscriber points account does not belong to creator",
        403,
        "Subscriber points account is invalid for this creator.",
      ],
      ["Insufficient points", 409, "Insufficient points."],
      ["On cooldown", 429, "Redeem is on cooldown."],
      ["Stream limit reached", 409, "Redeem stream limit reached."],
      ["User stream limit reached", 409, "Redeem user limit reached."],
    ] as const;

    for (const [message, status, error] of cases) {
      resetState();
      signIn(CREATOR_A);
      state.rpcError = { message };

      const response = await POST(createPostRequest(spendBody()));

      assert.equal(response.status, status, message);
      assert.deepEqual(await responseBody(response), { error }, message);
      assert.deepEqual(state.publishCalls, [], message);
    }
  });

  it("does not expose unexpected database error text", async () => {
    signIn(CREATOR_A);
    state.rpcError = { message: "secret internal database detail" };

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 500);
    assert.deepEqual(body, { error: "Internal server error" });
    assert.equal(
      JSON.stringify(body).includes("secret internal database detail"),
      false
    );
  });

  it("returns and publishes only allowlisted claim fields", async () => {
    signIn(CREATOR_A);

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(body), ["claim", "event_type"]);
    assert.equal(body.event_type, "redeem_trigger");

    const claim = body.claim as Record<string, unknown>;
    assert.deepEqual(Object.keys(claim), [
      "claim_id",
      "redeem_id",
      "title",
      "type",
      "cost",
      "config",
      "input_text",
      "status",
      "new_balance",
    ]);
    assert.equal("input_data" in claim, false);
    for (const field of [
      "creator_id",
      "subscriber_id",
      "points_spent",
      "created_at",
      "updated_at",
    ]) {
      assert.equal(field in claim, false);
      assert.equal(JSON.stringify(body).includes(field), false);
    }

    assert.equal(state.publishCalls.length, 1);
    assert.equal(state.publishCalls[0]?.event, "redeem_trigger");
    assert.equal(state.publishCalls[0]?.creatorId, CREATOR_A);
    const eventPayload = state.publishCalls[0]?.payload as Record<string, unknown>;
    assert.deepEqual(Object.keys(eventPayload), ["claim"]);
    const eventClaim = eventPayload.claim as Record<string, unknown>;
    assert.deepEqual(Object.keys(eventClaim), Object.keys(claim));
    assert.equal("input_data" in eventClaim, false);
    assert.equal(JSON.stringify(eventPayload).includes("input_data"), false);
    assert.equal(JSON.stringify(body).includes("yes"), false);
    assert.equal("creator_id" in eventClaim, false);
    assert.equal("subscriber_id" in eventClaim, false);
  });

  it("keeps a successful redemption when publishing fails", async () => {
    signIn(CREATOR_A);
    state.publishError = new Error("SSE bus unavailable");

    const response = await POST(createPostRequest(spendBody()));

    assert.equal(response.status, 200);
    assert.equal((await responseBody(response)).event_type, "redeem_trigger");
    assert.deepEqual(state.publishCalls, []);
    assert.equal(state.rpcCalls.length, 1);
  });
});

describe("creator redeem spend nested claim sanitization", () => {
  beforeEach(resetState);

  function withConfig(config: unknown): Record<string, unknown> {
    return { ...successfulClaim(), config };
  }

  it("preserves valid config fields and removes unknown nested keys", async () => {
    signIn(CREATOR_A);
    state.rpcData = withConfig({
      display_duration: 250,
      border_color: "#AbCdEf",
      icon: "🔥",
      prompt: "secret",
      color: "#ff0000",
    });

    const claim = await claimFromResponse(
      await POST(createPostRequest(spendBody()))
    );

    assert.deepEqual(claim.config, {
      display_duration: 250,
      border_color: "#AbCdEf",
      icon: "🔥",
    });
    assert.equal(JSON.stringify(claim).includes("secret"), false);
  });

  it("preserves valid hexadecimal border colors", async () => {
    for (const color of ["#fff", "#abcd", "#112233", "#11223344", "#A1B2C3"]) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig({ border_color: color });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, { border_color: color });
    }
  });

  it("preserves approved CSS named colors", async () => {
    for (const color of ["teal", "ORANGE"]) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig({ border_color: color });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, { border_color: color });
    }
  });

  it("drops invalid, URL-based, and oversized border colors", async () => {
    const colors = [
      "url(https://example.com/x.png)",
      "expression(alert(1))",
      "red; background: url(https://example.com/x.png)",
      "#fff\u0000",
      `#${"f".repeat(100)}`,
      "lightgoldenrodyellow",
    ];

    for (const color of colors) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig({ border_color: color });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, {});
    }
  });

  it("drops invalid and non-finite display durations", async () => {
    const durations: unknown[] = [
      "1000",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      {},
      [],
    ];

    for (const displayDuration of durations) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig({ display_duration: displayDuration });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, {});
    }
  });

  it("preserves valid icons and drops oversized or control-character icons", async () => {
    signIn(CREATOR_A);
    state.rpcData = withConfig({ icon: "🚀" });

    const validClaim = await claimFromResponse(
      await POST(createPostRequest(spendBody()))
    );

    assert.deepEqual(validClaim.config, { icon: "🚀" });

    for (const icon of ["x".repeat(33), "ok\u0007"]) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig({ icon });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, {});
    }
  });

  it("handles missing, null, and malformed config without throwing", async () => {
    const configs: unknown[] = [undefined, null, "config", [], 42, true];

    for (const config of configs) {
      resetState();
      signIn(CREATOR_A);
      state.rpcData = withConfig(config);

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.equal("config" in claim, false);
    }

    resetState();
    signIn(CREATOR_A);
    const missingConfig = successfulClaim();
    delete missingConfig.config;
    state.rpcData = missingConfig;

    const claim = await claimFromResponse(
      await POST(createPostRequest(spendBody()))
    );

    assert.equal("config" in claim, false);
  });

  it("never publishes input_data in the HTTP or SSE claim", async () => {
    signIn(CREATOR_A);
    state.rpcData = {
      ...successfulClaim(),
      input_data: { secret: "viewer-private", nested: { token: "do-not-publish" } },
    };

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);
    const claim = body.claim as Record<string, unknown>;

    assert.equal(response.status, 200);
    assert.equal("input_data" in claim, false);
    assert.equal(JSON.stringify(body).includes("viewer-private"), false);

    const eventPayload = state.publishCalls[0]?.payload as Record<string, unknown>;
    const eventClaim = eventPayload.claim as Record<string, unknown>;
    assert.equal("input_data" in eventClaim, false);
    assert.equal(JSON.stringify(eventPayload).includes("do-not-publish"), false);
  });
});
