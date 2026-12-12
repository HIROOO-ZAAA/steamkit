import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const REDEEM_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const REDEEM_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const STATE_KEY = "__streamkitRedeemsAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type Filter = [string, unknown];

type QueryKind = "select" | "select-single" | "insert" | "update";

type QueryRecord = {
  table: string;
  kind: QueryKind;
  filters: Filter[];
  columns?: unknown;
  payload?: Record<string, unknown>;
  patch?: Record<string, unknown>;
};

type RpcCall = { name: string; args: Record<string, unknown> };

type RedeemRow = Record<string, unknown> & {
  id: string;
  creator_id: string;
  title: string;
  status: string;
};

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  sessionError: { message: string } | null;
  overlayRpcCalls: RpcCall[];
  overlayRpcError: { message: string } | null;
  overlayRpcData: unknown;
  redeems: RedeemRow[];
  readError: { message: string } | null;
  insertError: { message: string } | null;
  updateError: { message: string } | null;
  queries: QueryRecord[];
  createBuilder: (table: string) => unknown;
};

function initialRedeems(): RedeemRow[] {
  return [
    {
      id: REDEEM_A,
      creator_id: CREATOR_A,
      title: "Creator A Redeem",
      status: "active",
      cost: 10,
      type: "text",
      created_at: "2026-01-01T00:00:00.000Z",
    },
    {
      id: REDEEM_B,
      creator_id: CREATOR_B,
      title: "Creator B Redeem",
      status: "active",
      cost: 20,
      type: "text",
      created_at: "2026-01-02T00:00:00.000Z",
    },
  ];
}

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    sessionError: null,
    overlayRpcCalls: [],
    overlayRpcError: null,
    overlayRpcData: [],
    redeems: initialRedeems(),
    readError: null,
    insertError: null,
    updateError: null,
    queries: [],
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

function matchingRows(filters: Filter[]) {
  return state.redeems.filter((row) =>
    filters.every(([column, value]) => row[column] === value)
  );
}

function createBuilder(table: string) {
  const filters: Filter[] = [];
  let kind: QueryKind = "select";
  let columns: unknown;
  let payload: Record<string, unknown> | undefined;
  let patch: Record<string, unknown> | undefined;

  const recordQuery = (queryKind: QueryKind) => {
    state.queries.push({
      table,
      kind: queryKind,
      filters: [...filters],
      columns,
      payload,
      patch,
    });
  };

  const builder = {
    select(value?: unknown) {
      columns = value;
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    insert(value: Record<string, unknown>) {
      kind = "insert";
      payload = value;
      return builder;
    },
    update(value: Record<string, unknown>) {
      kind = "update";
      patch = value;
      return builder;
    },
    async executeSelect() {
      recordQuery("select");
      if (state.readError) {
        return { data: null, error: state.readError };
      }
      return { data: matchingRows(filters), error: null };
    },
    async maybeSingle() {
      recordQuery("select-single");
      if (state.readError) {
        return { data: null, error: state.readError };
      }
      const row = matchingRows(filters)[0];
      return { data: row ? { ...row } : null, error: null };
    },
    async single() {
      if (kind === "insert") {
        recordQuery("insert");
        if (state.insertError) {
          return { data: null, error: state.insertError };
        }
        return { data: { id: "created-redeem", ...payload }, error: null };
      }

      if (kind === "update") {
        recordQuery("update");
        if (state.updateError) {
          return { data: null, error: state.updateError };
        }
        const row = matchingRows(filters)[0];
        if (!row) {
          return {
            data: null,
            error: { message: "Redeem not found", code: "PGRST116" },
          };
        }
        return { data: { ...row, ...patch }, error: null };
      }

      return builder.maybeSingle();
    },
    then(
      resolve: (value: unknown) => unknown,
      reject: (reason: unknown) => unknown
    ) {
      const promise = kind === "select" ? builder.executeSelect() : builder.single();
      return promise.then(resolve, reject);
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
          throw new Error("redeem routes must not call arbitrary RPCs: " + name);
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
          getUser: async () => ({
            data: { user: state.sessionError ? null : state.sessionUser },
            error: state.sessionError,
          }),
        },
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

const { GET, POST } = await import("../src/app/api/redeems/route.ts");
const {
  GET: GET_ID,
  PUT: PUT_ID,
  DELETE: DELETE_ID,
} = await import("../src/app/api/redeems/[id]/route.ts");

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createGetRequest(query = "") {
  const url = `http://localhost/api/redeems${query}`;
  return new TestNextRequest(url) as Parameters<typeof GET>[0];
}

function createPostRequest(body: Record<string, unknown>, query = "") {
  const url = `http://localhost/api/redeems${query}`;
  return new TestNextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

function createIdGetRequest(query = "") {
  const url = `http://localhost/api/redeems/id${query}`;
  return new TestNextRequest(url) as Parameters<typeof GET_ID>[0];
}

function createIdPutRequest(body: Record<string, unknown>, query = "") {
  const url = `http://localhost/api/redeems/id${query}`;
  return new TestNextRequest(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof PUT_ID>[0];
}

function createIdDeleteRequest(query = "") {
  const url = `http://localhost/api/redeems/id${query}`;
  return new TestNextRequest(url, {
    method: "DELETE",
  }) as Parameters<typeof DELETE_ID>[0];
}

function createIdContext(id: string) {
  return { params: Promise.resolve({ id }) } as Parameters<typeof GET_ID>[1];
}

function requireResponse(response: Response | undefined): Response {
  assert.ok(response, "Expected a response but got undefined.");
  return response;
}

async function responseBody(
  response: Response | undefined,
): Promise<Record<string, unknown>> {
  return (await requireResponse(response).json()) as Record<string, unknown>;
}

describe("redeems collection authorization", () => {
  beforeEach(resetState);

  it("rejects forged creator query IDs without credentials before any database operation", async () => {
    const response = await GET(
      createGetRequest(`?creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("rejects a valid OBS token without a session for GET before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await GET(
      createGetRequest(`?token=obs-token&creator_id=${CREATOR_B}`)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("rejects an invalid session for GET before any database operation", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.sessionError = { message: "invalid session" };

    const response = await GET(createGetRequest());

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("scopes GET to the authenticated creator and ignores forged creator query IDs", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET(
      createGetRequest(`?token=obs-token&creator_id=${CREATOR_B}`)
    );

    assert.equal(requireResponse(response).status, 200);
    const body = await responseBody(response);
    assert.deepEqual(body, {
      redeems: [
        {
          id: REDEEM_A,
          creator_id: CREATOR_A,
          title: "Creator A Redeem",
          status: "active",
          cost: 10,
          type: "text",
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries[0]?.filters, [
      ["creator_id", CREATOR_A],
      ["status", "active"],
    ]);
  });

  it("allows authenticated GET without a token", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET(
      createGetRequest(`?creator_id=${CREATOR_B}&status=active`)
    );

    assert.equal(requireResponse(response).status, 200);
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries[0]?.filters, [
      ["creator_id", CREATOR_A],
      ["status", "active"],
    ]);
  });

  it("rejects forged body creator IDs without credentials before any insert", async () => {
    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_B,
        title: "Forged",
        cost: 5,
      })
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("rejects an OBS-token-only POST before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        creator_id: CREATOR_A,
        title: "Token Forged",
        cost: 5,
      })
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("rejects an invalid session for POST before any database operation", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.sessionError = { message: "invalid session" };

    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_A,
        title: "Invalid",
        cost: 5,
      })
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("rejects a body creator ID that does not match the authenticated creator", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_B,
        title: "Forged",
        cost: 5,
      })
    );

    assert.equal(requireResponse(response).status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "creator_id does not match authenticated identity.",
    });
    assert.deepEqual(state.queries, []);
  });

  it("creates a redeem for the authenticated creator with the existing response shape", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_A,
        title: "Legitimate",
        description: "Desc",
        type: "text",
        cost: 25,
        cooldown_seconds: 10,
        max_per_stream: 2,
        max_per_user_per_stream: 1,
        config: { prompt: "hello" },
      })
    );

    assert.equal(requireResponse(response).status, 201);
    const body = await responseBody(response);
    assert.deepEqual(Object.keys(body), ["redeem"]);
    assert.equal((body.redeem as Record<string, unknown>).creator_id, CREATOR_A);
    assert.equal((body.redeem as Record<string, unknown>).title, "Legitimate");
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.equal(state.queries[0]?.kind, "insert");
    assert.equal(state.queries[0]?.payload?.creator_id, CREATOR_A);
    assert.equal(state.queries[0]?.payload?.status, "active");
  });

  it("allows authenticated POST without a token", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        creator_id: CREATOR_A,
        title: "Session Redeem",
        cost: 15,
      })
    );

    assert.equal(requireResponse(response).status, 201);
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.equal(state.queries[0]?.payload?.creator_id, CREATOR_A);
  });
});

describe("redeem detail authorization", () => {
  beforeEach(resetState);

  it("rejects detail GET without credentials before any database operation", async () => {
    const response = await GET_ID(createIdGetRequest(), createIdContext(REDEEM_A));

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("rejects an OBS-token-only detail GET before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await GET_ID(
      createIdGetRequest("?token=obs-token"),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("returns a row only when its creator matches the authenticated creator", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET_ID(
      createIdGetRequest(`?token=obs-token&creator_id=${CREATOR_B}`),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 200);
    const body = await responseBody(response);
    assert.deepEqual(Object.keys(body), ["redeem"]);
    assert.equal((body.redeem as Record<string, unknown>).creator_id, CREATOR_A);
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries[0]?.filters, [
      ["id", REDEEM_A],
      ["creator_id", CREATOR_A],
    ]);
  });

  it("returns 404 for another creator's row without disclosing it", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET_ID(
      createIdGetRequest(),
      createIdContext(REDEEM_B)
    );

    assert.equal(requireResponse(response).status, 404);
    assert.deepEqual(await responseBody(response), {
      error: "Redeem not found.",
    });
  });

  it("rejects an OBS-token-only PUT before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await PUT_ID(
      createIdPutRequest({
        token: "obs-token",
        title: "Token Renamed",
        cost: 30,
      }),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("rejects an invalid session for PUT before any database operation", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.sessionError = { message: "invalid session" };

    const response = await PUT_ID(
      createIdPutRequest({ title: "Invalid", cost: 30 }),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("updates only a row owned by the authenticated creator", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await PUT_ID(
      createIdPutRequest({
        title: "Renamed",
        cost: 30,
      }),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 200);
    const body = await responseBody(response);
    assert.equal((body.redeem as Record<string, unknown>).title, "Renamed");
    assert.deepEqual(state.overlayRpcCalls, []);
    const update = state.queries.find((query) => query.kind === "update");
    assert.equal(update?.patch?.title, "Renamed");
    assert.deepEqual(update?.filters, [
      ["id", REDEEM_A],
      ["creator_id", CREATOR_A],
    ]);
  });

  it("does not update another creator's row", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await PUT_ID(
      createIdPutRequest({
        title: "Stolen",
        cost: 1,
      }),
      createIdContext(REDEEM_B)
    );

    assert.equal(requireResponse(response).status, 404);
    assert.deepEqual(await responseBody(response), {
      error: "Redeem not found.",
    });
    assert.equal(
      state.queries.some((query) => query.kind === "update"),
      false
    );
  });

  it("rejects an OBS-token-only DELETE before any database operation", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await DELETE_ID(
      createIdDeleteRequest("?token=obs-token"),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.queries, []);
  });

  it("rejects an invalid session for DELETE before any database operation", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.sessionError = { message: "invalid session" };

    const response = await DELETE_ID(
      createIdDeleteRequest(),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.queries, []);
  });

  it("soft-deletes only a row owned by the authenticated creator", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await DELETE_ID(
      createIdDeleteRequest(`?creator_id=${CREATOR_B}`),
      createIdContext(REDEEM_A)
    );

    assert.equal(requireResponse(response).status, 200);
    const body = await responseBody(response);
    assert.equal((body.redeem as Record<string, unknown>).status, "deleted");
    assert.deepEqual(state.overlayRpcCalls, []);
    const update = state.queries.find((query) => query.kind === "update");
    assert.equal(update?.patch?.status, "deleted");
    assert.deepEqual(update?.filters, [
      ["id", REDEEM_A],
      ["creator_id", CREATOR_A],
    ]);
  });

  it("does not soft-delete another creator's row", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await DELETE_ID(
      createIdDeleteRequest(),
      createIdContext(REDEEM_B)
    );

    assert.equal(requireResponse(response).status, 404);
    assert.deepEqual(await responseBody(response), {
      error: "Redeem not found.",
    });
    assert.equal(
      state.queries.some((query) => query.kind === "update"),
      false
    );
  });

  it("uses session-only authorization and scopes every update by creator", () => {
    const collectionSource = readFileSync("src/app/api/redeems/route.ts", "utf8");
    const detailSource = readFileSync(
      "src/app/api/redeems/[id]/route.ts",
      "utf8"
    );

    assert.doesNotMatch(collectionSource, /resolveTrustedCreatorId/);
    assert.doesNotMatch(detailSource, /resolveTrustedCreatorId/);
    assert.doesNotMatch(collectionSource, /body\.token/);
    assert.doesNotMatch(detailSource, /body\.token/);
    assert.equal(
      collectionSource.match(/resolveAuthenticatedCreator\(request\)/g)?.length,
      2
    );
    assert.equal(
      detailSource.match(/resolveAuthenticatedCreator\(request\)/g)?.length,
      3
    );
    assert.match(detailSource, /\.eq\(['"]creator_id['"], creatorId\)/);
  });
});
