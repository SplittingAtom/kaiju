import { createHash, randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import {
  GIT_BUILTIN_CONNECTOR_ID,
  KAIJU_BUILTIN_CONNECTOR_ID,
  canonicalJson,
} from "@kaiju/protocol";
import {
  generateSessionKeyPair,
  signSessionToken,
  type SessionSigningKey,
} from "@kaiju/session-token";
import { InMemorySpanExporter, SpanStatusCode, initTelemetry, metrics } from "@kaiju/telemetry";
import { createApp } from "./app.js";
import { DEFAULT_LIMITS, type Limits } from "./config.js";
import {
  NO_GRANTS,
  createServerCredentials,
  type CredentialResolver,
  type GrantAnswer,
  type GrantFetchOptions,
} from "./credentials.js";
import { createLimiter } from "./limits.js";
import type {
  CallDecision,
  CallQuery,
  KaijuCallAnswer,
  PolicyServer,
  ServerAnswer,
  ToolsResponse,
} from "./server-client.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

const PAIR = generateSessionKeyPair();
const KEY = PAIR.signing;
const TEAM = randomUUID();
const USER = randomUUID();
const SANDBOX = randomUUID();
const CONNECTOR = randomUUID();
const THREAD = randomUUID();

function token(
  options: {
    key?: SessionSigningKey;
    aud?: "kobe.mcp-proxy" | "kobe.egress-proxy";
    ttl?: number;
    sub?: string;
    /** Seconds ago it was issued (with `ttl`, it can be genuine but expired). */
    age?: number;
  } = {},
) {
  const now = Math.floor(Date.now() / 1000) - (options.age ?? 0);
  return signSessionToken(
    {
      iss: "kobe-server",
      aud: options.aud ?? "kobe.mcp-proxy",
      sub: options.sub ?? SANDBOX,
      team_id: TEAM,
      user_id: USER,
      iat: now,
      exp: now + (options.ttl ?? 600),
      jti: `t-${randomUUID()}`,
    },
    options.key ?? KEY,
  );
}

const sha = (args: unknown) => createHash("sha256").update(canonicalJson(args)).digest("hex");

/** The server stand-in: answers from `next`, records what the proxy asked. */
class FakePolicyServer implements PolicyServer {
  readonly asked: { token: string; query: CallQuery }[] = [];
  tools: ServerAnswer<ToolsResponse> = {
    ok: true,
    value: {
      connector: { id: CONNECTOR, name: "jira" },
      tools: [
        {
          name: "get_issue",
          pi_name: "mcp__jira__get_issue",
          description: "Get an issue (pinned)",
          input_schema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
        {
          name: "create_issue",
          pi_name: "mcp__jira__create_issue",
          title: "Create",
          description: "Create an issue (pinned)",
          input_schema: { type: "object" },
          output_schema: { type: "object" },
          annotations: {},
        },
      ],
    },
  };
  /** Decision per call; default: allow exactly what was asked. */
  next: ((query: CallQuery) => ServerAnswer<CallDecision>) | undefined;
  upstreamUrl = "";
  /** Step-up reports (KOBE-1014). */
  readonly stepUps: { connectorId: string; source: string; scope: string }[] = [];
  reportStepUp(_token: string, connectorId: string, source: string, scope: string) {
    this.stepUps.push({ connectorId, source, scope });
    return Promise.resolve(true);
  }

  listTools() {
    return Promise.resolve(this.tools);
  }

  /** The built-in Kaiju connector (KOBE-619): what the server lists and answers. */
  readonly kaijuAsked: { token: string; query: Omit<CallQuery, "connectorId"> }[] = [];
  kaijuTools: ServerAnswer<ToolsResponse> = {
    ok: true,
    value: {
      connector: { id: KAIJU_BUILTIN_CONNECTOR_ID, name: "kaiju" },
      tools: [
        {
          name: "team_members_list",
          pi_name: "mcp__kaiju__team_members_list",
          description: "List team members",
          input_schema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ],
    },
  };
  kaijuAnswer: ServerAnswer<KaijuCallAnswer> = {
    ok: true,
    value: {
      outcome: "result",
      result: {
        content: [{ type: "text", text: '{"members":[]}' }],
        structuredContent: { members: [] },
      },
    },
  };
  /** Which built-in server each list and call went to (KOBE-762). */
  readonly builtinAsked: string[] = [];
  kaijuList(_t?: string, builtin = "kaiju") {
    this.builtinAsked.push(`list:${builtin}`);
    return Promise.resolve(this.kaijuTools);
  }
  kaijuCall(t: string, query: Omit<CallQuery, "connectorId">, builtin = "kaiju") {
    this.builtinAsked.push(`call:${builtin}`);
    this.kaijuAsked.push({ token: t, query });
    return Promise.resolve(this.kaijuAnswer);
  }

  fetchGrant(_token: string, _connectorId: string, _options?: GrantFetchOptions) {
    return Promise.resolve<GrantAnswer>({ ok: false, failure: "not_connected" });
  }

  /** MCP Apps result reports (KOBE-438), and what the server answers. */
  readonly reports: {
    token: string;
    connectorId: string;
    ticket: string;
    input: unknown;
    result: unknown;
  }[] = [];
  reportAnswer = true;
  reportResult(
    token: string,
    connectorId: string,
    ticket: string,
    input: Record<string, unknown>,
    result: Record<string, unknown>,
  ) {
    this.reports.push({ token, connectorId, ticket, input, result });
    return Promise.resolve(this.reportAnswer);
  }

  decide(t: string, query: CallQuery) {
    this.asked.push({ token: t, query });
    if (this.next) return Promise.resolve(this.next(query));
    return Promise.resolve<ServerAnswer<CallDecision>>({
      ok: true,
      value: {
        decision: "allow",
        connector: {
          id: query.connectorId,
          name: "jira",
          url: this.upstreamUrl,
          auth_kind: "none",
        },
        tool: { name: query.tool, pi_name: `mcp__jira__${query.tool}`, model_visible: true },
        input_sha256: sha(query.arguments),
        reason: "risk_read",
      },
    });
  }
}

const fake = new FakeUpstream();
let server: FakePolicyServer;
let upstream: UpstreamClient;
let credentials: CredentialResolver;
let limits: Limits;

function app(
  overrides: {
    limits?: Partial<Limits>;
    log?: NonNullable<Parameters<typeof createApp>[0]>["log"];
    reportProtocolMismatch?: (connectorId: string) => void;
  } = {},
) {
  const l = { ...limits, ...overrides.limits };
  return createApp({
    sessionVerifyKeys: PAIR.verify,
    server,
    upstream,
    credentials,
    limiter: createLimiter({
      burst: l.requestBurst,
      perSecond: l.requestsPerSecond,
      callsPerSandbox: l.callsPerSandbox,
      maxConcurrentCalls: l.maxConcurrentCalls,
    }),
    limits: l,
    log: overrides.log ?? pino({ level: "silent" }),
    ...(overrides.reportProtocolMismatch === undefined
      ? {}
      : { reportProtocolMismatch: overrides.reportProtocolMismatch }),
  });
}

beforeAll(async () => {
  await fake.start();
  upstream = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [Number(new URL(fake.url).port)],
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 1024 * 1024,
    addresses: withTestLoopback(),
  });
});
afterAll(async () => {
  await upstream.close();
  await fake.stop();
});
beforeEach(() => {
  server = new FakePolicyServer();
  server.upstreamUrl = fake.url;
  credentials = NO_GRANTS;
  limits = { ...DEFAULT_LIMITS, upstreamTimeoutMs: 5_000 };
  fake.received.length = 0;
  fake.options = {};
});

let nextId = 1;
async function rpc(
  method: string,
  params?: unknown,
  options: {
    token?: string;
    app?: ReturnType<typeof app>;
    headers?: Record<string, string>;
    body?: string;
    connector?: string;
  } = {},
) {
  const res = await (options.app ?? app()).request(`/v1/mcp/${options.connector ?? CONNECTOR}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token ?? token()}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "kaiju-thread-id": THREAD,
      ...options.headers,
    },
    body:
      options.body ??
      JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params === undefined ? {} : { params }),
      }),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    json: text ? (JSON.parse(text) as Record<string, any>) : undefined,
  };
}

describe("authentication and transport", () => {
  it("refuses a missing, forged, expired or other-audience token (401) before asking anyone", async () => {
    for (const t of [
      "",
      "forged.token.value",
      token({ key: generateSessionKeyPair().signing }),
      token({ ttl: -60 }),
      token({ aud: "kobe.egress-proxy" }),
    ]) {
      const res = await rpc("tools/list", undefined, { token: t });
      expect(res.status, t).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
    }
    expect(server.asked).toEqual([]);
  });

  it("KOBE-244: logs the expired-token 404 (the e2e reads it), without the token", async () => {
    const lines: string[] = [];
    const log = pino({ level: "info" }, { write: (line: string) => void lines.push(line) });
    const stale = token({ age: 1200, ttl: 600 });
    const res = await rpc("tools/list", undefined, {
      token: stale,
      app: app({ log }),
      headers: { "mcp-session-id": "kaiju-stateless" },
    });
    expect(res.status).toBe(404);
    const logged = lines.join("");
    expect(logged).toContain("mcp: expired token on a live session; answered 404");
    expect(logged).not.toContain(stale);
  });

  it("KOBE-111: initialize hands out a constant session id; an expired token on that session is a 404, not a 401", async () => {
    const init = await rpc("initialize", {});
    expect(init.status).toBe(200);
    const session = init.headers.get("mcp-session-id");
    expect(session).toBeTruthy();
    // Pi's MCP client retries a 404 on a session once, on a new session, re-reading its token:
    // that is how a run that outlives the 15 min token recovers without running the call twice.
    server.asked.length = 0;
    const stale = await rpc("tools/list", undefined, {
      token: token({ age: 1200, ttl: 600 }),
      headers: { "mcp-session-id": session ?? "" },
    });
    expect(stale.status).toBe(404);
    expect(server.asked).toEqual([]);
    // A token expired for longer than twice the session TTL (30 min) is a plain 401 again.
    const ancient = await rpc("tools/list", undefined, {
      token: token({ age: 600 + 1801, ttl: 600 }),
      headers: { "mcp-session-id": session ?? "" },
    });
    expect(ancient.status).toBe(401);
    expect(server.asked).toEqual([]);
    // Forged or wrong-audience tokens never get the softer answer; neither does a fresh session.
    for (const t of [
      token({ key: generateSessionKeyPair().signing, age: 1200, ttl: 600 }),
      token({ aud: "kobe.egress-proxy", age: 1200, ttl: 600 }),
    ]) {
      const res = await rpc("tools/list", undefined, {
        token: t,
        headers: { "mcp-session-id": session ?? "" },
      });
      expect(res.status).toBe(401);
    }
    expect((await rpc("initialize", {}, { token: token({ age: 1200, ttl: 600 }) })).status).toBe(
      401,
    );
    // A valid token with the session id works (the id carries no state).
    const ok = await rpc("tools/list", undefined, { headers: { "mcp-session-id": session ?? "" } });
    expect(ok.status).toBe(200);
  });

  it("answers only POST (stateless: no GET stream, no session to delete)", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await app().request(`/v1/mcp/${CONNECTOR}`, {
        method,
        headers: { authorization: `Bearer ${token()}` },
      });
      expect(res.status, method).toBe(405);
    }
  });

  it("refuses non-JSON bodies, batches, oversized bodies and unknown protocol versions", async () => {
    expect(
      (await rpc("ping", undefined, { headers: { "content-type": "text/plain" } })).status,
    ).toBe(415);
    const batch = await rpc("ping", undefined, { body: "[]" });
    expect(batch.status).toBe(400);
    expect(batch.json?.error.code).toBe(-32600);
    const dup = await rpc("ping", undefined, {
      body: '{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}',
    });
    expect(dup.json?.error.code).toBe(-32700);
    const big = await rpc("ping", undefined, {
      app: app({ limits: { maxRequestBytes: 2_048 } }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
        params: { pad: "x".repeat(4_096) },
      }),
    });
    expect(big.status).toBe(413);
    expect(
      (await rpc("ping", undefined, { headers: { "mcp-protocol-version": "1999-01-01" } })).status,
    ).toBe(400);
  });

  it("answers a 2026-07-28 request with -32022 and the supported versions (KOBE-1015)", async () => {
    const supported = ["2025-11-25", "2025-06-18", "2025-03-26"];
    const viaHeader = await rpc("tools/list", undefined, {
      headers: { "mcp-protocol-version": "2026-07-28" },
    });
    expect(viaHeader.status).toBe(400);
    expect(viaHeader.json?.error.code).toBe(-32022);
    expect(viaHeader.json?.error.data).toEqual({ supported, requested: "2026-07-28" });
    const viaDiscover = await rpc("server/discover");
    expect(viaDiscover.status).toBe(400);
    expect(viaDiscover.json?.error.code).toBe(-32022);
    expect(viaDiscover.json?.error.data).toEqual({ supported, requested: "2026-07-28" });
    for (const v of supported) {
      const ok = await rpc("ping", undefined, { headers: { "mcp-protocol-version": v } });
      expect(ok.status).toBe(200);
    }
  });

  it("accepts notifications and client responses with 202", async () => {
    const res = await rpc("", undefined, {
      body: '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    });
    expect(res.status).toBe(202);
  });

  it("answers 404 for a connector id that is not a uuid", async () => {
    expect((await rpc("tools/list", undefined, { connector: "jira" })).status).toBe(404);
  });

  it("rate-limits each sandbox", async () => {
    const limited = app({ limits: { requestBurst: 2, requestsPerSecond: 1 } });
    expect((await rpc("ping", undefined, { app: limited })).status).toBe(200);
    expect((await rpc("ping", undefined, { app: limited })).status).toBe(200);
    const third = await rpc("ping", undefined, { app: limited });
    expect(third.status).toBe(429);
    // Another sandbox has its own bucket.
    expect(
      (await rpc("ping", undefined, { app: limited, token: token({ sub: randomUUID() }) })).status,
    ).toBe(200);
  });
});

describe("initialize, ping, tools/list", () => {
  it("negotiates the client's version when supported, else the newest", async () => {
    const res = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: {},
    });
    expect(res.json?.result).toEqual({
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "kaiju-mcp-proxy", version: "1.0.0" },
    });
    // A constant id only: no state behind it (KOBE-111, see the session test).
    expect(res.headers.get("mcp-session-id")).toBe("kaiju-stateless");
    const newest = await rpc("initialize", { protocolVersion: "2099-01-01" });
    expect(newest.json?.result.protocolVersion).toBe("2025-11-25");
  });

  it("refuses to initialize a connector the team has not enabled (403)", async () => {
    server.tools = { ok: false, failure: "not_available" };
    expect((await rpc("initialize", {})).status).toBe(403);
    server.tools = { ok: false, failure: "sandbox_unauthorized" };
    expect((await rpc("initialize", {})).status).toBe(401);
    server.tools = { ok: false, failure: "unavailable" };
    expect((await rpc("initialize", {})).status).toBe(503);
  });

  it("answers ping", async () => {
    expect((await rpc("ping")).json?.result).toEqual({});
  });

  it("lists the pinned tools the server exposes, in MCP shape", async () => {
    const res = await rpc("tools/list");
    expect(res.json?.result).toEqual({
      tools: [
        {
          name: "get_issue",
          description: "Get an issue (pinned)",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
        {
          name: "create_issue",
          title: "Create",
          description: "Create an issue (pinned)",
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
        },
      ],
    });
    expect(fake.received).toEqual([]);
  });

  it("does not offer resources or prompts in v1 (D27 later)", async () => {
    for (const method of [
      "resources/list",
      "resources/read",
      "prompts/list",
      "sampling/createMessage",
    ]) {
      expect((await rpc(method)).json?.error.code, method).toBe(-32601);
    }
  });

  it("keeps resources/* method-not-found for Pi even for a pinned ui:// template (KOBE-433)", async () => {
    fake.options = {
      resources: [{ uri: "ui://jira/app", mimeType: "text/html;profile=mcp-app", text: "<p/>" }],
    };
    for (const [method, params] of [
      ["resources/list", {}],
      ["resources/read", { uri: "ui://jira/app" }],
      ["resources/templates/list", {}],
      ["resources/subscribe", { uri: "ui://jira/app" }],
    ] as const) {
      const res = await rpc(method, params);
      expect(res.json?.error.code, method).toBe(-32601);
      expect(res.json?.result, method).toBeUndefined();
    }
    expect(fake.received).toEqual([]);
  });

  it("refuses prompts and completions to Pi: only the server asks for them (KOBE-988)", async () => {
    for (const [method, params] of [
      ["prompts/list", {}],
      ["prompts/get", { name: "summarize", arguments: {} }],
      ["completion/complete", { ref: { type: "ref/prompt", name: "summarize" }, argument: {} }],
    ] as const) {
      const res = await rpc(method, params);
      expect(res.json?.error.code, method).toBe(-32601);
      expect(res.json?.result, method).toBeUndefined();
    }
    expect(fake.received).toEqual([]);
  });

  it("refuses skills and their files to Pi: the server alone reads them (KOBE-1016, MS-9)", async () => {
    for (const [method, params] of [
      ["skills/list", {}],
      ["skills/get", { uri: "skill://pdf/SKILL.md" }],
      ["resources/read", { uri: "skill://pdf/SKILL.md" }],
      ["resources/directory/read", { uri: "skill://pdf/" }],
    ] as const) {
      const res = await rpc(method, params);
      expect(res.json?.error.code, method).toBe(-32601);
      expect(res.json?.result, method).toBeUndefined();
    }
    expect(fake.received).toEqual([]);
  });
});

describe("an allow from a server older than KOBE-435 (review M3)", () => {
  const oldAllow = (query: CallQuery): ServerAnswer<CallDecision> => ({
    ok: true,
    value: {
      decision: "allow",
      connector: {
        id: query.connectorId,
        name: "jira",
        url: server.upstreamUrl,
        auth_kind: "none",
      },
      tool: { name: query.tool, pi_name: `mcp__jira__${query.tool}` },
      input_sha256: sha(query.arguments),
      reason: "risk_read",
    },
  });

  it("refuses an app-only tool by the upstream's own tools/list, before calling it", async () => {
    server.next = oldAllow;
    fake.options = {
      tools: [{ name: "get_issue", inputSchema: {}, _meta: { ui: { visibility: ["app"] } } }],
    };
    const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(res.json?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res.json)).toContain("only to apps");
    expect(fake.calls()).toHaveLength(0);
    expect(fake.received.map((r) => r.method)).toContain("tools/list");
  });

  it("calls a model-visible tool after checking, and refuses one the upstream no longer lists", async () => {
    server.next = oldAllow;
    fake.options = {
      tools: [{ name: "get_issue", inputSchema: {}, _meta: { ui: { visibility: "app" } } }],
    };
    const ok = await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(ok.json?.result?.isError).toBeUndefined();
    expect(fake.calls()).toHaveLength(1);
    fake.options = { tools: [] };
    const gone = await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(gone.json?.result).toMatchObject({ isError: true });
    expect(fake.calls()).toHaveLength(1);
  });

  it("does not list first when the server says it checked visibility", async () => {
    fake.options = { tools: [] };
    await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(fake.received.map((r) => r.method)).not.toContain("tools/list");
    expect(fake.calls()).toHaveLength(1);
  });
});

describe("tools/call from the connector's stored protocol (KOBE-1012)", () => {
  const allowWith =
    (protocol: unknown) =>
    (query: CallQuery): ServerAnswer<CallDecision> => ({
      ok: true,
      value: {
        decision: "allow",
        connector: {
          id: query.connectorId,
          name: "jira",
          url: server.upstreamUrl,
          auth_kind: "none",
          protocol,
        },
        tool: { name: query.tool, pi_name: `mcp__jira__${query.tool}`, model_visible: true },
        input_sha256: sha(query.arguments),
        reason: "risk_read",
      },
    });
  const callWith = async (protocol: unknown) => {
    const reported: string[] = [];
    server.next = allowWith(protocol);
    const res = await rpc(
      "tools/call",
      { name: "get_issue", arguments: { a: 1 } },
      { app: app({ reportProtocolMismatch: (id) => reported.push(id) }) },
    );
    return { res, reported, methods: fake.received.map((r) => r.method) };
  };

  it("starts a legacy session without the discovery probe and reports nothing when it matches", async () => {
    const { res, reported, methods } = await callWith({ era: "legacy", version: "2025-11-25" });
    expect(res.json?.result?.content).toBeDefined();
    expect(methods[0]).toBe("initialize");
    expect(methods).not.toContain("server/discover");
    expect(reported).toEqual([]);
  });

  it("asks for a re-probe when the session negotiated another version than stored", async () => {
    fake.options = { protocolVersion: "2025-06-18" };
    const { res, reported } = await callWith({ era: "legacy", version: "2025-11-25" });
    expect(res.json?.result?.content).toBeDefined();
    expect(reported).toEqual([CONNECTOR]);
  });

  it("asks for a re-probe when a stored modern era meets a server that is legacy now", async () => {
    const { reported } = await callWith({
      era: "modern",
      version: "2026-07-28",
      discover: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } },
    });
    expect(reported).toEqual([CONNECTOR]);
  });

  it("negotiates as before (and reports nothing) without a record or with one it cannot read", async () => {
    for (const protocol of [undefined, { era: "future", version: "x" }]) {
      fake.received.length = 0;
      const { res, reported } = await callWith(protocol);
      expect(res.json?.result?.content).toBeDefined();
      expect(reported).toEqual([]);
    }
  });
});

describe("tools/call with Mcp-Param headers (KOBE-1013)", () => {
  const allowHeaders = (query: CallQuery): ServerAnswer<CallDecision> => ({
    ok: true,
    value: {
      decision: "allow",
      connector: {
        id: query.connectorId,
        name: "jira",
        url: server.upstreamUrl,
        auth_kind: "none",
      },
      tool: {
        name: query.tool,
        pi_name: `mcp__jira__${query.tool}`,
        model_visible: true,
        param_headers: [{ argument: ["scope", "region"], name: "Region" }],
      },
      input_sha256: sha(query.arguments),
      reason: "risk_read",
    },
  });
  const spyCalls = () => {
    const seen: Parameters<UpstreamClient["callTool"]>[0][] = [];
    const real = upstream.callTool.bind(upstream);
    upstream.callTool = (call) => {
      seen.push(call);
      return real(call);
    };
    return {
      seen,
      restore: () => {
        upstream.callTool = real;
      },
    };
  };

  it("builds them from the decided arguments and hands them to the upstream session", async () => {
    server.next = allowHeaders;
    const spy = spyCalls();
    try {
      const res = await rpc("tools/call", {
        name: "get_issue",
        arguments: { q: "x", scope: { region: "eu\r\nX-Evil: 1" } },
      });
      expect(res.json?.result?.isError).toBeUndefined();
      expect(spy.seen[0]?.paramHeaders).toEqual({
        "Mcp-Param-Region": `=?base64?${Buffer.from("eu\r\nX-Evil: 1").toString("base64")}?=`,
      });
    } finally {
      spy.restore();
    }
  });

  it("refuses the call, without calling upstream, when the values are too large for headers", async () => {
    server.next = allowHeaders;
    const res = await rpc("tools/call", {
      name: "get_issue",
      arguments: { scope: { region: "r".repeat(9000) } },
    });
    expect(res.json?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res.json)).toContain("too long to send");
    expect(fake.calls()).toHaveLength(0);
  });
});

describe("tools/call", () => {
  describe("MCP Apps result capture (KOBE-438)", () => {
    const allowWithTicket = (query: CallQuery): ServerAnswer<CallDecision> => ({
      ok: true,
      value: {
        decision: "allow",
        connector: {
          id: query.connectorId,
          name: "jira",
          url: server.upstreamUrl,
          auth_kind: "none",
        },
        tool: { name: query.tool, pi_name: `mcp__jira__${query.tool}`, model_visible: true },
        input_sha256: sha(query.arguments),
        reason: "risk_read",
        app_capture: { ticket: "ticket-1" },
      },
    });

    it("reports the upstream's full result with the ticket, then answers Pi unchanged", async () => {
      server.next = allowWithTicket;
      const res = await rpc("tools/call", { name: "get_issue", arguments: { id: "1" } });
      const result = { content: [{ type: "text", text: 'get_issue:{"id":"1"}' }] };
      expect(res.json?.result).toEqual(result);
      expect(server.reports).toEqual([
        {
          token: expect.any(String),
          connectorId: CONNECTOR,
          ticket: "ticket-1",
          input: { id: "1" },
          result,
        },
      ]);
    });

    it("reports nothing without a ticket", async () => {
      await rpc("tools/call", { name: "get_issue", arguments: { id: "1" } });
      expect(server.reports).toEqual([]);
    });

    it("still answers Pi when the report is refused", async () => {
      server.next = allowWithTicket;
      server.reportAnswer = false;
      const res = await rpc("tools/call", { name: "get_issue", arguments: { id: "2" } });
      expect(res.json?.result).toEqual({
        content: [{ type: "text", text: 'get_issue:{"id":"2"}' }],
      });
      expect(server.reports).toHaveLength(1);
    });
  });

  it("asks the server first, then forwards exactly the decided (canonical) input", async () => {
    const ok = { connector: CONNECTOR, outcome: "ok" };
    const before = await metrics.value("kaiju_mcp_calls_total", ok);
    const timed = await metrics.value("kaiju_mcp_call_duration_seconds", { connector: CONNECTOR });
    const res = await rpc("tools/call", {
      name: "get_issue",
      arguments: { b: [2, 1], a: "x" },
      _meta: { "kobe.dev/tool_call_id": "toolu_9" },
    });
    expect(res.json?.result).toEqual({
      content: [{ type: "text", text: 'get_issue:{"a":"x","b":[2,1]}' }],
    });
    expect(server.asked).toEqual([
      {
        token: expect.any(String),
        query: {
          connectorId: CONNECTOR,
          tool: "get_issue",
          arguments: { a: "x", b: [2, 1] },
          threadId: THREAD,
          toolCallId: "toolu_9",
        },
      },
    ]);
    expect(fake.calls().map((c) => c.message.params)).toEqual([
      { name: "get_issue", arguments: { a: "x", b: [2, 1] } },
    ]);
    // KOBE-854: an allowed call counts under its connector id.
    expect(await metrics.value("kaiju_mcp_calls_total", ok)).toBe(before + 1);
    expect(await metrics.value("kaiju_mcp_call_duration_seconds", { connector: CONNECTOR })).toBe(
      timed + 1,
    );
  });

  it("runs nothing upstream when the server denies (tampered kaiju-policy, no approval)", async () => {
    const denied = { connector: "unverified", outcome: "denied" };
    const before = await metrics.value("kaiju_mcp_calls_total", denied);
    server.next = () => ({
      ok: true,
      value: {
        decision: "deny",
        code: "risk_write",
        message: "This call needs your approval.",
        approval_failure: "no_approval",
      },
    });
    const res = await rpc("tools/call", { name: "create_issue", arguments: { title: "x" } });
    expect(res.json?.result).toEqual({
      content: [{ type: "text", text: "Kaiju denied this call: This call needs your approval." }],
      isError: true,
    });
    expect(fake.received).toEqual([]);
    // A denied call never names the (sandbox-chosen) connector id.
    expect(await metrics.value("kaiju_mcp_calls_total", denied)).toBe(before + 1);
  });

  it("runs nothing upstream for a tool disabled by drift until re-approved (KOBE-102)", async () => {
    server.next = () => ({
      ok: true,
      value: {
        decision: "deny",
        code: "tool_drifted",
        message: "This tool changed since it was approved and is disabled until re-approved.",
      },
    });
    const res = await rpc("tools/call", { name: "get_issue", arguments: { a: "x" } });
    expect(res.json?.result.isError).toBe(true);
    expect(res.json?.result.content[0].text).toContain("disabled until re-approved");
    expect(fake.received).toEqual([]);
  });

  it.each([
    ["connector_not_enabled", "This connector is not enabled in your team."],
    ["connector_exposure", "create_issue is not exposed to agents in your team (read-only)."],
  ] as const)(
    "runs nothing upstream and says why when the team's exposure refuses (%s, KOBE-106)",
    async (code, message) => {
      server.next = () => ({ ok: true, value: { decision: "deny", code, message } });
      const res = await rpc("tools/call", { name: "create_issue", arguments: { a: "x" } });
      expect(res.json?.result.isError).toBe(true);
      expect(res.json?.result.content[0].text).toContain(message);
      expect(fake.received).toEqual([]);
    },
  );

  it("runs nothing upstream when the server cannot be reached (fail closed)", async () => {
    server.next = () => ({ ok: false, failure: "unavailable" });
    const res = await rpc("tools/call", { name: "create_issue", arguments: {} });
    expect(res.json?.result.isError).toBe(true);
    expect(fake.received).toEqual([]);
  });

  it("refuses an allow that is not for exactly this call (other tool, connector or input)", async () => {
    for (const tamper of [
      (d: any) => ({ ...d, tool: { ...d.tool, name: "delete_issue" } }),
      (d: any) => ({ ...d, connector: { ...d.connector, id: randomUUID() } }),
      (d: any) => ({ ...d, input_sha256: sha({ other: true }) }),
    ]) {
      server.next = (q) => {
        const allow = {
          decision: "allow" as const,
          connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "none" as const },
          tool: { name: q.tool, pi_name: "mcp__jira__x" },
          input_sha256: sha(q.arguments),
          reason: "approval_granted",
        };
        return { ok: true, value: tamper(allow) };
      };
      const res = await rpc("tools/call", { name: "create_issue", arguments: { title: "x" } });
      expect(res.json?.result.isError).toBe(true);
    }
    expect(fake.received).toEqual([]);
  });

  it("says not connected for a connector that needs a credential the user has not granted", async () => {
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "oauth" },
        tool: { name: q.tool, pi_name: "mcp__jira__get_issue" },
        input_sha256: sha(q.arguments),
        reason: "risk_read",
      },
    });
    const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(res.json?.result.content[0].text).toMatch(/Connect your account for jira/);
    expect(res.json?.result.content[0].text).not.toMatch(/approval/);
    expect(fake.received).toEqual([]);
  });

  it("says when an approval was spent on a call that could not run (review L3)", async () => {
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "api_key" },
        tool: { name: q.tool, pi_name: "mcp__jira__create_issue" },
        input_sha256: sha(q.arguments),
        reason: "approval_granted",
        approval_id: randomUUID(),
      },
    });
    const res = await rpc("tools/call", { name: "create_issue", arguments: {} });
    expect(res.json?.result.isError).toBe(true);
    expect(res.json?.result.content[0].text).toMatch(/approval for it has been used/);
    expect(fake.received).toEqual([]);
  });

  it("attaches the resolved credential upstream, never anything from the sandbox", async () => {
    credentials = {
      headersFor: () =>
        Promise.resolve({
          ok: true,
          headers: { authorization: "Bearer grant" },
          credential: "member",
        }),
    };
    await rpc(
      "tools/call",
      { name: "get_issue", arguments: {} },
      { headers: { "x-api-key": "from-sandbox", "kobe-thread-id": THREAD } },
    );
    const [first] = fake.received;
    expect(first?.headers.authorization).toBe("Bearer grant");
    expect(first?.headers["x-api-key"]).toBeUndefined();
    expect(fake.received.every((r) => r.headers["kaiju-thread-id"] === undefined)).toBe(true);
    expect(fake.received.every((r) => r.headers["kobe-thread-id"] === undefined)).toBe(true);
  });

  it("uses the server's per-user API key upstream and never shows it to the sandbox (KOBE-108)", async () => {
    const apiKey = "sk-live-secret-0123456789";
    server.fetchGrant = () =>
      Promise.resolve({ ok: true, value: { kind: "api_key", apiKey, source: "member" } });
    credentials = createServerCredentials(server);
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "api_key" },
        tool: { name: q.tool, pi_name: "mcp__jira__get_issue" },
        input_sha256: sha(q.arguments),
        reason: "risk_read",
      },
    });
    const res = await app().request(`/v1/mcp/${CONNECTOR}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "kaiju-thread-id": THREAD,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_issue", arguments: { id: 1 } },
      }),
    });
    const text = await res.text();
    expect(fake.received.at(-1)?.headers.authorization).toBe(`Bearer ${apiKey}`);
    // Nothing the sandbox receives (body or headers) carries the key.
    expect(text).not.toContain(apiKey);
    expect([...res.headers.values()].join("\n")).not.toContain(apiKey);
    // The server was asked with the sandbox's own token, so it can only answer for that user.
    expect(JSON.stringify(server.asked)).not.toContain(apiKey);
  });

  it("KOBE-449: calls with the site key and logs which key was used, never the key", async () => {
    const apiKey = "sk-site-secret-0123456789";
    server.fetchGrant = () =>
      Promise.resolve({ ok: true, value: { kind: "api_key", apiKey, source: "site" } });
    credentials = createServerCredentials(server);
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "catalyst", url: fake.url, auth_kind: "api_key" },
        tool: { name: q.tool, pi_name: "mcp__catalyst__get_issue", model_visible: true },
        input_sha256: sha(q.arguments),
        reason: "risk_read",
      },
    });
    const lines: string[] = [];
    const log = pino({ level: "info" }, { write: (line: string) => void lines.push(line) });
    const res = await rpc(
      "tools/call",
      { name: "get_issue", arguments: {} },
      { app: app({ log }) },
    );
    expect(JSON.stringify(res.json)).not.toContain(apiKey);
    expect(fake.received.at(-1)?.headers.authorization).toBe(`Bearer ${apiKey}`);
    const call = lines
      .map((l) => JSON.parse(l) as { msg?: string; outcome?: string; credential?: string })
      .find((l) => l.msg === "mcp tools/call");
    expect(call).toMatchObject({ outcome: "ok", credential: "site" });
    expect(lines.join("")).not.toContain(apiKey);
  });

  it("uses the server's per-user OAuth access token upstream and never shows it to the sandbox (KOBE-109)", async () => {
    const accessToken = "at-secret-0123456789";
    server.fetchGrant = () =>
      Promise.resolve({ ok: true, value: { kind: "oauth", accessToken, source: "member" } });
    credentials = createServerCredentials(server);
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "oauth" },
        tool: { name: q.tool, pi_name: "mcp__jira__get_issue" },
        input_sha256: sha(q.arguments),
        reason: "risk_read",
      },
    });
    const res = await rpc("tools/call", { name: "get_issue", arguments: { id: 1 } });
    expect(fake.received.at(-1)?.headers.authorization).toBe(`Bearer ${accessToken}`);
    expect(JSON.stringify(res.json)).not.toContain(accessToken);
  });

  describe("reactive OAuth refresh (KOBE-778)", () => {
    const allowOauth = (authKind: "oauth" | "api_key" = "oauth") => {
      server.next = (q) => ({
        ok: true,
        value: {
          decision: "allow",
          connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: authKind },
          tool: { name: q.tool, pi_name: "mcp__jira__get_issue", model_visible: true },
          input_sha256: sha(q.arguments),
          reason: "risk_read",
        },
      });
    };
    const grantsAsked: unknown[] = [];
    const grantSignals: (AbortSignal | undefined)[] = [];
    const serve = (first: string, refreshed: string, kind: "oauth" | "api_key" = "oauth") => {
      grantsAsked.length = 0;
      server.fetchGrant = (
        _t: string,
        _c: string,
        options?: { refresh?: "force"; signal?: AbortSignal },
      ) => {
        grantsAsked.push(options?.refresh ?? null);
        grantSignals.push(options?.signal);
        const value = options?.refresh === "force" ? refreshed : first;
        return Promise.resolve<GrantAnswer>({
          ok: true,
          value:
            kind === "oauth"
              ? { kind, accessToken: value, source: "member" }
              : { kind, apiKey: value, source: "member" },
        });
      };
      credentials = createServerCredentials(server);
    };

    it("asks the server once to refresh a refused token, and retries the call once", async () => {
      allowOauth();
      serve("at-revoked-early", "at-fresh");
      fake.options = { acceptBearer: "at-fresh" };
      const res = await rpc("tools/call", { name: "get_issue", arguments: { id: 7 } });
      expect(res.json?.result.isError).not.toBe(true);
      expect(grantsAsked).toEqual([null, "force"]);
      expect(fake.calls()).toHaveLength(1);
      expect(fake.calls()[0]?.headers.authorization).toBe("Bearer at-fresh");
      expect(JSON.stringify(res.json)).not.toContain("at-fresh");
    });

    it("gives up after one retry when the refreshed token is refused too", async () => {
      allowOauth();
      serve("at-1", "at-2");
      fake.options = { acceptBearer: "nobody" };
      const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(res.json?.result.content[0].text).toMatch(/Reconnect it/);
      expect(grantsAsked).toEqual([null, "force"]);
    });

    it("does not retry when the refresh gave back the same token", async () => {
      allowOauth();
      serve("at-same", "at-same");
      fake.options = { acceptBearer: "nobody" };
      await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(grantsAsked).toEqual([null, "force"]);
      expect(fake.received.filter((r) => r.method === "initialize")).toHaveLength(1);
    });

    it("never refreshes on a 403: insufficient permission is not an expired token (review F3)", async () => {
      allowOauth();
      serve("at-narrow-scope", "at-other");
      fake.options = { acceptBearer: "nobody", refuseStatus: 403 };
      const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(grantsAsked).toEqual([null]);
      expect(res.json?.result.content[0].text).toMatch(/permission/);
      expect(res.json?.result.content[0].text).not.toMatch(/Reconnect/);
    });

    it("reports a 403 insufficient_scope for step-up and asks for a reconnect (KOBE-1014)", async () => {
      allowOauth();
      serve("at-narrow-scope", "at-other");
      server.stepUps.length = 0;
      fake.options = {
        acceptBearer: "nobody",
        refuseStatus: 403,
        refuseChallenge: 'Bearer error="insufficient_scope", scope="issues:write issues:read"',
      };
      const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(grantsAsked).toEqual([null]);
      expect(res.json?.result.isError).toBe(true);
      expect(res.json?.result.content[0].text).toMatch(/more permissions.*reconnect/i);
      expect(server.stepUps).toEqual([
        { connectorId: CONNECTOR, source: "member", scope: "issues:write issues:read" },
      ]);
    });

    it("reports no step-up for an API key or a plain 403", async () => {
      server.stepUps.length = 0;
      allowOauth("api_key");
      serve("sk-key-0123456789", "sk-key-0123456789", "api_key");
      fake.options = {
        acceptBearer: "nobody",
        refuseStatus: 403,
        refuseChallenge: 'Bearer error="insufficient_scope", scope="x"',
      };
      await rpc("tools/call", { name: "get_issue", arguments: {} });
      allowOauth();
      serve("at-1", "at-2");
      fake.options = {
        acceptBearer: "nobody",
        refuseStatus: 403,
        refuseChallenge: 'Bearer realm="x"',
      };
      const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(res.json?.result.content[0].text).toMatch(/permission/);
      expect(server.stepUps).toEqual([]);
    });

    it("one deadline covers the grant fetch and the upstream call (review F1)", async () => {
      allowOauth();
      grantSignals.length = 0;
      server.fetchGrant = (_t: string, _c: string, options?: { signal?: AbortSignal }) => {
        grantSignals.push(options?.signal);
        return new Promise<GrantAnswer>((resolve) =>
          setTimeout(
            () =>
              resolve({
                ok: true,
                value: { kind: "oauth", accessToken: "at-slow", source: "member" },
              }),
            250,
          ),
        );
      };
      credentials = createServerCredentials(server);
      fake.options = { delayMs: 250 };
      const res = await rpc(
        "tools/call",
        { name: "get_issue", arguments: {} },
        { app: app({ limits: { upstreamTimeoutMs: 400 } }) },
      );
      // 250 ms for the grant + 250 ms upstream > the 400 ms budget for the whole call.
      expect(res.json?.result.isError).toBe(true);
      expect(res.json?.result.content[0].text).toMatch(/did not answer in time|timed out|time/i);
      expect(grantSignals[0]).toBeInstanceOf(AbortSignal);
    });

    it("never refreshes an API key", async () => {
      allowOauth("api_key");
      serve("sk-old-0123456789", "sk-new-0123456789", "api_key");
      fake.options = { acceptBearer: "sk-new-0123456789" };
      const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
      expect(res.json?.result.content[0].text).toMatch(/Reconnect it/);
      expect(grantsAsked).toEqual([null]);
    });
  });

  it("says not connected when the user has no API key, and runs nothing upstream", async () => {
    credentials = createServerCredentials(server);
    server.next = (q) => ({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: q.connectorId, name: "jira", url: fake.url, auth_kind: "api_key" },
        tool: { name: q.tool, pi_name: "mcp__jira__get_issue" },
        input_sha256: sha(q.arguments),
        reason: "risk_read",
      },
    });
    const res = await rpc("tools/call", { name: "get_issue", arguments: {} });
    expect(res.json?.result.content[0].text).toMatch(/Connect your account for jira/);
    expect(fake.received).toEqual([]);
  });

  it("does not pass the sandbox's session token upstream", async () => {
    const t = token();
    await rpc("tools/call", { name: "get_issue", arguments: {} }, { token: t });
    for (const r of fake.received) expect(JSON.stringify(r.headers)).not.toContain(t);
  });

  it("maps upstream failures to tool errors and passes JSON-RPC errors through", async () => {
    fake.options = { status: 500 };
    expect(
      (await rpc("tools/call", { name: "get_issue", arguments: {} })).json?.result.isError,
    ).toBe(true);
    fake.options = { rpcError: true };
    expect((await rpc("tools/call", { name: "get_issue", arguments: {} })).json?.error).toEqual({
      code: -32010,
      message: "upstream says no",
    });
  });

  it("validates params: a name, object arguments, safe JSON", async () => {
    expect((await rpc("tools/call", {})).json?.error.code).toBe(-32602);
    expect((await rpc("tools/call", { name: "get_issue", arguments: [1] })).json?.error.code).toBe(
      -32602,
    );
    expect(
      (await rpc("tools/call", { name: "get_issue", arguments: { n: 2 ** 60 } })).json?.error.code,
    ).toBe(-32602);
    expect(server.asked).toEqual([]);
  });

  it("omits the thread when the header is not a uuid (the server then denies)", async () => {
    await rpc(
      "tools/call",
      { name: "get_issue", arguments: {} },
      { headers: { "kaiju-thread-id": "nope" } },
    );
    expect(server.asked[0]?.query.threadId).toBeUndefined();
  });

  it("reads the pre-rename Kobe-Thread-Id of an older sandbox image (KOBE-749, one release)", async () => {
    const res = await app().request(`/v1/mcp/${CONNECTOR}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "Kobe-Thread-Id": THREAD,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: { name: "get_issue", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    expect(server.asked[0]?.query.threadId).toBe(THREAD);
  });

  it("caps concurrent calls per sandbox", async () => {
    fake.options = { delayMs: 300 };
    const limited = app({ limits: { callsPerSandbox: 1 } });
    const [a, b] = await Promise.all([
      rpc("tools/call", { name: "get_issue", arguments: {} }, { app: limited }),
      rpc("tools/call", { name: "get_issue", arguments: {} }, { app: limited }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 429]);
  });
});

describe("tracing (KOBE-274)", () => {
  async function traced<T>(fn: (exporter: InMemorySpanExporter) => Promise<T>): Promise<T> {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry(
      {
        enabled: true,
        endpoint: "http://x:4318",
        headers: {},
        captureContent: false,
        serviceName: "t",
      },
      { exporter },
    );
    try {
      return await fn(exporter);
    } finally {
      await telemetry.shutdown();
    }
  }
  const callSpan = (exporter: InMemorySpanExporter) =>
    exporter.getFinishedSpans().find((s) => s.name === "mcp.tools/call");

  it("names the tool from the server's decision, never from the sandbox, and drops the thread header", async () => {
    await traced(async (exporter) => {
      await rpc("tools/call", { name: "get_issue", arguments: { a: "x" } });
      expect(callSpan(exporter)?.attributes["kaiju.tool.name"]).toBe("get_issue");
      expect(callSpan(exporter)?.attributes).not.toHaveProperty("kaiju.thread_id");
    });
    await traced(async (exporter) => {
      server.next = () => ({
        ok: true,
        value: { decision: "deny", code: "unknown_tool", message: "No such tool." },
      });
      await rpc("tools/call", { name: "leak the quarterly numbers", arguments: {} });
      expect(callSpan(exporter)?.attributes["kaiju.tool.name"]).toBe("unknown");
      expect(JSON.stringify(callSpan(exporter)?.attributes)).not.toContain("quarterly");
    });
  });

  it("records the upstream round trip as a child of mcp.tools/call, connector id folded (KOBE-528)", async () => {
    await traced(async (exporter) => {
      await rpc("tools/call", { name: "get_issue", arguments: { a: "x" } });
      const span = exporter.getFinishedSpans().find((s) => s.name === "mcp.upstream");
      const parent = callSpan(exporter);
      expect(span?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
      expect(span?.attributes).toMatchObject({
        "kaiju.upstream.kind": "mcp",
        "kaiju.upstream.method": "tools/call",
        "kaiju.upstream.outcome": "ok",
        "kaiju.upstream.error": false,
      });
      expect(span?.attributes).not.toHaveProperty("kaiju.connector_id");
      expect(JSON.stringify(span?.attributes)).not.toContain("get_issue");
    });
  });

  it("flags an upstream that refuses the credentials (KOBE-528)", async () => {
    fake.options = { status: 401 };
    await traced(async (exporter) => {
      await rpc("tools/call", { name: "get_issue", arguments: {} });
      const span = exporter.getFinishedSpans().find((s) => s.name === "mcp.upstream");
      expect(span?.attributes["kaiju.upstream.outcome"]).toBe("auth_required");
      expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    });
  });

  it("never joins a sandbox's trace (the listener starts a fresh one)", async () => {
    await traced(async (exporter) => {
      const caller = "0af7651916cd43dd8448eb211c80319c";
      await rpc("tools/list", undefined, {
        headers: { traceparent: `00-${caller}-b7ad6b7169203331-01` },
      });
      const spans = exporter.getFinishedSpans();
      expect(spans.length).toBeGreaterThan(0);
      expect(spans.every((s) => s.spanContext().traceId !== caller)).toBe(true);
    });
  });
});

describe("the built-in git connector (KOBE-762)", () => {
  it("is served by the server's git endpoints, never upstream, apart from the Kaiju connector", async () => {
    const git = { connector: GIT_BUILTIN_CONNECTOR_ID };
    expect((await rpc("tools/list", undefined, git)).status).toBe(200);
    const res = await rpc("tools/call", { name: "git_list_connections", arguments: {} }, git);
    expect(res.status).toBe(200);
    expect(server.builtinAsked).toEqual(["list:git", "call:git"]);
    expect(server.asked).toEqual([]);
    expect(fake.received).toEqual([]);
    await rpc("tools/list", undefined, { connector: KAIJU_BUILTIN_CONNECTOR_ID });
    expect(server.builtinAsked.at(-1)).toBe("list:kaiju");
  });
});

describe("the built-in Kaiju connector (KOBE-619)", () => {
  const kaiju = { connector: KAIJU_BUILTIN_CONNECTOR_ID };

  it("lists its tools from the server's Kaiju endpoint, never a connector's pinned list", async () => {
    const res = await rpc("tools/list", undefined, kaiju);
    expect(res.status).toBe(200);
    expect(res.json?.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "team_members_list",
    ]);
    const init = await rpc("initialize", {}, kaiju);
    expect(init.status).toBe(200);
  });

  it("relays the server's decided-and-executed result; nothing goes upstream, no credential", async () => {
    let asked = false;
    credentials = {
      headersFor: () => {
        asked = true;
        return Promise.resolve({ ok: false, code: "unavailable" });
      },
    } as unknown as CredentialResolver;
    const res = await rpc(
      "tools/call",
      {
        name: "team_members_list",
        arguments: { cursor: "MA" },
        _meta: { "kobe.dev/tool_call_id": "call-7" },
      },
      kaiju,
    );
    expect(res.status).toBe(200);
    expect(res.json?.result).toEqual({
      content: [{ type: "text", text: '{"members":[]}' }],
      structuredContent: { members: [] },
    });
    expect(server.kaijuAsked).toEqual([
      {
        token: expect.any(String),
        query: {
          tool: "team_members_list",
          arguments: { cursor: "MA" },
          threadId: THREAD,
          toolCallId: "call-7",
        },
      },
    ]);
    expect(server.asked).toEqual([]);
    expect(fake.received).toEqual([]);
    expect(asked).toBe(false);
  });

  it("turns a denial or a refused execution into a tool error the model sees", async () => {
    server.kaijuAnswer = {
      ok: true,
      value: { outcome: "denied", code: "kaiju_admin_not_allowed", message: "Not for you." },
    };
    const denied = await rpc("tools/call", { name: "team_members_set_role", arguments: {} }, kaiju);
    expect(denied.json?.result).toEqual({
      content: [{ type: "text", text: "Kaiju denied this call: Not for you." }],
      isError: true,
    });
    server.kaijuAnswer = {
      ok: true,
      value: { outcome: "error", code: "changed_since_approval", message: "Changed." },
    };
    const changed = await rpc(
      "tools/call",
      { name: "team_members_set_role", arguments: {} },
      kaiju,
    );
    expect(changed.json?.result.isError).toBe(true);
    expect(changed.json?.result.content[0].text).toContain("changed_since_approval");
  });

  it("fails closed when the server is away or the connector is not available", async () => {
    server.kaijuAnswer = { ok: false, failure: "unavailable" };
    const away = await rpc("tools/call", { name: "team_members_list", arguments: {} }, kaiju);
    expect(away.json?.result.isError).toBe(true);
    server.kaijuTools = { ok: false, failure: "not_available" };
    const listed = await rpc("tools/list", undefined, kaiju);
    expect(listed.status).toBe(403);
  });
});
