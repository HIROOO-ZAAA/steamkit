import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { after, beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const STATE_KEY = "__streamkitChatEventsAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type RpcCall = { name: string; args: Record<string, unknown> };
type SubscriptionKind = "chat" | "champion";
type Subscription = {
  kind: SubscriptionKind;
  creatorId: string;
  listener: (chunk: string) => void;
  active: boolean;
  cleanupCalls: number;
};
type CleanupCall = { kind: SubscriptionKind; creatorId: string };
type IntervalHandle = { id: number; delay: number | undefined };

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  rpcCalls: RpcCall[];
  rpcError: { message: string } | null;
  rpcErrorData: unknown;
  subscriptions: Subscription[];
  cleanupCalls: CleanupCall[];
  fromCalls: string[];
  intervals: IntervalHandle[];
  clearedIntervals: unknown[];
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    rpcCalls: [],
    rpcError: null,
    rpcErrorData: [],
    subscriptions: [],
    cleanupCalls: [],
    fromCalls: [],
    intervals: [],
    clearedIntervals: [],
  };
}

const state = initialState();
(globalThis as Record<string, unknown>)[STATE_KEY] = state;

function resetState() {
  Object.assign(state, initialState());
}

const nativeSetInterval = globalThis.setInterval;
const nativeClearInterval = globalThis.clearInterval;

globalThis.setInterval = ((_callback: () => void, delay?: number) => {
  const handle: IntervalHandle = { id: state.intervals.length, delay };
  state.intervals.push(handle);
  return handle as unknown as ReturnType<typeof setInterval>;
}) as typeof setInterval;

globalThis.clearInterval = ((handle: unknown) => {
  state.clearedIntervals.push(handle);
}) as typeof clearInterval;

after(() => {
  globalThis.setInterval = nativeSetInterval;
  globalThis.clearInterval = nativeClearInterval;
});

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
        from: (table) => {
          state.fromCalls.push(table);
          throw new Error("chat events route must not query Supabase tables");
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
      };
    }
  `,
  "mock:sse": `
    export function subscribeChat(creatorId, listener) {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      const subscription = { kind: "chat", creatorId, listener, active: true, cleanupCalls: 0 };
      state.subscriptions.push(subscription);
      return () => {
        subscription.active = false;
        subscription.cleanupCalls += 1;
        state.cleanupCalls.push({ kind: "chat", creatorId });
      };
    }

    export function subscribeChampion(creatorId, listener) {
      const state = globalThis[${JSON.stringify(STATE_KEY)}];
      const subscription = { kind: "champion", creatorId, listener, active: true, cleanupCalls: 0 };
      state.subscriptions.push(subscription);
      return () => {
        subscription.active = false;
        subscription.cleanupCalls += 1;
        state.cleanupCalls.push({ kind: "champion", creatorId });
      };
    }

    export function formatChatMessageSSEEvent(payload) {
      return "event: chat_message\\ndata: " + JSON.stringify(payload) + "\\n\\n";
    }

    export function formatChampionUpdateSSEEvent(payload) {
      return "event: champion_update\\ndata: " + JSON.stringify(payload) + "\\n\\n";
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

const { GET } = await import("../src/app/api/overlay/chat-events/route.ts");

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createRequest(query = "", signal?: AbortSignal) {
  const url = `http://localhost/api/overlay/chat-events${query}`;
  return new TestNextRequest(url, { signal }) as Parameters<typeof GET>[0];
}

const unauthorizedBody = { error: "Unauthorized access to chat events." };

describe("overlay chat events authorization", () => {
  beforeEach(resetState);

  it("rejects forged creator_id without credentials and creates no subscriptions", async () => {
    const response = await GET(createRequest(`?creator_id=${CREATOR_B}`));

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.rpcCalls.length, 0);
    assert.deepEqual(state.fromCalls, []);
  });

  it("rejects forged creatorId without credentials and creates no subscriptions", async () => {
    const response = await GET(createRequest(`?creatorId=${CREATOR_B}`));

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.rpcCalls.length, 0);
    assert.deepEqual(state.fromCalls, []);
  });

  it("returns 401 with no token and no session", async () => {
    const response = await GET(createRequest());

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.rpcCalls.length, 0);
    assert.equal(state.subscriptions.length, 0);
  });

  it("resolves a valid query token and subscribes only to the returned creator", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    try {
      const response = await GET(
        createRequest(
          `?token=obs-token&creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`,
          controller.signal
        )
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(response.headers.get("cache-control"), "no-cache, no-transform");
      assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
      assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
      assert.deepEqual(
        state.subscriptions.map((subscription) => [
          subscription.kind,
          subscription.creatorId,
        ]),
        [
          ["chat", CREATOR_A],
          ["champion", CREATOR_A],
        ]
      );
    } finally {
      controller.abort();
    }
  });

  it("does not authorize RPC error data that includes a creator_id", async () => {
    state.rpcError = { message: "rpc failed" };
    state.rpcErrorData = [{ creator_id: CREATOR_B }];

    const response = await GET(
      createRequest(`?token=obs-token&creator_id=${CREATOR_B}`)
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
    assert.equal(state.subscriptions.length, 0);
  });

  it("falls back to the session creator after an invalid token and ignores forged IDs", async () => {
    state.sessionUser = { id: CREATOR_A };
    const controller = new AbortController();

    try {
      const response = await GET(
        createRequest(
          `?token=invalid-token&creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`,
          controller.signal
        )
      );

      assert.equal(response.status, 200);
      assert.equal(state.rpcCalls[0]?.args.p_token, "invalid-token");
      assert.deepEqual(
        state.subscriptions.map((subscription) => subscription.creatorId),
        [CREATOR_A, CREATOR_A]
      );
    } finally {
      controller.abort();
    }
  });

  it("performs no obsolete credential-table lookup", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    try {
      const response = await GET(
        createRequest("?token=obs-token", controller.signal)
      );

      assert.equal(response.status, 200);
      assert.deepEqual(state.fromCalls, []);
    } finally {
      controller.abort();
    }

    const source = readFileSync(
      "src/app/api/overlay/chat-events/route.ts",
      "utf8"
    );

    assert.doesNotMatch(
      source,
      /searchParams\.get\("creator_id"\)|searchParams\.get\("creatorId"\)/
    );
    assert.doesNotMatch(source, /overlay_token/);
    assert.doesNotMatch(source, /streamkit_overlay_credentials/);
    assert.doesNotMatch(source, /createAdminClient/);
    assert.doesNotMatch(source, /createClient/);
    assert.doesNotMatch(source, /async function resolveCreatorId/);
    assert.match(source, /resolveTrustedCreatorId\(request\)/);
    assert.match(source, /subscribeChat\(creatorId/);
    assert.match(source, /subscribeChampion\(creatorId/);
    assert.match(source, /15000/);
    assert.match(source, /request\.signal\.addEventListener\("abort"/);
    assert.match(source, /clearInterval\(pingInterval\)/);
    assert.match(source, /unsubChat\(\)/);
    assert.match(source, /unsubChampion\(\)/);
  });

  it("cleans up both listeners and the heartbeat when the request aborts", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    const response = await GET(
      createRequest("?token=obs-token", controller.signal)
    );

    assert.equal(response.status, 200);
    assert.equal(state.subscriptions.length, 2);
    assert.ok(state.subscriptions.every((subscription) => subscription.active));
    assert.equal(state.intervals.length, 1);
    assert.equal(state.intervals[0]?.delay, 15000);

    controller.abort();

    assert.ok(state.subscriptions.every((subscription) => !subscription.active));
    assert.deepEqual(state.cleanupCalls, [
      { kind: "chat", creatorId: CREATOR_A },
      { kind: "champion", creatorId: CREATOR_A },
    ]);
    assert.equal(state.clearedIntervals.length, 1);
    assert.strictEqual(state.clearedIntervals[0], state.intervals[0]);
  });
});
