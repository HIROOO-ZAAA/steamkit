import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const STATE_KEY = "__streamkitMediaShareEventsTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type RpcCall = { name: string; args: Record<string, unknown> };

type Subscription = {
  creatorId: string;
  listener: (chunk: string) => void;
  active: boolean;
};

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  rpcCalls: RpcCall[];
  rpcError: { message: string } | null;
  rpcErrorData: unknown;
  subscriptions: Subscription[];
  unsubscribedCreatorIds: string[];
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    rpcCalls: [],
    rpcError: null,
    rpcErrorData: [],
    subscriptions: [],
    unsubscribedCreatorIds: [],
  };
}

const state = initialState();
(globalThis as Record<string, unknown>)[STATE_KEY] = state;

function resetState() {
  Object.assign(state, initialState());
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
      const state = globalThis["${STATE_KEY}"];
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
        from: () => {
          throw new Error("events route must not query Supabase tables");
        },
      };
    }
  `,
  "mock:server": `
    export async function createClient() {
      const state = globalThis["${STATE_KEY}"];
      return {
        auth: {
          getUser: async () => ({ data: { user: state.sessionUser }, error: null }),
        },
      };
    }
  `,
  "mock:sse": `
    export function subscribeMediaShare(creatorId, listener) {
      const state = globalThis["${STATE_KEY}"];
      const subscription = { creatorId, listener, active: true };
      state.subscriptions.push(subscription);
      return () => {
        subscription.active = false;
        state.unsubscribedCreatorIds.push(creatorId);
      };
    }

    export function formatMediaShareSSEEvent(payload) {
      return "event: media_share\\ndata: " + JSON.stringify(payload) + "\\n\\n";
    }
  `,
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
  "@/lib/supabase/admin": "mock:admin",
  "@/lib/supabase/server": "mock:server",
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

const { GET } = await import("../src/app/api/mediashare/events/route.ts");

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createRequest(query = "", signal?: AbortSignal) {
  const url = `http://localhost/api/mediashare/events${query}`;
  return new TestNextRequest(url, { signal }) as Parameters<typeof GET>[0];
}

describe("media share events authorization", () => {
  beforeEach(resetState);

  it("rejects a missing token and an unauthenticated request", async () => {
    const response = await GET(createRequest());

    assert.equal(response.status, 401);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.rpcCalls.length, 0);
  });

  it("rejects forged creator_id without credentials", async () => {
    const response = await GET(createRequest(`?creator_id=${CREATOR_A}`));

    assert.equal(response.status, 401);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.rpcCalls.length, 0);
  });

  it("rejects forged creatorId without credentials", async () => {
    const response = await GET(createRequest(`?creatorId=${CREATOR_A}`));

    assert.equal(response.status, 401);
    assert.equal(state.subscriptions.length, 0);
    assert.equal(state.rpcCalls.length, 0);
  });

  it("rejects an invalid overlay token without a session", async () => {
    const response = await GET(createRequest("?token=invalid-token"));

    assert.equal(response.status, 401);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "invalid-token");
    assert.equal(state.subscriptions.length, 0);
  });

  it("rejects RPC error data that includes a creator_id", async () => {
    state.rpcError = { message: "rpc failed" };
    state.rpcErrorData = [{ creator_id: CREATOR_B }];

    const response = await GET(createRequest(`?token=obs-token&creator_id=${CREATOR_A}`));

    assert.equal(response.status, 401);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
    assert.equal(state.subscriptions.length, 0);
  });

  it("rejects an RPC error without falling back to a session", async () => {
    state.rpcError = { message: "rpc failed" };
    state.rpcErrorData = [{ creator_id: CREATOR_B }];
    state.sessionUser = { id: CREATOR_A };

    const response = await GET(
      createRequest(`?token=obs-token&creator_id=${CREATOR_B}`)
    );

    assert.equal(response.status, 401);
    assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
    assert.equal(state.subscriptions.length, 0);
  });

  it("subscribes to the creator resolved from a valid OBS token", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    try {
      const response = await GET(
        createRequest(`?token=obs-token&creator_id=${CREATOR_B}`, controller.signal)
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(response.headers.get("cache-control"), "no-cache, no-transform");
      assert.equal(state.rpcCalls[0]?.args.p_token, "obs-token");
      assert.equal(state.subscriptions[0]?.creatorId, CREATOR_A);
    } finally {
      controller.abort();
    }
  });

  it("rejects a session without an overlay token", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET(createRequest(`?creator_id=${CREATOR_B}`));

    assert.equal(response.status, 401);
    assert.equal(state.subscriptions.length, 0);
  });

  it("does not let conflicting creator IDs override token identity", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    try {
      const response = await GET(
        createRequest(`?token=obs-token&creatorId=${CREATOR_B}`, controller.signal)
      );

      assert.equal(response.status, 200);
      assert.equal(state.subscriptions[0]?.creatorId, CREATOR_A);
    } finally {
      controller.abort();
    }
  });

  it("rejects an invalid token even when a session exists", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await GET(
      createRequest(
        `?token=invalid-token&creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 401);
    assert.equal(state.rpcCalls[0]?.args.p_token, "invalid-token");
    assert.equal(state.subscriptions.length, 0);
  });

  it("cleans up the subscription when the request is aborted", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;
    const controller = new AbortController();

    const response = await GET(createRequest("?token=obs-token", controller.signal));

    assert.equal(response.status, 200);
    assert.equal(state.subscriptions[0]?.active, true);

    controller.abort();

    assert.equal(state.subscriptions[0]?.active, false);
    assert.deepEqual(state.unsubscribedCreatorIds, [CREATOR_A]);
  });
});
