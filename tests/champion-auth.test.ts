import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const STATE_KEY = "__streamkitChampionAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type Filter = [string, unknown];

type QueryRecord = {
  table: string;
  filters: Filter[];
  kind: string;
};

type UpsertRecord = {
  table: string;
  payload: Record<string, unknown>;
  options?: unknown;
};

type BroadcastRecord = {
  creatorId: string;
  payload: Record<string, unknown>;
};

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  sessionError: { message: string } | null;
  rpcCalls: { name: string; args: Record<string, unknown> }[];
  rpcError: { message: string } | null;
  rpcErrorData: unknown;
  reads: QueryRecord[];
  upserts: UpsertRecord[];
  broadcasts: BroadcastRecord[];
  championRow: Record<string, unknown> | null;
  readError: { message: string } | null;
  createBuilder: (table: string) => unknown;
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    sessionError: null,
    rpcCalls: [],
    rpcError: null,
    rpcErrorData: [],
    reads: [],
    upserts: [],
    broadcasts: [],
    championRow: null,
    readError: null,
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
  let kind = "select";
  let payload: Record<string, unknown> | undefined;

  const builder = {
    select() {
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return builder;
    },
    upsert(value: Record<string, unknown>, options?: unknown) {
      kind = "upsert";
      payload = value;
      state.upserts.push({ table, payload: value, options });
      return builder;
    },
    async maybeSingle() {
      state.reads.push({ table, filters: [...filters], kind });
      if (state.readError) {
        return { data: null, error: state.readError };
      }
      return {
        data: state.championRow ? { ...state.championRow } : null,
        error: null,
      };
    },
    async single() {
      state.reads.push({ table, filters: [...filters], kind });
      if (kind === "upsert" && payload) {
        return { data: { id: "champion-1", ...payload }, error: null };
      }
      return {
        data: state.championRow ? { ...state.championRow } : null,
        error: null,
      };
    },
  };

  return builder;
}

const moduleSources: Record<string, string> = {
  "mock:next-server": `
    export class NextRequest extends Request {
      constructor(url, init) {
        super(url, init);
        this.nextUrl = new URL(url);
      }
    }
  `,
  "mock:server-only": "export {};",
  "mock:admin": `
    export function createAdminClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      return {
        rpc: async (name, args) => {
          state.rpcCalls.push({ name, args });
          const token = args && args.p_token;
          const creatorId = token ? state.overlayTokens[token] : null;
          if (state.rpcError) {
            return { data: state.rpcErrorData, error: state.rpcError };
          }
          return { data: creatorId ? [{ creator_id: creatorId }] : [], error: null };
        },
        from: (table) => state.createBuilder(table),
      };
    }
  `,
  "mock:server": `
    export async function createClient() {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      return {
        auth: {
          getUser: async () => ({
            data: { user: state.sessionError ? null : state.sessionUser },
            error: state.sessionError,
          }),
        },
      };
    }
  `,
  "mock:sse": `
    export const ChampionData = {};

    export function broadcastChampionUpdate(creatorId, payload) {
      globalThis[${JSON.stringify(STATE_KEY)}].broadcasts.push({ creatorId, payload });
    }
  `,
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
  "@/lib/supabase/admin": "mock:admin",
  "@/lib/supabase/server": "mock:server",
  "@/lib/overlay/chat-champion-sse": "mock:sse",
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

const { GET, POST } = await import("../src/app/api/champion/route.ts");

type ChampionRequest = Parameters<typeof POST>[0];

function createGetRequest(query = ""): ChampionRequest {
  const url = `http://localhost/api/champion${query}`;
  const request = new Request(url) as Request & { nextUrl: URL };
  request.nextUrl = new URL(url);
  return request as ChampionRequest;
}

function createPostRequest(body: Record<string, unknown>, query = ""): ChampionRequest {
  const url = `http://localhost/api/champion${query}`;
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Request & { nextUrl: URL };
  request.nextUrl = new URL(url);
  return request as ChampionRequest;
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("champion route authorization", () => {
  beforeEach(resetState);

  it("rejects forged creator_id and creatorId query parameters without credentials", async () => {
    for (const key of ["creator_id", "creatorId"]) {
      resetState();
      const response = await GET(createGetRequest(`?${key}=${CREATOR_B}`));

      assert.equal(response.status, 401);
      assert.deepEqual(await responseBody(response), {
        error: "Creator ID is required.",
      });
      assert.equal(state.rpcCalls.length, 0);
      assert.equal(state.reads.length, 0);
    }
  });

  it("rejects forged body creator IDs without credentials and performs no victim read, upsert, or broadcast", async () => {
    for (const key of ["creator_id", "creatorId"]) {
      resetState();
      const response = await POST(
        createPostRequest(
          { [key]: CREATOR_B, donor_name: "Victim", total_amount: 100 },
          `?${key}=${CREATOR_B}`
        )
      );

      assert.equal(response.status, 401);
      assert.equal(state.rpcCalls.length, 0);
      assert.equal(state.reads.length, 0);
      assert.equal(state.upserts.length, 0);
      assert.equal(state.broadcasts.length, 0);
    }
  });

  it("rejects an OBS-token-only GET before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await GET(
      createGetRequest(`?token=obs-token&creator_id=${CREATOR_B}`)
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), {
      error: "Creator ID is required.",
    });
    assert.equal(state.rpcCalls.length, 0);
    assert.equal(state.reads.length, 0);
  });

  it("rejects an OBS-token-only POST before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await POST(
      createPostRequest(
        {
          token: "obs-token",
          creator_id: CREATOR_A,
          donor_name: "Mallory",
          total_amount: 100,
        },
        "?token=obs-token"
      )
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), {
      error: "Creator ID is required.",
    });
    assert.equal(state.rpcCalls.length, 0);
    assert.equal(state.reads.length, 0);
    assert.equal(state.upserts.length, 0);
    assert.equal(state.broadcasts.length, 0);
  });

  it("rejects an invalid session for GET and POST before any database operation", async () => {
    const attempts = [
      () => GET(createGetRequest()),
      () =>
        POST(
          createPostRequest({ donor_name: "Invalid", total_amount: 1 })
        ),
    ];

    for (const attempt of attempts) {
      resetState();
      state.sessionUser = { id: CREATOR_A };
      state.sessionError = { message: "invalid session" };

      const response = await attempt();

      assert.equal(response.status, 401);
      assert.equal(state.rpcCalls.length, 0);
      assert.equal(state.reads.length, 0);
      assert.equal(state.upserts.length, 0);
      assert.equal(state.broadcasts.length, 0);
    }
  });

  it("uses the authenticated session and ignores tokens and forged creator IDs on GET", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    state.sessionUser = { id: CREATOR_A };
    state.championRow = {
      creator_id: CREATOR_A,
      donor_name: "Current Donor",
      total_amount: 10,
      currency: "USD",
    };

    const response = await GET(
      createGetRequest(
        `?token=obs-token&creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 200);
    assert.equal(state.rpcCalls.length, 0);
    assert.deepEqual(state.reads[0]?.filters, [["creator_id", CREATOR_A]]);
    assert.deepEqual(await responseBody(response), {
      success: true,
      champion: state.championRow,
    });
  });

  it("uses the authenticated session and ignores tokens and forged creator IDs on POST", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest(
        {
          token: "obs-token",
          creator_id: CREATOR_B,
          creatorId: CREATOR_B,
          donor_name: "Session Donor",
          total_amount: 25,
        },
        `?token=obs-token&creator_id=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 200);
    assert.equal(state.rpcCalls.length, 0);
    assert.deepEqual(state.reads[0]?.filters, [["creator_id", CREATOR_A]]);
    assert.equal(state.upserts[0]?.payload.creator_id, CREATOR_A);
    assert.equal(state.upserts[0]?.payload.donor_name, "Session Donor");
    assert.equal(state.broadcasts[0]?.creatorId, CREATOR_A);
    assert.equal(state.broadcasts[0]?.payload.creator_id, CREATOR_A);
  });

  it("returns a server error when the existing champion read fails", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.readError = { message: "read failed" };

    const response = await POST(
      createPostRequest(
        { donor_name: "No Write", total_amount: 10 },
        `?creator_id=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 500);
    assert.deepEqual(await responseBody(response), {
      error: "Failed to load champion data.",
    });
    assert.equal(state.rpcCalls.length, 0);
    assert.equal(state.upserts.length, 0);
    assert.equal(state.broadcasts.length, 0);
  });

  it("does not contain body-supplied creator authorization or an obsolete overlay_token lookup", () => {
    const source = readFileSync("src/app/api/champion/route.ts", "utf8");
    const sseSource = readFileSync(
      "src/lib/overlay/chat-champion-sse.ts",
      "utf8"
    );

    assert.doesNotMatch(source, /body\.creator_id|body\.creatorId/);
    assert.doesNotMatch(
      source,
      /searchParams\.get\("creator_id"\)|searchParams\.get\("creatorId"\)/
    );
    assert.doesNotMatch(source, /overlay_token/);
    assert.doesNotMatch(source, /streamkit_overlay_credentials/);
    assert.doesNotMatch(source, /createClient/);
    assert.doesNotMatch(source, /resolveTrustedCreatorId/);
    assert.doesNotMatch(source, /body\.token/);
    assert.equal(
      source.match(/resolveAuthenticatedCreator\(request\)/g)?.length,
      2
    );
    assert.match(source, /existingError/);
    assert.match(sseSource, /event: champion_update/);
  });

  it("preserves authenticated response shapes and field aliases", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.championRow = {
      donor_name: "Previous Donor",
      total_amount: 10,
    };

    const response = await POST(
      createPostRequest(
        {
          creator_id: CREATOR_B,
          donorName: "Alias Donor",
          totalAmount: 123.45,
          avatarUrl: "https://example.test/avatar.png",
          currency: "GBP",
          message: "Alias message",
          title: "Alias title",
        },
        `?creatorId=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 200);
    assert.equal(state.rpcCalls.length, 0);
    const body = await responseBody(response);
    const champion = body.champion as Record<string, unknown>;

    assert.equal(body.success, true);
    assert.equal(champion.creator_id, CREATOR_A);
    assert.equal(champion.donor_name, "Alias Donor");
    assert.equal(champion.total_amount, 123.45);
    assert.equal(champion.avatar_url, "https://example.test/avatar.png");
    assert.equal(champion.currency, "GBP");
    assert.equal(champion.message, "Alias message");
    assert.equal(champion.title, "Alias title");
    assert.equal(champion.previous_donor_name, "Previous Donor");
    assert.deepEqual(Object.keys(body).sort(), ["champion", "success"]);
    assert.deepEqual(Object.keys(champion).sort(), [
      "avatar_url",
      "creator_id",
      "currency",
      "donor_name",
      "id",
      "message",
      "previous_donor_name",
      "title",
      "total_amount",
      "updated_at",
    ]);

    assert.equal(state.upserts[0]?.payload.donor_name, "Alias Donor");
    assert.equal(state.upserts[0]?.payload.total_amount, 123.45);
    assert.equal(
      state.upserts[0]?.payload.avatar_url,
      "https://example.test/avatar.png"
    );
    assert.equal(state.broadcasts[0]?.creatorId, CREATOR_A);
    assert.equal(state.broadcasts[0]?.payload.donor_name, "Alias Donor");
    assert.equal(
      state.broadcasts[0]?.payload.previous_donor_name,
      "Previous Donor"
    );
  });
});
