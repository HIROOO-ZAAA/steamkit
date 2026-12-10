import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { after, before, beforeEach, describe, it } from "node:test";
import ts from "typescript";

const CREATOR_A = "11111111-1111-1111-1111-111111111111";
const CREATOR_B = "22222222-2222-2222-2222-222222222222";
const TOKEN = "obs-token";
const STATE_KEY = "__streamkitEventsAuthTestState";
const CREATOR_AUTH_URL = new URL(
  "../src/lib/mediashare/creator-auth.ts",
  import.meta.url
).href;

type RpcCall = { name: string; args: Record<string, unknown> };
type IntervalHandle = {
  id: number;
  delay: number | undefined;
  callback: () => void;
};
type TestState = {
  overlayTokens: Record<string, string>;
  sessionUser: { id: string } | null;
  rpcCalls: RpcCall[];
  rpcError: { message: string } | null;
  rpcErrorData: unknown;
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

globalThis.setInterval = ((callback: () => void, delay?: number) => {
  const handle: IntervalHandle = {
    id: state.intervals.length,
    delay,
    callback,
  };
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
    export const NextResponse = {
      json: (data, init) => Response.json(data, init),
    };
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
        from: () => {
          throw new Error("events route must not query Supabase tables");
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

const { GET, publishOverlayEvent, subscribeOverlayEvent } = await import(
  "../src/app/api/events/route.ts"
);

class TestNextRequest extends Request {
  nextUrl: URL;

  constructor(url: string, init?: RequestInit) {
    super(url, init);
    this.nextUrl = new URL(url);
  }
}

function createRequest(query = "", signal?: AbortSignal) {
  return new TestNextRequest(`http://localhost/api/events${query}`, {
    signal,
  }) as Parameters<typeof GET>[0];
}

function getReader(response: Response) {
  const reader = response.body?.getReader();
  assert.ok(reader);
  return reader;
}

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const result = await reader.read();
  assert.equal(result.done, false);
  assert.ok(result.value);
  return new TextDecoder().decode(result.value);
}

function parseSseChunk(chunk: string) {
  const match = /^event: ([^\n]+)\ndata: (.+)\n\n$/.exec(chunk);
  assert.ok(match, chunk);
  return { event: match[1], data: JSON.parse(match[2]) };
}

const unauthorizedBody = { error: "Unauthorized." };

describe("events SSE authorization", () => {
  beforeEach(resetState);

  it("rejects anonymous request and creates no subscription", async () => {
    const response = await GET(createRequest());

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.intervals.length, 0);
    assert.equal(state.rpcCalls.length, 0);

    const source = readFileSync("src/app/api/events/route.ts", "utf8");
    const authIndex = source.indexOf("if (!creatorId)");
    const streamIndex = source.indexOf("new ReadableStream");
    const subscribeIndex = source.indexOf("subscribeOverlayEvent(creatorId");

    assert.ok(authIndex >= 0);
    assert.ok(streamIndex > authIndex);
    assert.ok(subscribeIndex > authIndex);
  });

  it("rejects forged creator identity query values without credentials", async () => {
    const response = await GET(
      createRequest(`?creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`)
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.intervals.length, 0);
    assert.equal(state.rpcCalls.length, 0);

    const source = readFileSync("src/app/api/events/route.ts", "utf8");
    assert.doesNotMatch(
      source,
      /searchParams\.get\(["']creator_id["']\)|searchParams\.get\(["']creatorId["']\)/
    );
  });

  it("rejects an invalid token when no session fallback exists", async () => {
    const response = await GET(createRequest("?token=invalid-token"));

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), unauthorizedBody);
    assert.equal(state.rpcCalls[0]?.name, "streamkit_resolve_overlay");
    assert.equal(state.rpcCalls[0]?.args.p_token, "invalid-token");
    assert.equal(state.intervals.length, 0);
  });

  it("resolves a valid creator token and subscribes only to the returned creator", async () => {
    state.overlayTokens[TOKEN] = CREATOR_A;
    const controller = new AbortController();
    const reader = getReader(
      await GET(
        createRequest(
          `?token=${TOKEN}&creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`,
          controller.signal
        )
      )
    );
    const receivedA: unknown[] = [];
    const unsubscribeA = subscribeOverlayEvent(
      CREATOR_A,
      "redeem_trigger",
      (payload) => receivedA.push(payload)
    );
    const receivedB: unknown[] = [];
    const unsubscribeB = subscribeOverlayEvent(
      CREATOR_B,
      "redeem_trigger",
      (payload) => receivedB.push(payload)
    );

    try {
      const heartbeat = parseSseChunk(await readChunk(reader));
      assert.deepEqual(heartbeat, {
        event: "heartbeat",
        data: { ok: true, filter: "redeem_trigger" },
      });
      assert.equal(state.rpcCalls[0]?.args.p_token, TOKEN);

      publishOverlayEvent(CREATOR_B, "redeem_trigger", {
        claim: { claim_id: "creator-b" },
      });
      publishOverlayEvent(CREATOR_A, "redeem_trigger", {
        claim: { claim_id: "creator-a" },
      });

      const delivered = parseSseChunk(await readChunk(reader));
      assert.deepEqual(delivered, {
        event: "redeem_trigger",
        data: { claim: { claim_id: "creator-a" } },
      });
      assert.deepEqual(receivedA, [{ claim: { claim_id: "creator-a" } }]);
      assert.deepEqual(receivedB, [{ claim: { claim_id: "creator-b" } }]);
    } finally {
      unsubscribeA();
      unsubscribeB();
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  });

  it("falls back to the authenticated session and ignores forged creator IDs", async () => {
    state.sessionUser = { id: CREATOR_A };
    const controller = new AbortController();
    const reader = getReader(
      await GET(
        createRequest(
          `?creator_id=${CREATOR_B}&creatorId=${CREATOR_B}`,
          controller.signal
        )
      )
    );

    try {
      assert.deepEqual(parseSseChunk(await readChunk(reader)), {
        event: "heartbeat",
        data: { ok: true, filter: "redeem_trigger" },
      });

      publishOverlayEvent(CREATOR_A, "redeem_trigger", {
        claim: { claim_id: "session-a" },
      });

      assert.deepEqual(parseSseChunk(await readChunk(reader)), {
        event: "redeem_trigger",
        data: { claim: { claim_id: "session-a" } },
      });
      assert.equal(state.rpcCalls.length, 0);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  });

  it("rejects an unsupported filter with 400 and no subscription", async () => {
    state.overlayTokens[TOKEN] = CREATOR_A;

    const response = await GET(
      createRequest(`?token=${TOKEN}&filter=chat_message`)
    );

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: "Unsupported event filter.",
    });
    assert.equal(state.intervals.length, 0);
  });

  it("preserves heartbeat behavior without exposing creator identity or token", async () => {
    state.overlayTokens[TOKEN] = CREATOR_A;
    const controller = new AbortController();
    const response = await GET(createRequest(`?token=${TOKEN}`, controller.signal));
    const reader = getReader(response);

    try {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(response.headers.get("cache-control"), "no-cache, no-transform");
      assert.equal(state.intervals.length, 1);
      assert.equal(state.intervals[0]?.delay, 15000);

      const initial = parseSseChunk(await readChunk(reader));
      assert.deepEqual(initial, {
        event: "heartbeat",
        data: { ok: true, filter: "redeem_trigger" },
      });

      state.intervals[0]?.callback();
      const periodic = parseSseChunk(await readChunk(reader));
      assert.equal(periodic.event, "heartbeat");
      assert.equal(typeof periodic.data.ts, "number");
      assert.equal(JSON.stringify(initial).includes(CREATOR_A), false);
      assert.equal(JSON.stringify(initial).includes(TOKEN), false);
      assert.equal(JSON.stringify(periodic).includes(CREATOR_A), false);
      assert.equal(JSON.stringify(periodic).includes(TOKEN), false);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  });

  it("clears the heartbeat, unsubscribes, and closes the stream on abort", async () => {
    state.overlayTokens[TOKEN] = CREATOR_A;
    const controller = new AbortController();
    const reader = getReader(
      await GET(createRequest(`?token=${TOKEN}`, controller.signal))
    );

    await readChunk(reader);
    assert.equal(state.intervals.length, 1);

    controller.abort();

    assert.deepEqual(state.clearedIntervals, [state.intervals[0]]);
    const closed = await reader.read();
    assert.equal(closed.done, true);

    const source = readFileSync("src/app/api/events/route.ts", "utf8");
    assert.match(source, /clearInterval\(interval\)/);
    assert.match(source, /unsubscribe\(\)/);
    assert.match(source, /controller\.close\(\)/);
  });

  it("keeps no global wildcard subscription or untrusted identity lookup", () => {
    const source = readFileSync("src/app/api/events/route.ts", "utf8");

    assert.match(source, /resolveTrustedCreatorId\(request\)/);
    assert.doesNotMatch(source, /createAdminClient/);
    assert.doesNotMatch(source, /createClient/);
    assert.doesNotMatch(source, /subscribers\.get\(["']\*["']\)/);
    assert.doesNotMatch(source, /subscribeOverlayEvent\(filter/);
    assert.match(source, /subscriptionKey\(creatorId, event\)/);
    assert.match(source, /subscribeOverlayEvent\(creatorId, eventName/);
    assert.match(
      source,
      /export function publishOverlayEvent\(\s*creatorId: string,\s*event: string,\s*payload: unknown/
    );
    assert.match(source, /15000/);
    assert.match(source, /request\.signal\.addEventListener\("abort"/);
  });
});

describe("redeem overlay SSE contract", () => {
  it("forwards the overlay token and retains the redeem trigger contract", () => {
    const source = readFileSync("src/app/overlay/redeem/page.tsx", "utf8");

    assert.match(source, /import \{ use, useEffect, useState \} from 'react'/);
    assert.match(source, /searchParams: Promise<\{ token\?: string \}>/);
    assert.match(source, /const \{ token = '' \} = use\(searchParams\)/);
    assert.match(
      source,
      /filter=redeem_trigger&token=\$\{encodeURIComponent\(token\)\}/
    );
    assert.doesNotMatch(source, /creator_id/);
    assert.match(source, /addEventListener\('redeem_trigger'/);
    assert.match(source, /tracker\.receive\(JSON\.parse\(event\.data\)\.claim\)/);
  });

  it("has no pending polling fallback and handles SSE lifecycle without reload loops", () => {
    const source = readFileSync("src/app/overlay/redeem/page.tsx", "utf8");

    assert.doesNotMatch(source, /\/api\/redeems\/pending/);
    assert.doesNotMatch(source, /fetch\(/);
    assert.doesNotMatch(source, /setInterval\(/);
    assert.doesNotMatch(source, /window\.location\.reload/);
    assert.match(source, /if \(!token\) return;/);
    assert.match(source, /state: token \? 'connecting' : 'missing_token'/);
    assert.match(source, /connection\.token === token/);
    assert.match(source, /state: 'disconnected'/);
    assert.doesNotMatch(source, /addEventListener\(['"]auth_error['"]/);
    assert.match(source, /eventSource\.close\(\)/);
    assert.match(source, /clearTimeout\(/);
    assert.equal((source.match(/setTimeout\(/g) ?? []).length, 1);
    assert.match(source, /Reconnecting\.\.\./);
    assert.match(source, /Overlay token missing/);
  });

  it("restores exit-animation styling without adding a second timer", () => {
    const source = readFileSync("src/app/overlay/redeem/page.tsx", "utf8");

    assert.match(source, /const EXIT_ANIMATION_DURATION_MS = 500;/);
    assert.match(source, /const EXIT_ANIMATION_REMOVAL_BUFFER_MS = 50;/);
    assert.match(source, /const MIN_DISPLAY_DURATION_MS = 1000;/);
    assert.match(source, /const DEFAULT_DISPLAY_DURATION_MS = 10000;/);
    assert.match(source, /'animate-out': \{/);
    assert.match(source, /slideDownFadeOut 0\.5s cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
    assert.match(source, /const exitDelay = getExitAnimationDelay\(trigger\.config\)/);
    assert.match(source, /animationStyles\['animate-in'\]\.animation/);
    assert.match(source, /animationStyles\['animate-out'\]\.animation/);
    assert.match(source, /exitDelay\}ms forwards/);
    assert.match(source, /\}, getTrackerRemovalDelay\(redeemClaim\.config\)\);/);
    assert.match(source, /@keyframes slideDownFadeOut/);
    assert.match(source, /translateY\(-20px\) scale\(0\.9\)/);
    assert.equal((source.match(/setTimeout\(/g) ?? []).length, 1);
  });

  it("exposes an authenticated redeem OBS link and documents Browser source setup", () => {
    const dashboard = readFileSync("src/app/dashboard/page.tsx", "utf8");
    const obsLinkRow = readFileSync("src/app/dashboard/ObsLinkRow.tsx", "utf8");
    const guide = readFileSync("src/app/setup-guides/guides.ts", "utf8");

    assert.match(dashboard, /import ObsLinkRow from "\.\/ObsLinkRow"/);
    assert.match(
      dashboard,
      /<ObsLinkRow label="Redeem Triggers" path="\/overlay\/redeem" \/>/
    );
    assert.match(
      obsLinkRow,
      /\.from\("streamkit_overlay_credentials"\)\s*\.select\("token"\)/
    );
    assert.match(
      obsLinkRow,
      /buildSecureOverlayUrl\(window\.location\.origin,\s*path,\s*token\)/
    );
    assert.match(guide, /Redeem Triggers Browser source/i);
    assert.match(guide, /copy action for Redeem Triggers/i);
    assert.match(guide, /copied, authenticated URL/i);
    assert.match(guide, /private overlay credential/i);
  });
});

type OverlayModule = {
  default: (props: { searchParams: Promise<{ token?: string }> }) => unknown;
  createRedeemEventTracker: (
    schedule: (callback: () => void, delay: number) => unknown,
    cancel: (timer: unknown) => void,
    onAdd: (trigger: { claim_id: string }) => void,
    onRemove: (claimId: string) => void
  ) => {
    receive(claim: unknown): boolean;
    clear(): void;
    activeCount: number;
    timerCount: number;
  };
  getEffectiveDisplayDuration: (config: Record<string, unknown> | undefined) => number;
  getExitAnimationDelay: (config: Record<string, unknown> | undefined) => number;
  getTrackerRemovalDelay: (config: Record<string, unknown> | undefined) => number;
};

type FakeTimer = { callback: () => void; delay: number; cleared: boolean };
type OverlayEffect = {
  effect: () => (() => void) | void;
  deps: unknown[];
};

const nativeEventSource = (globalThis as Record<string, unknown>).EventSource;

const REACT_STUB = `
const React = { createElement: () => null };
const use = () => globalThis.__testSearchParams;
const useState = (initial) => {
  const index = globalThis.__testState.length;
  globalThis.__testState.push(initial);
  return [initial, (next) => {
    const value = typeof next === "function" ? next(globalThis.__testState[index]) : next;
    globalThis.__testState[index] = value;
    globalThis.__testStateWrites.push({ index, value });
  }];
};
const useEffect = (effect, deps) => {
  globalThis.__testEffects.push({ effect, deps });
};
`;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: (event: { data: string }) => void) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }

  emit(name: string, payload: unknown) {
    for (const listener of this.listeners.get(name) ?? []) {
      listener({ data: JSON.stringify(payload) });
    }
  }

  open() {
    this.onopen?.();
  }

  error() {
    this.onerror?.();
  }

  close() {
    this.closed = true;
  }
}

async function loadOverlayModule(): Promise<OverlayModule> {
  const source = readFileSync("src/app/overlay/redeem/page.tsx", "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const reactImport = /import \{ use, useEffect, useState \} from ['"]react['"];?/;
  assert.match(transpiled, reactImport);
  const rewritten = `${transpiled.replace(reactImport, REACT_STUB)}\nexport { createRedeemEventTracker, getEffectiveDisplayDuration, getExitAnimationDelay, getTrackerRemovalDelay };\n`;
  return import(`data:text/javascript,${encodeURIComponent(rewritten)}`) as Promise<OverlayModule>;
}

function resetOverlayRuntime(searchParams: { token?: string }) {
  const globals = globalThis as Record<string, unknown>;
  globals.__testSearchParams = searchParams;
  globals.__testState = [];
  globals.__testStateWrites = [];
  globals.__testEffects = [];
  globals.EventSource = FakeEventSource;
  FakeEventSource.instances = [];
}

function overlayState<T = unknown>(): T[] {
  return (globalThis as Record<string, unknown>).__testState as T[];
}

function overlayTriggers<T = unknown>(): T[] {
  const values = overlayState<unknown>();
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (Array.isArray(values[index])) return values[index] as T[];
  }
  return [];
}

function overlayConnectionState(): string {
  const value = overlayState()[1] as { state?: string } | string | undefined;
  return typeof value === 'string' ? value : value?.state ?? '';
}

function overlayEffects(): OverlayEffect[] {
  return (globalThis as Record<string, unknown>).__testEffects as OverlayEffect[];
}

function stubOverlayTimers() {
  const timers: FakeTimer[] = [];
  const globals = globalThis as Record<string, unknown>;
  const nativeSetTimeout = globals.setTimeout;
  const nativeClearTimeout = globals.clearTimeout;

  const schedule = (callback: () => void, delay?: number) => {
    const timer: FakeTimer = { callback, delay: delay ?? 0, cleared: false };
    timers.push(timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  };
  const cancel = (value: unknown) => {
    (value as unknown as FakeTimer).cleared = true;
  };

  globals.setTimeout = schedule;
  globals.clearTimeout = cancel;

  return {
    timers,
    schedule,
    cancel,
    restore() {
      globals.setTimeout = nativeSetTimeout;
      globals.clearTimeout = nativeClearTimeout;
    },
  };
}

function fixtureClaim(claimId: string, displayDuration = 1000) {
  return {
    claim_id: claimId,
    redeem_id: `redeem-${claimId}`,
    title: "Fixture redeemed reward",
    type: "text",
    cost: 1,
    config: { display_duration: displayDuration },
    status: "redeemed",
    new_balance: 0,
  };
}

describe("redeem overlay B3.1.1 behavior", () => {
  let overlayModule: OverlayModule;

  before(async () => {
    overlayModule = await loadOverlayModule();
  });

  beforeEach(() => {
    resetOverlayRuntime({});
  });

  after(() => {
    (globalThis as Record<string, unknown>).EventSource = nativeEventSource;
  });

  function runEffect(searchParams: { token?: string }, reset = true) {
    if (reset) resetOverlayRuntime(searchParams);
    overlayModule.default({ searchParams: Promise.resolve(searchParams) });
    const entry = overlayEffects().at(-1);
    assert.ok(entry, "overlay effect was not registered");
    return {
      cleanup: entry.effect(),
      eventSource: FakeEventSource.instances.at(-1),
    };
  }

  it("handles a missing token without opening EventSource", () => {
    const { cleanup, eventSource } = runEffect({});

    assert.equal(eventSource, undefined);
    assert.equal(overlayConnectionState(), "missing_token");
    assert.equal(cleanup, undefined);
  });

  it("uses a generic reconnecting state for EventSource errors and preserves native reconnection", () => {
    const source = readFileSync("src/app/overlay/redeem/page.tsx", "utf8");
    assert.doesNotMatch(source, /addEventListener\(['"]auth_error['"]/);
    assert.match(source, /🔴 Reconnecting\.\.\./);

    const { eventSource } = runEffect({ token: TOKEN });
    assert.ok(eventSource);
    assert.equal(eventSource.listeners.has("auth_error"), false);

    eventSource.error();
    assert.equal(overlayConnectionState(), "disconnected");
    assert.equal(eventSource.closed, false);

    eventSource.open();
    assert.equal(overlayConnectionState(), "connected");
  });

  it("forwards the overlay token with URL encoding", () => {
    const token = "fixture token & /";
    const { eventSource } = runEffect({ token });

    assert.equal(
      eventSource?.url,
      `/api/events?filter=redeem_trigger&token=${encodeURIComponent(token)}`
    );
  });

  it("normalizes display durations and derives non-overlapping exit delays", () => {
    const cases: Array<{
      name: string;
      config: Record<string, unknown> | undefined;
      effective: number;
      delay: number;
    }> = [
      { name: "250 ms", config: { display_duration: 250 }, effective: 1000, delay: 500 },
      { name: "500 ms", config: { display_duration: 500 }, effective: 1000, delay: 500 },
      { name: "999 ms", config: { display_duration: 999 }, effective: 1000, delay: 500 },
      { name: "1000 ms", config: { display_duration: 1000 }, effective: 1000, delay: 500 },
      { name: "10000 ms", config: { display_duration: 10000 }, effective: 10000, delay: 9500 },
      { name: "zero", config: { display_duration: 0 }, effective: 1000, delay: 500 },
      { name: "negative", config: { display_duration: -1 }, effective: 1000, delay: 500 },
      { name: "large negative", config: { display_duration: -2500 }, effective: 1000, delay: 500 },
      { name: "missing config", config: undefined, effective: 10000, delay: 9500 },
      { name: "empty config", config: {}, effective: 10000, delay: 9500 },
      { name: "non-numeric", config: { display_duration: "1000" }, effective: 10000, delay: 9500 },
      { name: "NaN", config: { display_duration: Number.NaN }, effective: 10000, delay: 9500 },
      {
        name: "Infinity",
        config: { display_duration: Number.POSITIVE_INFINITY },
        effective: 10000,
        delay: 9500,
      },
      {
        name: "-Infinity",
        config: { display_duration: Number.NEGATIVE_INFINITY },
        effective: 10000,
        delay: 9500,
      },
    ];

    for (const entry of cases) {
      const exitEnd = entry.delay + 500;
      const removalDelay = overlayModule.getTrackerRemovalDelay(entry.config);
      assert.equal(overlayModule.getEffectiveDisplayDuration(entry.config), entry.effective, entry.name);
      assert.equal(overlayModule.getExitAnimationDelay(entry.config), entry.delay, entry.name);
      assert.equal(exitEnd, entry.effective, entry.name);
      assert.ok(entry.delay >= 500, entry.name);
      assert.equal(removalDelay, entry.effective + 50, entry.name);
      assert.equal(removalDelay - exitEnd, 50, entry.name);
    }
  });

  it("schedules tracker removal 50 ms after the exit animation ends", () => {
    const timers = stubOverlayTimers();
    try {
      const { eventSource } = runEffect({ token: TOKEN });
      assert.ok(eventSource);

      const shortClaim = fixtureClaim("short-1", 250);
      eventSource.emit("redeem_trigger", { claim: shortClaim });
      const shortExitEnd = overlayModule.getExitAnimationDelay(shortClaim.config) + 500;
      assert.equal(overlayModule.getEffectiveDisplayDuration(shortClaim.config), 1000);
      assert.equal(shortExitEnd, 1000);
      assert.equal(timers.timers[0].delay, 1050);
      assert.equal(timers.timers[0].delay - shortExitEnd, 50);

      const invalidClaim = { ...fixtureClaim("invalid-1"), config: { display_duration: "nope" } };
      eventSource.emit("redeem_trigger", { claim: invalidClaim });
      const invalidExitEnd = overlayModule.getExitAnimationDelay(invalidClaim.config) + 500;
      assert.equal(overlayModule.getEffectiveDisplayDuration(invalidClaim.config), 10000);
      assert.equal(invalidExitEnd, 10000);
      assert.equal(timers.timers[1].delay, 10050);
      assert.equal(timers.timers[1].delay - invalidExitEnd, 50);
    } finally {
      timers.restore();
    }
  });

  it("keeps the redeem_trigger payload contract and suppresses duplicate claim IDs", () => {
    const timers = stubOverlayTimers();
    try {
      const { eventSource } = runEffect({ token: TOKEN });
      assert.ok(eventSource);

      eventSource.emit("redeem_trigger", { claim: fixtureClaim("claim-1") });
      eventSource.emit("redeem_trigger", { claim: fixtureClaim("claim-1", 2000) });
      assert.equal(overlayTriggers().length, 1);
      assert.equal(timers.timers.length, 1);
      assert.equal(timers.timers[0].delay, 1050);

      eventSource.emit("redeem_trigger", { claim: fixtureClaim("claim-2") });
      assert.equal(overlayTriggers().length, 2);
      assert.equal(timers.timers.length, 2);

      timers.timers[0].callback();
      assert.deepEqual(
        overlayTriggers<{ claim_id: string }>().map((trigger) => trigger.claim_id),
        ["claim-2"]
      );

      eventSource.emit("redeem_trigger", { claim: fixtureClaim("claim-1") });
      assert.equal(overlayTriggers().length, 2);
      assert.equal(timers.timers.length, 3);
    } finally {
      timers.restore();
    }
  });

  it("closes EventSource and clears pending claim timers on cleanup", () => {
    const timers = stubOverlayTimers();
    try {
      const { cleanup, eventSource } = runEffect({ token: TOKEN });
      assert.ok(eventSource);

      eventSource.emit("redeem_trigger", { claim: fixtureClaim("cleanup-1") });
      assert.equal(timers.timers.length, 1);

      cleanup?.();
      assert.equal(eventSource.closed, true);
      assert.equal(timers.timers[0].cleared, true);
      assert.equal(overlayTriggers().length, 0);
    } finally {
      timers.restore();
    }
  });

  it("clears shown triggers when the overlay token changes", () => {
    const timers = stubOverlayTimers();
    try {
      const first = runEffect({ token: TOKEN });
      const firstSource = first.eventSource;
      assert.ok(firstSource);

      firstSource.emit("redeem_trigger", { claim: fixtureClaim("rotate-1") });
      assert.equal(overlayTriggers().length, 1);

      first.cleanup?.();
      assert.equal(firstSource.closed, true);
      assert.equal(timers.timers[0].cleared, true);
      assert.equal(overlayTriggers().length, 0);

      const second = runEffect({ token: "next-token" }, false);
      const secondSource = second.eventSource;
      assert.ok(secondSource);
      assert.notEqual(secondSource, firstSource);

      secondSource.emit("redeem_trigger", { claim: fixtureClaim("rotate-1") });
      assert.equal(overlayTriggers().length, 1);
      assert.equal(timers.timers.length, 2);
    } finally {
      timers.restore();
    }
  });

  it("clears tracker timers and active claim IDs", () => {
    const timers = stubOverlayTimers();
    try {
      const added: string[] = [];
      const removed: string[] = [];
      const tracker = overlayModule.createRedeemEventTracker(
        timers.schedule as never,
        timers.cancel as never,
        (trigger) => added.push(trigger.claim_id),
        (claimId) => removed.push(claimId)
      );

      assert.equal(tracker.receive(fixtureClaim("tracker-1")), true);
      assert.equal(tracker.receive(fixtureClaim("tracker-2")), true);
      assert.deepEqual(added, ["tracker-1", "tracker-2"]);
      assert.equal(tracker.activeCount, 2);
      assert.equal(tracker.timerCount, 2);

      tracker.clear();
      assert.equal(tracker.activeCount, 0);
      assert.equal(tracker.timerCount, 0);
      assert.equal(timers.timers.every((timer) => timer.cleared), true);
      assert.deepEqual(removed, []);
    } finally {
      timers.restore();
    }
  });
});
