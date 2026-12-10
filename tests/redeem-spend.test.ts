import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const REDEEM_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VIEWER_A = "33333333-3333-3333-3333-333333333333";
const VIEWER_B = "44444444-4444-4444-4444-444444444444";
const STATE_KEY = "__streamkitViewerSpendTestState";
const MIGRATION_PATH = "supabase/migrations/20261124000000_secure_spend_fan_points.sql";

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
    subscriber_id: VIEWER_A,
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
    fanPointsRow: { creator_id: CREATOR_A, subscriber_id: VIEWER_A, balance: 25 },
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

const { POST } = await import("../src/app/api/redeems/spend/route.ts");

function createPostRequest(body: Record<string, unknown>, query = "") {
  return new Request(`http://localhost/api/redeems/spend${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

function spendBody(overrides: Record<string, unknown> = {}) {
  return {
    redeem_id: REDEEM_A,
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

describe("viewer redeem spend session-only authorization", () => {
  beforeEach(resetState);

  it("rejects anonymous spend before any database operation", async () => {
    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 401);
    assert.deepEqual(body, { error: "Unauthorized." });
    assert.equal(state.sessionClientCalls, 1);
    assert.equal(state.adminClientCalls, 0);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
    assert.deepEqual(state.publishCalls, []);
  });

  it("uses the session profile id as the subscriber and derives the creator from the redeem", async () => {
    signIn(VIEWER_A);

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
      p_subscriber_id: VIEWER_A,
      p_input_text: "hello",
      p_input_data: { answer: "yes" },
    });
    assert.deepEqual(state.queryCalls, [
      { table: "profiles", filters: { id: VIEWER_A } },
      { table: "redeems", filters: { id: REDEEM_A } },
      {
        table: "fan_points",
        filters: { creator_id: CREATOR_A, subscriber_id: VIEWER_A },
      },
    ]);
    assert.deepEqual(state.publishCalls.map((call) => call.creatorId), [CREATOR_A]);
  });

  it("rejects a forged body creator ID with HTTP 400", async () => {
    signIn(VIEWER_A);

    const response = await POST(
      createPostRequest(spendBody({ creator_id: CREATOR_B }))
    );
    const body = await responseBody(response);

    assert.equal(response.status, 400);
    assert.match(body.error as string, /Forbidden authority field: creator_id/);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("rejects an overlay token with HTTP 400", async () => {
    signIn(VIEWER_A);

    const bodyResponse = await POST(
      createPostRequest(spendBody({ token: "obs-token" }))
    );
    const queryResponse = await POST(
      createPostRequest(spendBody(), "?token=obs-token")
    );

    assert.equal(bodyResponse.status, 400);
    assert.equal(queryResponse.status, 400);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("does not let a viewer spend for another subscriber", async () => {
    signIn(VIEWER_A);

    const bodyResponse = await POST(
      createPostRequest(spendBody({ subscriber_id: VIEWER_B }))
    );
    const queryResponse = await POST(
      createPostRequest(spendBody(), "?subscriber_id=" + VIEWER_B)
    );

    assert.equal(bodyResponse.status, 400);
    assert.equal(queryResponse.status, 400);
    assert.deepEqual(state.queryCalls, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("rejects camelCase authority aliases", async () => {
    signIn(VIEWER_A);

    const response = await POST(
      createPostRequest(
        spendBody({ creatorId: CREATOR_B, subscriberId: VIEWER_B })
      )
    );

    assert.equal(response.status, 400);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("ignores a query creator_id instead of treating it as authority", async () => {
    signIn(VIEWER_A);

    const response = await POST(
      createPostRequest(spendBody(), `?creator_id=${CREATOR_B}`)
    );

    assert.equal(response.status, 400);
    assert.deepEqual(state.rpcCalls, []);
  });
});

describe("viewer redeem spend validation", () => {
  beforeEach(resetState);

  it("returns 404 when the redeem does not exist", async () => {
    signIn(VIEWER_A);
    state.redeemRow = null;

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 404);
    assert.deepEqual(body, { error: "Redeem not found." });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("returns 409 when the redeem is not active", async () => {
    signIn(VIEWER_A);
    state.redeemRow = { id: REDEEM_A, creator_id: CREATOR_A, status: "paused" };

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 409);
    assert.deepEqual(body, {
      error: "Redeem is not active.",
    });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("requires the viewer fan-points relationship for the derived creator", async () => {
    signIn(VIEWER_A);
    state.fanPointsRow = {
      creator_id: CREATOR_B,
      subscriber_id: VIEWER_A,
      balance: 25,
    };

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 403);
    assert.deepEqual(body, {
      error: "Subscriber points account is invalid for this creator.",
    });
    assert.deepEqual(state.rpcCalls, []);
  });

  it("returns a generic 500 for pre-validation database errors", async () => {
    signIn(VIEWER_A);
    state.dbErrorTable = "redeems";

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 500);
    assert.deepEqual(body, {
      error: "Internal server error",
    });
    assert.equal(JSON.stringify(body).includes("internal query detail"), false);
    assert.deepEqual(state.rpcCalls, []);
  });
});

describe("viewer redeem spend RPC and event contract", () => {
  beforeEach(resetState);

  it("locks the redeem and subscriber account, checks both creators, and retires the old signature", () => {
    const migration = readFileSync(MIGRATION_PATH, "utf8");
    const normalized = migration.replace(/\s+/g, " ");

    assert.match(
      normalized,
      /create or replace function public\.spend_fan_points\(\s*p_creator_id uuid,\s*p_redeem_id uuid,\s*p_subscriber_id uuid,\s*p_input_text text,\s*p_input_data jsonb\s*\)/
    );
    assert.match(
      normalized,
      /from public\.redeems where id = p_redeem_id for update/i
    );
    assert.match(
      normalized,
      /if p_creator_id is distinct from v_creator_id then raise exception 'Unauthorized creator for redeem'/i
    );
    assert.match(
      normalized,
      /from public\.fan_points where creator_id = v_creator_id and subscriber_id = p_subscriber_id for update/i
    );
    assert.match(
      normalized,
      /if not found then\s*raise exception 'Subscriber points account does not belong to creator'/i
    );
    assert.match(normalized, /status in \('pending', 'fulfilled'\)/i);
    assert.match(
      normalized,
      /if v_cooldown_blocked then raise exception 'On cooldown'/i
    );
    assert.doesNotMatch(normalized, /if not v_cooldown_ok/i);
    assert.match(normalized, /for update/g);
    assert.equal(normalized.match(/for update/g)?.length, 2);
    assert.match(
      normalized,
      /revoke all on function public\.spend_fan_points\(uuid, uuid, uuid, text, jsonb\) from public, anon, authenticated, service_role/
    );
    assert.match(
      normalized,
      /grant execute on function public\.spend_fan_points\(uuid, uuid, uuid, text, jsonb\) to service_role/
    );
    assert.match(
      normalized,
      /revoke all on function public\.spend_fan_points\(uuid, uuid, text, jsonb\) from public, anon, authenticated, service_role/
    );
    assert.doesNotMatch(normalized, /award_fan_points_on_donation/);
  });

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
      signIn(VIEWER_A);
      state.rpcError = { message };

      const response = await POST(createPostRequest(spendBody()));
      const body = await responseBody(response);

      assert.equal(response.status, status, message);
      assert.deepEqual(body, { error }, message);
      assert.deepEqual(state.publishCalls, [], message);
    }
  });

  it("does not expose unexpected database error text", async () => {
    signIn(VIEWER_A);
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
    signIn(VIEWER_A);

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
    assert.equal(claim.new_balance, 15);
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
    signIn(VIEWER_A);
    state.publishError = new Error("SSE bus unavailable");

    const response = await POST(createPostRequest(spendBody()));
    const body = await responseBody(response);

    assert.equal(response.status, 200);
    assert.equal(body.event_type, "redeem_trigger");
    assert.deepEqual(state.publishCalls, []);
    assert.equal(state.rpcCalls.length, 1);
  });

  it("leaves payment-derived award paths intact", () => {
    const statusSource = readFileSync(
      "src/app/api/payments/[paymentId]/status/route.ts",
      "utf8"
    );
    const webhookSource = readFileSync(
      "src/app/api/payments/webhook/route.ts",
      "utf8"
    );
    const fanPointsRouteSource = readFileSync(
      "src/app/api/fan-points/route.ts",
      "utf8"
    );
    const migration = readFileSync(MIGRATION_PATH, "utf8");

    assert.match(statusSource, /award_fan_points_on_donation/);
    assert.match(webhookSource, /award_fan_points_on_donation/);
    assert.doesNotMatch(fanPointsRouteSource, /award_fan_points_on_donation/);
    assert.doesNotMatch(migration, /award_fan_points_on_donation/);
  });
});

describe("viewer redeem spend nested claim sanitization", () => {
  beforeEach(resetState);

  function withConfig(config: unknown): Record<string, unknown> {
    return { ...successfulClaim(), config };
  }

  it("preserves valid config fields and removes unknown nested keys", async () => {
    signIn(VIEWER_A);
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
      signIn(VIEWER_A);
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
      signIn(VIEWER_A);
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
      signIn(VIEWER_A);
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
      signIn(VIEWER_A);
      state.rpcData = withConfig({ display_duration: displayDuration });

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.deepEqual(claim.config, {});
    }
  });

  it("preserves valid icons and drops oversized or control-character icons", async () => {
    signIn(VIEWER_A);
    state.rpcData = withConfig({ icon: "🚀" });

    const validClaim = await claimFromResponse(
      await POST(createPostRequest(spendBody()))
    );

    assert.deepEqual(validClaim.config, { icon: "🚀" });

    for (const icon of ["x".repeat(33), "ok\u0007"]) {
      resetState();
      signIn(VIEWER_A);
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
      signIn(VIEWER_A);
      state.rpcData = withConfig(config);

      const claim = await claimFromResponse(
        await POST(createPostRequest(spendBody()))
      );

      assert.equal("config" in claim, false);
    }

    resetState();
    signIn(VIEWER_A);
    const missingConfig = successfulClaim();
    delete missingConfig.config;
    state.rpcData = missingConfig;

    const claim = await claimFromResponse(
      await POST(createPostRequest(spendBody()))
    );

    assert.equal("config" in claim, false);
  });

  it("never publishes input_data in the HTTP or SSE claim", async () => {
    signIn(VIEWER_A);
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

  it("keeps overlay defaults compatible with omitted config fields", () => {
    const overlaySource = readFileSync(
      "src/app/overlay/redeem/page.tsx",
      "utf8"
    );

    assert.match(overlaySource, /Number\.isFinite\(value\)/);
    assert.match(overlaySource, /const MIN_DISPLAY_DURATION_MS = 1000;/);
    assert.match(overlaySource, /Math\.max\(value, MIN_DISPLAY_DURATION_MS\)/);
    assert.match(overlaySource, /#00ff88/);
    assert.match(overlaySource, /✨/);
  });
});
