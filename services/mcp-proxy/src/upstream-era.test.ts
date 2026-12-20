import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import type { UpstreamPolicy } from "./config.js";
import { SdkUpstream, type SdkUpstreamMode } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient, type UpstreamEra } from "./upstream.js";

/**
 * KOBE-1011 (MCP-1a): the upstream client on the official MCP client SDK 2.5 against real SDK 2.5
 * servers in all three modes, plus a scripted modern server for the error and result types the
 * SDK server does not produce on its own.
 */
const LOCAL = withTestLoopback();
const BEARER = { authorization: "Bearer upstream-token" };

function policyFor(...urls: string[]): UpstreamPolicy {
  return {
    allowInsecureHttp: true,
    allowedPorts: urls.map((u) => Number(new URL(u).port)),
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
}

const servers: Record<SdkUpstreamMode, SdkUpstream> = {
  modern: new SdkUpstream("modern"),
  legacy: new SdkUpstream("legacy"),
  dual: new SdkUpstream("dual"),
};

/** A modern server whose answers a test scripts per JSON-RPC method. */
interface Scripted {
  status: number;
  body: Record<string, unknown>;
  /** Send `body` as one SSE event (default JSON). */
  sse?: boolean;
}
let script: Record<string, (id: unknown) => Scripted> = {};
const scriptedReceived: string[] = [];
let scripted: Server;
let scriptedUrl = "";

const DISCOVER = (id: unknown): Scripted => ({
  status: 200,
  body: {
    jsonrpc: "2.0",
    id,
    result: {
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "scripted", version: "1" } },
    },
  },
});

let client: UpstreamClient;

beforeAll(async () => {
  await Promise.all(Object.values(servers).map((s) => s.start()));
  scripted = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        id?: unknown;
        method?: string;
      };
      const method = body.method ?? "response";
      scriptedReceived.push(method);
      const answer = script[method]?.(body.id) ?? {
        status: 200,
        body: { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "nope" } },
      };
      if (answer.sse) {
        res.writeHead(answer.status, { "content-type": "text/event-stream" });
        res.end(`event: message\ndata: ${JSON.stringify(answer.body)}\n\n`);
        return;
      }
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => scripted.listen(0, "127.0.0.1", resolve));
  scriptedUrl = `http://127.0.0.1:${(scripted.address() as AddressInfo).port}/mcp`;
  client = createUpstreamClient({
    policy: policyFor(...Object.values(servers).map((s) => s.url), scriptedUrl),
    maxResponseBytes: 64 * 1024,
    addresses: LOCAL,
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await client.close();
  await Promise.all(Object.values(servers).map((s) => s.stop()));
  scripted.closeAllConnections();
  await new Promise<void>((resolve) => scripted.close(() => resolve()));
});
beforeEach(() => {
  for (const s of Object.values(servers)) {
    s.received.length = 0;
    delete s.status;
  }
  scriptedReceived.length = 0;
  script = { "server/discover": DISCOVER };
});

const call = (url: string, overrides: Partial<Parameters<UpstreamClient["callTool"]>[0]> = {}) =>
  client.callTool({
    url,
    headers: BEARER,
    tool: "echo",
    arguments: { id: 7 },
    signal: AbortSignal.timeout(5_000),
    ...overrides,
  });

const ECHOED = { content: [{ type: "text", text: 'echo:{"id":7}' }] };

describe("modern era (2026-07-28)", () => {
  it("calls a modern-only server with the per-request envelope and headers, no session", async () => {
    const eras: UpstreamEra[] = [];
    const s = servers.modern;
    const res = await call(s.url, { onEra: (e) => eras.push(e) });
    expect(res).toMatchObject({ ok: true, result: ECHOED });
    expect(s.methods()).toEqual(["server/discover", "tools/call"]);
    const toolCall = s.received[1];
    expect(toolCall?.headers["mcp-protocol-version"]).toBe("2026-07-28");
    expect(toolCall?.headers["mcp-method"]).toBe("tools/call");
    expect(toolCall?.headers["mcp-name"]).toBe("echo");
    expect(toolCall?.headers["mcp-session-id"]).toBeUndefined();
    const params = toolCall?.body?.params as Record<string, unknown>;
    expect(params.name).toBe("echo");
    expect(params.arguments).toEqual({ id: 7 });
    expect(params._meta).toMatchObject({
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "kaiju-mcp-proxy" },
      "io.modelcontextprotocol/clientCapabilities": {},
    });
    expect(s.received.every((r) => r.headers.authorization === BEARER.authorization)).toBe(true);
    expect(s.received.map((r) => r.httpMethod)).toEqual(["POST", "POST"]);
    expect(eras).toEqual([expect.objectContaining({ kind: "modern", version: "2026-07-28" })]);
  });

  it("prefers the modern era on a dual-era server", async () => {
    const s = servers.dual;
    expect(await call(s.url)).toMatchObject({ ok: true, result: ECHOED });
    expect(s.methods()).toEqual(["server/discover", "tools/call"]);
  });

  it("lists a modern server's tools for the pinning probe", async () => {
    const s = servers.modern;
    const res = await client.listTools({
      url: s.url,
      headers: BEARER,
      signal: AbortSignal.timeout(5_000),
    });
    expect(res.ok).toBe(true);
    const tools = (res.ok ? res.result.tools : []) as {
      name: string;
      inputSchema: { properties?: Record<string, Record<string, unknown>> };
    }[];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "confirm",
      "echo",
      "regional",
      "sign",
      "slow",
    ]);
    // The live x-mcp-header declaration reaches the server's pin check as listed (KOBE-1013).
    const regional = tools.find((t) => t.name === "regional");
    expect(regional?.inputSchema.properties?.region?.["x-mcp-header"]).toBe("Region");
    expect(s.methods()).toEqual(["server/discover", "tools/list"]);
    expect(s.received[1]?.headers["mcp-method"]).toBe("tools/list");
  });

  it("declares no elicitation, so an SDK server asking for input refuses with -32021", async () => {
    const res = await call(servers.modern.url, { tool: "confirm", arguments: {} });
    expect(res).toEqual({ ok: false, failure: "missing_capability" });
    expect(servers.modern.methods().filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it("refuses an input_required answer it did not declare support for", async () => {
    script["tools/call"] = (id) => ({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "input_required",
          inputRequests: {
            ok: {
              method: "elicitation/create",
              params: { message: "Sure?", requestedSchema: { type: "object", properties: {} } },
            },
          },
          requestState: "opaque",
        },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "unsupported_result" });
    expect(scriptedReceived.filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it("refuses a task answer it did not declare support for", async () => {
    script["tools/call"] = (id) => ({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "task",
          task: { taskId: "t1", status: "working", createdAt: "2026-12-15T00:00:00Z", ttl: 1000 },
        },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "unsupported_result" });
  });

  it("names -32020 (header mismatch) and -32021 (missing capability) on a call", async () => {
    script["tools/call"] = (id) => ({
      status: 400,
      body: { jsonrpc: "2.0", id, error: { code: -32020, message: "header mismatch" } },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "header_mismatch" });
    script["tools/call"] = (id) => ({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32021,
          message: "needs elicitation",
          data: { requiredCapabilities: { elicitation: {} } },
        },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "missing_capability" });
  });

  it("names -32022 on a call without a prior era (no retry)", async () => {
    script["tools/call"] = (id) => ({
      status: 400,
      body: {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32022,
          message: "unsupported",
          data: { supported: ["2027-01-01"], requested: "2026-07-28" },
        },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "unsupported_version" });
    expect(scriptedReceived.filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it("refuses a server that offers only versions it does not speak", async () => {
    script["server/discover"] = (id) => ({
      status: 400,
      body: {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32022,
          message: "unsupported",
          data: { supported: ["2027-01-01"], requested: "2026-07-28" },
        },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "unsupported_version" });
    expect(scriptedReceived).not.toContain("tools/call");
  });

  it("fails at once when an SSE answer ends without the response (no wait for the deadline)", async () => {
    script["tools/call"] = () => ({
      status: 200,
      sse: true,
      body: { jsonrpc: "2.0", method: "notifications/progress", params: {} },
    });
    const started = Date.now();
    expect(await call(scriptedUrl, { signal: AbortSignal.timeout(4_000) })).toEqual({
      ok: false,
      failure: "protocol_error",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("fails at once when a JSON answer is not the response to the request", async () => {
    script["tools/call"] = () => ({
      status: 200,
      body: { jsonrpc: "2.0", id: "someone-else", result: { content: [] } },
    });
    expect(await call(scriptedUrl, { signal: AbortSignal.timeout(4_000) })).toEqual({
      ok: false,
      failure: "protocol_error",
    });
  });

  it("caps a modern answer's size", async () => {
    script["tools/call"] = (id) => ({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "x".repeat(100 * 1024) }] },
      },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: false, failure: "too_large" });
  });
});

describe("Mcp-Param headers (KOBE-1013)", () => {
  const regional = (url: string, paramHeaders?: Record<string, string>) =>
    call(url, {
      tool: "regional",
      arguments: { region: "eu-west-1" },
      ...(paramHeaders === undefined ? {} : { paramHeaders }),
    });

  it("sends them on a modern tools/call, and the SDK server checks them against the body", async () => {
    const s = servers.modern;
    const res = await regional(s.url, { "Mcp-Param-Region": "eu-west-1" });
    expect(res).toMatchObject({
      ok: true,
      result: { content: [{ type: "text", text: "region:eu-west-1" }] },
    });
    const toolCall = s.received.at(-1);
    expect(toolCall?.headers["mcp-param-region"]).toBe("eu-west-1");
    // Only on the tools/call, never on server/discover.
    expect(s.received[0]?.headers["mcp-param-region"]).toBeUndefined();
  });

  it("a server finding a header that disagrees with the body answers header_mismatch", async () => {
    const res = await regional(servers.modern.url, { "Mcp-Param-Region": "us-east-1" });
    expect(res).toEqual({ ok: false, failure: "header_mismatch" });
  });

  it("never sends them to a legacy (2025-era) server", async () => {
    const s = servers.legacy;
    const res = await regional(s.url, { "Mcp-Param-Region": "eu-west-1" });
    expect(res).toMatchObject({ ok: true });
    expect(s.received.some((r) => r.headers["mcp-param-region"] !== undefined)).toBe(false);
  });
});

describe("legacy era (2025-11-25) fallback", () => {
  it("falls back to initialize on a legacy-only server", async () => {
    const eras: UpstreamEra[] = [];
    const s = servers.legacy;
    expect(await call(s.url, { onEra: (e) => eras.push(e) })).toMatchObject({
      ok: true,
      result: ECHOED,
    });
    expect(s.methods()).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    const toolCall = s.received.at(-1);
    expect(toolCall?.headers["mcp-protocol-version"]).toBe("2025-11-25");
    expect(toolCall?.headers["mcp-method"]).toBeUndefined();
    expect(s.received.every((r) => r.httpMethod === "POST")).toBe(true);
    expect(eras).toEqual([{ kind: "legacy", version: "2025-11-25" }]);
  });

  it("falls back to legacy when -32022 names only 2025-era versions", async () => {
    script["server/discover"] = (id) => ({
      status: 400,
      body: {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32022,
          message: "unsupported",
          data: { supported: ["2025-11-25"], requested: "2026-07-28" },
        },
      },
    });
    script.initialize = (id) => ({
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "scripted", version: "1" },
        },
      },
    });
    script["notifications/initialized"] = () => ({ status: 202, body: {} });
    script["tools/call"] = (id) => ({
      status: 200,
      body: { jsonrpc: "2.0", id, result: { content: [] } },
    });
    expect(await call(scriptedUrl)).toEqual({ ok: true, result: { content: [] } });
    expect(scriptedReceived).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
  });

  it("uses a legacy era hint without probing, and re-probes when it is stale", async () => {
    const legacy = servers.legacy;
    expect(await call(legacy.url, { era: { kind: "legacy" } })).toMatchObject({ ok: true });
    expect(legacy.methods()[0]).toBe("initialize");
    // A server that went modern-only refuses initialize: the call re-negotiates once.
    const modern = servers.modern;
    expect(await call(modern.url, { era: { kind: "legacy" } })).toMatchObject({
      ok: true,
      result: ECHOED,
    });
    expect(modern.methods()).toEqual(["initialize", "server/discover", "tools/call"]);
  });
});

describe("stored era (KOBE-1012)", () => {
  it("calls a modern server from a stored modern era with one request, no discovery", async () => {
    const eras: UpstreamEra[] = [];
    const s = servers.modern;
    await call(s.url, { onEra: (e) => eras.push(e) });
    const first = eras[0];
    if (first?.kind !== "modern") throw new Error("expected a modern era");
    s.received.length = 0;
    const res = await call(s.url, { era: { kind: "modern", discover: first.discover } });
    expect(res).toMatchObject({ ok: true, result: ECHOED });
    expect(s.methods()).toEqual(["tools/call"]);
  });
});

describe("auth walls never decide the era", () => {
  it.each([401, 403] as const)("reports %i at the probe as auth_required", async (status) => {
    const s = servers.dual;
    s.status = status;
    expect(await call(s.url)).toEqual({ ok: false, failure: "auth_required", authStatus: status });
    expect(s.methods()).toEqual(["server/discover"]);
  });

  it("reports a 5xx at the probe as http_error without falling back", async () => {
    const s = servers.dual;
    s.status = 503;
    expect(await call(s.url)).toEqual({ ok: false, failure: "http_error" });
    expect(s.methods()).toEqual(["server/discover"]);
  });
});

describe("legacy verdict cache (per proxy pod)", () => {
  it("skips the probe for a server it found legacy, until the verdict expires", async () => {
    const cached = createUpstreamClient({
      policy: policyFor(servers.legacy.url),
      maxResponseBytes: 64 * 1024,
      addresses: LOCAL,
    });
    const s = servers.legacy;
    const once = () =>
      cached.callTool({
        url: s.url,
        headers: {},
        tool: "echo",
        arguments: {},
        signal: AbortSignal.timeout(5_000),
      });
    expect((await once()).ok).toBe(true);
    expect((await once()).ok).toBe(true);
    expect(s.methods().filter((m) => m === "server/discover")).toHaveLength(1);
    expect(s.methods().filter((m) => m === "initialize")).toHaveLength(2);
    await cached.close();
  });

  it("does not use the memory for a fresh negotiation (the pinning probe, KOBE-1012)", async () => {
    const cached = createUpstreamClient({
      policy: policyFor(servers.legacy.url),
      maxResponseBytes: 64 * 1024,
      addresses: LOCAL,
    });
    const s = servers.legacy;
    const base = { url: s.url, headers: {}, signal: AbortSignal.timeout(5_000) };
    expect((await cached.listTools(base)).ok).toBe(true);
    s.received.length = 0;
    const eras: UpstreamEra[] = [];
    expect((await cached.listTools({ ...base, fresh: true, onEra: (e) => eras.push(e) })).ok).toBe(
      true,
    );
    expect(s.methods()[0]).toBe("server/discover");
    expect(eras).toEqual([{ kind: "legacy", version: "2025-11-25" }]);
    await cached.close();
  });
});
