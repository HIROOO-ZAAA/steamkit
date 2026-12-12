import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const TIP_ID = "33333333-3333-3333-3333-333333333333";
const YOUTUBE_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const STATE_KEY = "__streamkitMediaShareQueueTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type Filter = [string, unknown];

type QueryRecord = {
  table: string;
  filters: Filter[];
  patch?: Record<string, unknown>;
  kind?: string;
};

type TipRow = { id: string; creator_id: string };

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  tips: Record<string, TipRow>;
  tipError: { message: string } | null;
  mediaItems: Record<string, unknown>[];
  youtubeValid: boolean;
  youtubeError: string | undefined;
  rpcCalls: { name: string; args: Record<string, unknown> }[];
  queries: QueryRecord[];
  inserts: { table: string; payload: Record<string, unknown> }[];
  broadcasts: { creatorId: string; payload: Record<string, unknown> }[];
  youtubeCalls: string[];
  createBuilder: (table: string) => unknown;
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    tips: {},
    tipError: null,
    mediaItems: [{ id: "item-1", creator_id: CREATOR_A, status: "playing" }],
    youtubeValid: true,
    youtubeError: undefined,
    rpcCalls: [],
    queries: [],
    inserts: [],
    broadcasts: [],
    youtubeCalls: [],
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
  let patch: Record<string, unknown> | undefined;
  let insertPayload: Record<string, unknown> | undefined;
  let kind = "select";

  const builder = {
    select() {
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
    update(value: Record<string, unknown>) {
      patch = value;
      kind = "update";
      return builder;
    },
    delete() {
      kind = "delete";
      return builder;
    },
    insert(payload: Record<string, unknown>) {
      kind = "insert";
      insertPayload = payload;
      state.inserts.push({ table, payload });
      return builder;
    },
    async maybeSingle() {
      state.queries.push({ table, filters, patch, kind });

      if (table === "media_share" && kind === "insert") {
        return { data: { id: "media-1", ...insertPayload }, error: null };
      }

      if (table === "tips") {
        if (state.tipError) {
          return { data: null, error: state.tipError };
        }
        const id = filters.find(([column]) => column === "id")?.[1];
        const creatorId = filters.find(
          ([column]) => column === "creator_id"
        )?.[1];
        const tip = typeof id === "string" ? state.tips[id] : undefined;
        return { data: tip && tip.creator_id === creatorId ? tip : null, error: null };
      }

      if (table === "media_share" && kind === "update") {
        const id = filters.find(([column]) => column === "id")?.[1];
        const item = state.mediaItems.find((row) => row.id === id);
        return { data: item ? { ...item, ...patch } : null, error: null };
      }

      return { data: null, error: null };
    },
    async single() {
      return builder.maybeSingle();
    },
    then(
      resolve: (value: unknown) => unknown,
      reject: (reason: unknown) => unknown
    ) {
      state.queries.push({ table, filters, patch, kind });
      const response =
        table === "media_share" && kind === "select"
          ? { data: state.mediaItems, error: null }
          : { data: null, error: null };
      return Promise.resolve(response).then(resolve, reject);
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
          getUser: async () => ({ data: { user: state.sessionUser }, error: null }),
        },
      };
    }
  `,
  "mock:youtube": `
    export async function validateYouTubeVideo(url) {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      state.youtubeCalls.push(url);
      return {
        valid: state.youtubeValid,
        videoId: state.youtubeValid ? "dQw4w9WgXcQ" : null,
        title: "Regression Video",
        thumbnailUrl: null,
        durationSeconds: 120,
        error: state.youtubeError,
      };
    }
  `,
  "mock:sse": `
    export function broadcastMediaShare(creatorId, payload) {
      globalThis[${JSON.stringify(STATE_KEY)}].broadcasts.push({ creatorId, payload });
    }
  `,
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
  "@/lib/supabase/admin": "mock:admin",
  "@/lib/supabase/server": "mock:server",
  "@/lib/mediashare/youtube": "mock:youtube",
  "@/lib/mediashare/sse": "mock:sse",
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

const { GET, POST } = await import("../src/app/api/mediashare/queue/route.ts");

type QueueRequest = Parameters<typeof POST>[0];

function createPostRequest(body: Record<string, unknown>, query = ""): QueueRequest {
  const url = `http://localhost/api/mediashare/queue${query}`;
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Request & { nextUrl: URL };
  request.nextUrl = new URL(url);
  return request as QueueRequest;
}

function createGetRequest(token?: string): Parameters<typeof GET>[0] {
  const url = `http://localhost/api/mediashare/queue${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  const request = new Request(url) as Request & { nextUrl: URL };
  request.nextUrl = new URL(url);
  return request as Parameters<typeof GET>[0];
}

async function responseBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

describe("media share queue authorization", () => {
  beforeEach(resetState);

  it("rejects an unauthenticated enqueue with a forged creator ID", async () => {
    const response = await POST(
      createPostRequest({ youtube_url: YOUTUBE_URL, creator_id: CREATOR_B })
    );

    assert.equal(response.status, 401);
    assert.equal(state.inserts.length, 0);
  });

  it("rejects a session-only enqueue despite a forged body creator", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        youtube_url: YOUTUBE_URL,
        creator_id: CREATOR_B,
        creatorId: CREATOR_B,
      })
    );

    assert.equal(response.status, 401);
    assert.equal(state.inserts.length, 0);
    assert.equal(state.broadcasts.length, 0);
  });

  it("uses a valid OBS body token as the creator, overriding forged IDs", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.sessionUser = { id: CREATOR_B };

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        creator_id: CREATOR_B,
        creatorId: CREATOR_B,
      })
    );

    assert.equal(response.status, 201);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
    assert.equal(state.inserts[0]?.payload.creator_id, CREATOR_A);
    assert.equal(state.broadcasts[0]?.creatorId, CREATOR_A);
  });

  it("attempts a different body token before the query token", async () => {
    state.overlayTokens = {
      "body-token": CREATOR_A,
      "query-token": CREATOR_B,
    };

    const response = await POST(
      createPostRequest(
        {
          token: "body-token",
          youtube_url: YOUTUBE_URL,
          creator_id: CREATOR_B,
          creatorId: CREATOR_B,
        },
        "?token=query-token"
      )
    );

    assert.equal(response.status, 201);
    assert.equal(state.rpcCalls.length, 1);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "body-token");
    assert.equal(state.inserts[0]?.payload.creator_id, CREATOR_A);
  });

  it("resolves an identical body and query token exactly once", async () => {
    state.overlayTokens = { "shared-token": CREATOR_A };

    const response = await POST(
      createPostRequest(
        { token: "shared-token", youtube_url: YOUTUBE_URL },
        "?token=shared-token"
      )
    );

    assert.equal(response.status, 201);
    assert.equal(state.rpcCalls.length, 1);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "shared-token");
    assert.equal(state.inserts[0]?.payload.creator_id, CREATOR_A);
  });

  it("rejects a tip owned by another creator", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.tips[TIP_ID] = { id: TIP_ID, creator_id: CREATOR_B };

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tip_id: TIP_ID,
      })
    );

    assert.equal(response.status, 403);
    assert.equal(state.inserts.length, 0);
    assert.deepEqual(
      state.queries.find((query) => query.table === "tips")?.filters,
      [
        ["id", TIP_ID],
        ["creator_id", CREATOR_A],
      ]
    );
  });

  it("accepts a tip owned by the resolved creator", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.tips[TIP_ID] = { id: TIP_ID, creator_id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tipId: TIP_ID,
      })
    );

    assert.equal(response.status, 201);
    assert.equal(state.inserts.length, 1);
    assert.equal(state.inserts[0]?.payload.tip_id, TIP_ID);
  });

  it("rejects nonexistent, malformed, and mismatched tip IDs", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };

    const missing = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tip_id: TIP_ID,
      })
    );
    assert.equal(missing.status, 403);

    const malformed = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tip_id: 42,
      })
    );
    assert.equal(malformed.status, 400);

    resetState();
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.tips[TIP_ID] = { id: "different-id", creator_id: CREATOR_A };
    const mismatched = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tip_id: TIP_ID,
      })
    );
    assert.equal(mismatched.status, 403);

    assert.equal(state.inserts.length, 0);
  });

  it("fails closed when tip ownership lookup errors", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.tipError = { message: "database unavailable" };

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        youtube_url: YOUTUBE_URL,
        tip_id: TIP_ID,
      })
    );

    assert.equal(response.status, 403);
    assert.equal(state.inserts.length, 0);
  });

  it("keeps OBS play, played, skip, and delete actions scoped to the token creator", async () => {
    const expectedTypes: Record<string, string> = {
      play: "play",
      played: "played",
      skip: "skip",
      delete: "queue_updated",
    };

    for (const action of Object.keys(expectedTypes)) {
      resetState();
      state.overlayTokens = { "obs-token": CREATOR_A };

      const response = await POST(
        createPostRequest({
          action,
          id: "item-1",
          token: "obs-token",
          creator_id: CREATOR_B,
          creatorId: CREATOR_B,
        })
      );

      assert.equal(response.status, 200, action);
      const query = state.queries.find((entry) => entry.table === "media_share");
      assert.ok(
        query?.filters.some(
          ([column, value]) => column === "creator_id" && value === CREATOR_A
        ),
        `${action} must be scoped to the resolved creator`
      );
      assert.equal(state.broadcasts[0]?.creatorId, CREATOR_A);
      assert.equal(state.broadcasts[0]?.payload.type, expectedTypes[action]);
    }
  });

  it("still rejects an invalid YouTube video without inserting", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };
    state.youtubeValid = false;
    state.youtubeError = "Invalid YouTube video.";

    const response = await POST(
      createPostRequest({ token: "obs-token", youtube_url: YOUTUBE_URL })
    );

    assert.equal(response.status, 400);
    assert.equal((await responseBody(response)).error, "Invalid YouTube video.");
    assert.equal(state.inserts.length, 0);
  });

  it("keeps GET queue reads token-scoped and rejects unauthenticated reads", async () => {
    state.overlayTokens = { "obs-token": CREATOR_A };

    const authorized = await GET(createGetRequest("obs-token"));
    assert.equal(authorized.status, 200);
    assert.deepEqual(
      state.queries.find((query) => query.table === "media_share")?.filters,
      [["creator_id", CREATOR_A]]
    );

    resetState();
    const unauthorized = await GET(createGetRequest());
    assert.equal(unauthorized.status, 401);
  });

  it("does not contain body-supplied creator authorization or a direct token lookup", () => {
    const source = readFileSync(
      "src/app/api/mediashare/queue/route.ts",
      "utf8"
    );
    const resolverSource = readFileSync(
      "src/lib/mediashare/creator-auth.ts",
      "utf8"
    );
    const eventsSource = readFileSync(
      "src/app/api/mediashare/events/route.ts",
      "utf8"
    );

    assert.doesNotMatch(source, /body\.creator_id|body\.creatorId/);
    assert.doesNotMatch(source + resolverSource, /overlay_token/);
    assert.match(resolverSource, /streamkit_resolve_overlay/);
    assert.match(resolverSource, /auth\.getUser\(\)/);
    assert.match(source, /resolveObsWidgetCreator\(request/);
    assert.match(source, /\.from\("tips"\)/);
    assert.doesNotMatch(
      eventsSource,
      /searchParams\.get\("creator_id"\)|searchParams\.get\("creatorId"\)/
    );
    assert.doesNotMatch(eventsSource, /overlay_token/);
    assert.match(eventsSource, /resolveObsWidgetCreator\(request\)/);
  });
});
