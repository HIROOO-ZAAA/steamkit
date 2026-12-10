import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const SUBSCRIBER_A = "33333333-3333-3333-3333-333333333333";
const SUBSCRIBER_B = "44444444-4444-4444-4444-444444444444";
const STATE_KEY = "__streamkitFanPointsAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type Filter = [string, unknown];

type QueryRecord = {
  table: string;
  filters: Filter[];
  columns?: unknown;
};

type RpcCall = { name: string; args: Record<string, unknown> };

type PointRow = {
  creator_id: string;
  subscriber_id: string;
  balance: number;
  total_earned: number;
  total_spent: number;
  created_at: string;
  updated_at: string;
};

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  overlayRpcCalls: RpcCall[];
  overlayRpcError: { message: string } | null;
  overlayRpcData: unknown;
  fanPointRow: PointRow | null;
  queries: QueryRecord[];
  rpcCalls: RpcCall[];
  createBuilder: (table: string) => unknown;
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    overlayRpcCalls: [],
    overlayRpcError: null,
    overlayRpcData: [],
    fanPointRow: null,
    queries: [],
    rpcCalls: [],
    createBuilder: () => {
      throw new Error("query builder not installed");
    },
  };
}

const state = initialState();
(globalThis as Record<string, unknown>)[STATE_KEY] = state;

function resetState() {
  Object.assign(state, initialState());
  state.createBuilder = createBuilder;
}

function createBuilder(table: string) {
  const filters: Filter[] = [];
  let columns: unknown;

  const builder = {
    select(value?: unknown) {
      columns = value;
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return builder;
    },
    async single() {
      state.queries.push({ table, filters: [...filters], columns });

      const creatorId = filters.find(([column]) => column === "creator_id")?.[1];
      const subscriberId = filters.find(
        ([column]) => column === "subscriber_id"
      )?.[1];
      const row = state.fanPointRow;
      const creatorMatches = creatorId === undefined || row?.creator_id === creatorId;

      if (
        !row ||
        !creatorMatches ||
        row.subscriber_id !== subscriberId
      ) {
        return { data: null, error: null };
      }

      return { data: { ...row }, error: null };
    },
    then(
      resolve: (value: unknown) => unknown,
      reject: (reason: unknown) => unknown
    ) {
      return builder.single().then(resolve, reject);
    },
  };

  return builder;
}

resetState();

const moduleSources: Record<string, string> = {
  "mock:next-server": `
    export class NextRequest extends Request {
      constructor(url, init) {
        super(url, init);
        this.nextUrl = new URL(url);
      }
    }
    export const NextResponse = {
      json: (data, init) => Response.json(data, init),
    };
  `,
  "mock:server-only": "export {};",
  "mock:supabase-js": `
    export function createClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      return {
        from: (table) => state.createBuilder(table),
        rpc: async (name, args) => {
          state.rpcCalls.push({ name, args });
          return { data: 1, error: null };
        },
      };
    }
  `,
  "mock:admin": `
    export function createAdminClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      return {
        rpc: async (name, args) => {
          state.overlayRpcCalls.push({ name, args });
          if (state.overlayRpcError) {
            return { data: state.overlayRpcData, error: state.overlayRpcError };
          }
          const token = args && args.p_token;
          const creatorId = token ? state.overlayTokens[token] : null;
          return { data: creatorId ? [{ creator_id: creatorId }] : [], error: null };
        },
        from: () => {
          throw new Error("authorization must not query Supabase tables");
        },
      };
    }
  `,
  "mock:server": `
    export async function createClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      return {
        auth: {
          getUser: async () => ({ data: { user: state.sessionUser }, error: null }),
        },
        from: (table) => state.createBuilder(table),
      };
    }
  `,
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
  "@supabase/supabase-js": "mock:supabase-js",
  "@/lib/supabase/admin": "mock:admin",
  "@/lib/supabase/server": "mock:server",
  "@/lib/mediashare/creator-auth": CREATOR_AUTH_URL,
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

const { GET, POST } = await import("../src/app/api/fan-points/route.ts");

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createGetRequest(query = "") {
  const url = `http://localhost/api/fan-points${query}`;
  return new TestNextRequest(url) as Parameters<typeof GET>[0];
}

function createPostRequest(body: Record<string, unknown>, query = "") {
  const url = `http://localhost/api/fan-points${query}`;
  return new TestNextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("fan points authorization", () => {
  beforeEach(resetState);

  it("rejects forged creator IDs without credentials before any query or award RPC", async () => {
    const response = await GET(
      createGetRequest(
        `?creator_id=${CREATOR_B}&creatorId=${CREATOR_B}&subscriber_id=${SUBSCRIBER_A}`
      )
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
    assert.deepEqual(state.rpcCalls, []);
    assert.deepEqual(state.overlayRpcCalls, []);
  });

  it("rejects overlay tokens even when they resolve to a creator", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await GET(
      createGetRequest(`?token=obs-token&subscriber_id=${SUBSCRIBER_A}`)
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
    assert.deepEqual(state.rpcCalls, []);
  });

  it("uses the authenticated session and validates subscriber ownership against that creator", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.fanPointRow = {
      creator_id: CREATOR_A,
      subscriber_id: SUBSCRIBER_A,
      balance: 7,
      total_earned: 7,
      total_spent: 0,
      created_at: "2026-02-01T00:00:00.000Z",
      updated_at: "2026-02-02T00:00:00.000Z",
    };

    const response = await GET(
      createGetRequest(`?creator_id=${CREATOR_B}&subscriber_id=${SUBSCRIBER_A}`)
    );

    assert.equal(response.status, 200);
    assert.equal((await responseBody(response)).balance, 7);
    assert.deepEqual(state.queries[0]?.filters, [
      ["subscriber_id", SUBSCRIBER_A],
      ["creator_id", CREATOR_A],
    ]);
  });

  it("lets an authenticated subscriber read only their own balance", async () => {
    state.sessionUser = { id: SUBSCRIBER_A };
    state.fanPointRow = {
      creator_id: CREATOR_A,
      subscriber_id: SUBSCRIBER_A,
      balance: 7,
      total_earned: 7,
      total_spent: 0,
      created_at: "2026-02-01T00:00:00.000Z",
      updated_at: "2026-02-02T00:00:00.000Z",
    };

    const response = await GET(
      createGetRequest(`?subscriber_id=${SUBSCRIBER_A}`)
    );

    assert.equal(response.status, 200);
    assert.equal((await responseBody(response)).balance, 7);
    assert.deepEqual(state.queries[0]?.filters, [
      ["subscriber_id", SUBSCRIBER_A],
    ]);
  });

  it("does not let a subscriber read another subscriber's balance", async () => {
    state.sessionUser = { id: SUBSCRIBER_A };
    state.fanPointRow = {
      creator_id: CREATOR_A,
      subscriber_id: SUBSCRIBER_B,
      balance: 999,
      total_earned: 999,
      total_spent: 0,
      created_at: "2026-02-01T00:00:00.000Z",
      updated_at: "2026-02-02T00:00:00.000Z",
    };

    const response = await GET(
      createGetRequest(`?subscriber_id=${SUBSCRIBER_B}`)
    );

    assert.equal(response.status, 200);
    assert.equal((await responseBody(response)).balance, 0);
    assert.deepEqual(state.queries[0]?.filters, [
      ["subscriber_id", SUBSCRIBER_B],
      ["creator_id", SUBSCRIBER_A],
    ]);
  });

  it("rejects arbitrary point minting without resolving identity", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await POST(
      createPostRequest(
        {
          creator_id: CREATOR_B,
          subscriber_id: SUBSCRIBER_B,
          amount_khr: 999999,
          payment_id: "forged-payment",
        },
        `?token=obs-token&creator_id=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "Public fan point awards are disabled.",
    });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.rpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("rejects anonymous point minting without resolving identity or calling an award RPC", async () => {
    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_B,
        subscriber_id: SUBSCRIBER_B,
        amount_usd: 1000,
        payment_id: "anonymous-payment",
      })
    );

    assert.equal(response.status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "Public fan point awards are disabled.",
    });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.rpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("leaves internal payment award call paths intact and removes the public award RPC", () => {
    const statusSource = readFileSync(
      "src/app/api/payments/[paymentId]/status/route.ts",
      "utf8"
    );
    const webhookSource = readFileSync(
      "src/app/api/payments/webhook/route.ts",
      "utf8"
    );
    const routeSource = readFileSync("src/app/api/fan-points/route.ts", "utf8");

    assert.match(statusSource, /award_fan_points_on_donation/);
    assert.match(webhookSource, /award_fan_points_on_donation/);
    assert.doesNotMatch(routeSource, /award_fan_points_on_donation/);
    assert.match(routeSource, /const supabase = await createClient\(\)/);
    assert.doesNotMatch(routeSource, /resolveTrustedCreatorId/);
  });
});
