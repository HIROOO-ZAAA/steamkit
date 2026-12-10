import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { after, beforeEach, describe, it } from "node:test";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const STATE_KEY = "__streamkitGoLiveAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.TELEGRAM_BOT_TOKEN = "test-telegram-token";

type RpcCall = { name: string; args: Record<string, unknown> };

type Endpoint = {
  platform: string;
  endpoint_id: string;
  message_template: string;
};

type FetchCall = { url: string; init?: RequestInit; body?: string };

type Filter = [string, unknown];

type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  overlayRpcCalls: RpcCall[];
  overlayRpcError: { message: string } | null;
  overlayRpcData: unknown;
  rateLimitCalls: RpcCall[];
  rateLimitAllowed: boolean;
  rateLimitError: { message: string } | null;
  endpointRpcCalls: RpcCall[];
  endpointError: { message: string } | null;
  endpointsByCreator: Record<string, Endpoint[]>;
  webhookUrls: Record<string, string>;
  telegramGroups: Record<string, string>;
  fromCalls: string[];
  fetchCalls: FetchCall[];
  createBuilder: (table: string) => unknown;
};

function initialState(): TestState {
  return {
    overlayTokens: {},
    sessionUser: null,
    overlayRpcCalls: [],
    overlayRpcError: null,
    overlayRpcData: [],
    rateLimitCalls: [],
    rateLimitAllowed: true,
    rateLimitError: null,
    endpointRpcCalls: [],
    endpointError: null,
    endpointsByCreator: {},
    webhookUrls: {},
    telegramGroups: {},
    fromCalls: [],
    fetchCalls: [],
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
  const inValues: unknown[] = [];

  const builder = {
    select() {
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return builder;
    },
    in(_column: string, values: unknown[]) {
      inValues.push(...values);
      return builder;
    },
    async maybeSingle() {
      state.fromCalls.push(table);

      if (table === "telegram_groups") {
        const id = filters.find(([column]) => column === "id")?.[1];
        const chatId = typeof id === "string" ? state.telegramGroups[id] : undefined;
        return {
          data: chatId ? { telegram_chat_id: chatId } : null,
          error: null,
        };
      }

      return { data: null, error: null };
    },
    then(
      resolve: (value: unknown) => unknown,
      reject: (reason: unknown) => unknown
    ) {
      state.fromCalls.push(table);
      const rows =
        table === "webhook_endpoints"
          ? inValues
              .filter((id) => typeof id === "string" && state.webhookUrls[id as string])
              .map((id) => ({
                id,
                url: state.webhookUrls[id as string],
              }))
          : [];
      return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
    },
  };

  return builder;
}

resetState();

const nativeFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  state.fetchCalls.push({
    url: String(input),
    init,
    body: typeof init?.body === "string" ? init.body : undefined,
  });
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

after(() => {
  globalThis.fetch = nativeFetch;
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
          if (name === "streamkit_resolve_overlay") {
            state.overlayRpcCalls.push({ name, args });
            if (state.overlayRpcError) {
              return { data: state.overlayRpcData, error: state.overlayRpcError };
            }
            const token = args && args.p_token;
            const creatorId = token ? state.overlayTokens[token] : null;
            return { data: creatorId ? [{ creator_id: creatorId }] : [], error: null };
          }

          if (name === "streamkit_allow_payment_request") {
            state.rateLimitCalls.push({ name, args });
            if (state.rateLimitError) {
              return { data: null, error: state.rateLimitError };
            }
            return { data: state.rateLimitAllowed, error: null };
          }

          if (name === "streamkit_get_go_live_endpoints") {
            state.endpointRpcCalls.push({ name, args });
            if (state.endpointError) {
              return { data: null, error: state.endpointError };
            }
            const creatorId = args && args.p_creator_id;
            return { data: state.endpointsByCreator[creatorId] ?? [], error: null };
          }

          throw new Error("unexpected RPC: " + name);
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
};

const mockSpecifiers: Record<string, string> = {
  "next/server": "mock:next-server",
  "server-only": "mock:server-only",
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

const { POST } = await import("../src/app/api/go-live/announce/route.ts");

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createPostRequest(body: Record<string, unknown>, query = "") {
  const url = `http://localhost/api/go-live/announce${query}`;
  return new TestNextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("go live announce authorization", () => {
  beforeEach(resetState);

  it("rejects missing credentials before endpoint lookup or notification sends", async () => {
    const response = await POST(
      createPostRequest({
        creatorId: CREATOR_B,
        title: "Forged stream",
        game: "Just Chatting",
        url: "https://example.test/live",
      })
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.rateLimitCalls, []);
    assert.deepEqual(state.fromCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("rejects overlay tokens even when they resolve to a creator", async () => {
    state.overlayTokens["obs-token"] = CREATOR_A;

    const response = await POST(
      createPostRequest({
        token: "obs-token",
        creatorId: CREATOR_A,
      })
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await responseBody(response), { error: "Unauthorized." });
    assert.deepEqual(state.overlayRpcCalls, []);
    assert.deepEqual(state.rateLimitCalls, []);
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("rejects a forged body creatorId before endpoint lookup or sends", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(
      createPostRequest({
        creatorId: CREATOR_B,
        title: "Forged stream",
      })
    );

    assert.equal(response.status, 403);
    assert.deepEqual(await responseBody(response), {
      error: "creatorId does not match authenticated identity.",
    });
    assert.deepEqual(state.rateLimitCalls, []);
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("uses the authenticated creator for endpoint lookup and sends without exposing webhook URLs", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.endpointsByCreator[CREATOR_A] = [
      {
        platform: "telegram",
        endpoint_id: "telegram-a",
        message_template: "{creator} is live: {title} {game} {url}",
      },
      {
        platform: "discord",
        endpoint_id: "discord-a",
        message_template: "{creator} is live: {title} {game} {url}",
      },
    ];
    state.endpointsByCreator[CREATOR_B] = [
      {
        platform: "discord",
        endpoint_id: "discord-b",
        message_template: "victim {title}",
      },
    ];
    state.telegramGroups["telegram-a"] = "chat-a";
    state.webhookUrls["discord-a"] = "https://example.test/secret-webhook-a";
    state.webhookUrls["discord-b"] = "https://example.test/secret-webhook-b";

    const response = await POST(
      createPostRequest(
        {
          creatorId: CREATOR_A,
          title: "Live now",
          game: "Testing",
          url: "https://example.test/watch",
          creatorName: "Creator A",
        },
        `?creatorId=${CREATOR_B}`
      )
    );

    assert.equal(response.status, 200);
    const body = await responseBody(response);
    assert.deepEqual(Object.keys(body), ["sent", "results"]);
    assert.equal(body.sent, 2);
    assert.deepEqual(state.rateLimitCalls, [
      {
        name: "streamkit_allow_payment_request",
        args: {
          p_fingerprint: `go-live:${CREATOR_A}`,
          p_limit: 10,
          p_window_seconds: 300,
        },
      },
    ]);
    assert.equal(
      state.endpointRpcCalls[0]?.args.p_creator_id,
      CREATOR_A
    );
    const urls = state.fetchCalls.map((call) => call.url);
    assert.equal(
      state.fetchCalls.some((call) =>
        call.body?.includes('"chat_id":"chat-a"')
      ),
      true
    );
    assert.equal(urls.includes("https://example.test/secret-webhook-a"), true);
    assert.equal(urls.includes("https://example.test/secret-webhook-b"), false);
    assert.doesNotMatch(JSON.stringify(body), /secret-webhook/);
  });

  it("uses the authenticated session for endpoint lookup", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.endpointsByCreator[CREATOR_A] = [];

    const response = await POST(
      createPostRequest({
        creatorId: CREATOR_A,
        title: "Session live",
      })
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await responseBody(response), {
      sent: 0,
      message: "No active go-live endpoints configured",
    });
    assert.equal(state.rateLimitCalls[0]?.args.p_fingerprint, `go-live:${CREATOR_A}`);
    assert.equal(state.endpointRpcCalls[0]?.args.p_creator_id, CREATOR_A);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("preserves creatorId validation after authorization", async () => {
    state.sessionUser = { id: CREATOR_A };

    const response = await POST(createPostRequest({ title: "Missing creator" }));

    assert.equal(response.status, 400);
    assert.deepEqual(await responseBody(response), {
      error: "creatorId required",
    });
    assert.deepEqual(state.rateLimitCalls, []);
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("fails closed when the rate-limit check errors", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.rateLimitError = { message: "rate limit unavailable" };

    const response = await POST(
      createPostRequest({ creatorId: CREATOR_A, title: "Live now" })
    );

    assert.equal(response.status, 503);
    assert.deepEqual(await responseBody(response), {
      error: "Unable to process request.",
    });
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("fails closed when the creator rate limit is exceeded", async () => {
    state.sessionUser = { id: CREATOR_A };
    state.rateLimitAllowed = false;

    const response = await POST(
      createPostRequest({ creatorId: CREATOR_A, title: "Live now" })
    );

    assert.equal(response.status, 429);
    assert.deepEqual(await responseBody(response), {
      error: "Too many announcements. Try again later.",
    });
    assert.deepEqual(state.endpointRpcCalls, []);
    assert.deepEqual(state.fetchCalls, []);
  });

  it("uses NextRequest and trusted identity before every privileged operation", () => {
    const source = readFileSync("src/app/api/go-live/announce/route.ts", "utf8");

    assert.match(source, /import \{ NextRequest \} from "next\/server"/);
    assert.match(source, /export async function POST\(request: NextRequest\)/);
    assert.match(source, /resolveAuthenticatedCreator\(request\)/);
    assert.match(source, /streamkit_allow_payment_request/);
    assert.doesNotMatch(source, /resolveTrustedCreatorId/);
    assert.match(source, /p_creator_id:\s*creatorId/);
    assert.doesNotMatch(source, /p_creator_id:\s*requestedCreatorId/);
  });
});
