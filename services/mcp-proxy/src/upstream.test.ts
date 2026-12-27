import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import type { UpstreamPolicy } from "./config.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

const LOCAL_HTTP: UpstreamPolicy = {
  allowInsecureHttp: true,
  allowedPorts: [],
  allowedInternalCidrs: [],
  deniedCidrs: [],
};
/** The fake upstream listens on loopback, which no policy may allow (KOBE-694). */
const LOCAL = withTestLoopback();

const fake = new FakeUpstream();
let client: UpstreamClient;
let policy: UpstreamPolicy;

beforeAll(async () => {
  await fake.start();
  policy = { ...LOCAL_HTTP, allowedPorts: [Number(new URL(fake.url).port)] };
  // Every session probes afresh (KOBE-1011): the legacy verdict memory has its own tests.
  client = createUpstreamClient({
    policy,
    maxResponseBytes: 64 * 1024,
    addresses: LOCAL,
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await client.close();
  await fake.stop();
});
beforeEach(() => {
  fake.received.length = 0;
  fake.deletes.length = 0;
  fake.options = {};
});

const call = (overrides: Partial<Parameters<UpstreamClient["callTool"]>[0]> = {}) =>
  client.callTool({
    url: fake.url,
    headers: {},
    tool: "get_issue",
    arguments: { id: 7 },
    signal: AbortSignal.timeout(5_000),
    ...overrides,
  });

describe("upstream MCP client (Streamable HTTP)", () => {
  it("initializes, sends initialized, calls the tool with exactly the arguments", async () => {
    expect(await call()).toEqual({
      ok: true,
      result: { content: [{ type: "text", text: 'get_issue:{"id":7}' }] },
    });
    expect(fake.received.map((r) => r.method)).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    const [, init, , toolCall] = fake.received;
    expect(init?.message.params).toMatchObject({
      protocolVersion: "2025-11-25",
      clientInfo: { name: "kaiju-mcp-proxy" },
    });
    expect(init?.headers.accept).toBe("application/json, text/event-stream");
    expect(toolCall?.headers["mcp-protocol-version"]).toBe("2025-11-25");
    expect(toolCall?.message.params).toEqual({ name: "get_issue", arguments: { id: 7 } });
  });

  it("reads SSE answers, skipping server notifications", async () => {
    fake.options = { sse: true };
    expect(await call()).toMatchObject({ ok: true, result: { content: [{ type: "text" }] } });
  });

  it("keeps the session id and ends the session afterwards", async () => {
    fake.options = { session: true };
    expect((await call()).ok).toBe(true);
    // After server/discover (KOBE-1011) and initialize, every request carries the session.
    expect(fake.received.slice(2).every((r) => r.headers["mcp-session-id"] === "sess-1")).toBe(
      true,
    );
    await expect.poll(() => fake.deletes).toEqual(["sess-1"]);
  });

  it("bounds best-effort session DELETEs (review L5)", async () => {
    fake.options = { session: true };
    const bounded = createUpstreamClient({
      policy,
      addresses: LOCAL,
      maxResponseBytes: 64 * 1024,
      maxPendingDeletes: 0,
    });
    expect((await bounded.callTool({ ...base(), url: fake.url })).ok).toBe(true);
    expect(bounded.pendingDeletes).toBe(0);
    // Sentinel: a call through an unbounded client, started after, sends its DELETE; the bounded
    // client's (dropped) one would have been sent first.
    expect((await client.callTool({ ...base(), url: fake.url })).ok).toBe(true);
    await expect.poll(() => fake.deletes.length > 0 && client.pendingDeletes === 0).toBe(true);
    expect(fake.deletes).toEqual(["sess-1"]);
    await bounded.close();
  });

  it("sends credential headers given to it (and only those)", async () => {
    await call({ headers: { authorization: "Bearer upstream-token" } });
    expect(fake.received.every((r) => r.headers.authorization === "Bearer upstream-token")).toBe(
      true,
    );
  });

  it("passes a JSON-RPC error of tools/call through", async () => {
    fake.options = { rpcError: true };
    expect(await call()).toEqual({
      ok: false,
      failure: "rpc_error",
      code: -32010,
      message: "upstream says no",
    });
  });

  it("refuses answers over the size cap", async () => {
    fake.options = { padding: 100 * 1024 };
    expect(await call()).toEqual({ ok: false, failure: "too_large" });
    fake.options = { padding: 100 * 1024, sse: true };
    expect(await call()).toEqual({ ok: false, failure: "too_large" });
  });

  it("gives up at the deadline", async () => {
    fake.options = { delayMs: 2_000 };
    expect(await call({ signal: AbortSignal.timeout(200) })).toEqual({
      ok: false,
      failure: "timeout",
    });
  });

  it("reports refused credentials as auth_required and other statuses as http_error", async () => {
    fake.options = { status: 401 };
    expect(await call()).toEqual({ ok: false, failure: "auth_required", authStatus: 401 });
    // A 403 is told apart (review F3): insufficient permission, not a refused token.
    fake.options = { status: 403 };
    expect(await call()).toEqual({ ok: false, failure: "auth_required", authStatus: 403 });
    fake.options = { status: 500 };
    expect(await call()).toEqual({ ok: false, failure: "http_error" });
  });

  it("refuses a server that negotiates an unknown protocol version", async () => {
    fake.options = { protocolVersion: "1999-01-01" };
    expect(await call()).toEqual({ ok: false, failure: "protocol_error" });
    expect(fake.calls()).toEqual([]);
  });

  it("never follows redirects", async () => {
    fake.options = { redirectTo: "http://169.254.169.254/latest/meta-data" };
    expect((await call()).ok).toBe(false);
    expect(fake.received).toHaveLength(1);
  });
});

describe("listTools (pinning probe)", () => {
  const list = () =>
    client.listTools({ url: fake.url, headers: {}, signal: AbortSignal.timeout(5_000) });
  const tools = [1, 2, 3].map((n) => ({ name: `t${n}`, description: "d", inputSchema: {} }));

  it("follows pagination and returns every tool", async () => {
    fake.options = { tools, pageSize: 2 };
    expect(await list()).toEqual({ ok: true, result: { tools } });
    expect(fake.received.map((r) => r.method)).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/list",
    ]);
  });

  it("reports an upstream refusal as auth_required", async () => {
    fake.options = { status: 401 };
    expect(await list()).toEqual({ ok: false, failure: "auth_required", authStatus: 401 });
  });

  it("refuses a URL the policy does not allow", async () => {
    const res = await client.listTools({
      url: "http://10.0.0.5/mcp",
      headers: {},
      signal: AbortSignal.timeout(5_000),
    });
    expect(res).toEqual({ ok: false, failure: "url_not_allowed" });
  });
});

describe("where the client may connect", () => {
  it("refuses plain http unless allowed, other ports, and credentials in the URL", async () => {
    const strict = createUpstreamClient({
      policy: { ...policy, allowInsecureHttp: false },
      addresses: LOCAL,
      maxResponseBytes: 1024,
    });
    expect(await strict.callTool({ ...base(), url: fake.url })).toEqual({
      ok: false,
      failure: "url_not_allowed",
    });
    await strict.close();
    expect(await call({ url: fake.url.replace(/:\d+\//, ":1/") })).toEqual({
      ok: false,
      failure: "url_not_allowed",
    });
    expect(await call({ url: fake.url.replace("http://", "http://u:p@") })).toEqual({
      ok: false,
      failure: "url_not_allowed",
    });
    expect(fake.received).toEqual([]);
  });

  it("refuses internal addresses unless an operator allowed them (literal and resolved)", async () => {
    const closed = createUpstreamClient({
      policy: { ...policy, allowedInternalCidrs: [] },
      maxResponseBytes: 1024,
      resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
    });
    expect(await closed.callTool({ ...base(), url: fake.url })).toEqual({
      ok: false,
      failure: "url_not_allowed",
    });
    const named = fake.url.replace("127.0.0.1", "mcp.example.test");
    expect(await closed.callTool({ ...base(), url: named })).toEqual({
      ok: false,
      failure: "forbidden_address",
    });
    await closed.close();
    expect(fake.received).toEqual([]);
  });

  it("refuses loopback even when an operator lists it (KOBE-694)", async () => {
    const listed = createUpstreamClient({
      policy: { ...policy, allowedInternalCidrs: ["127.0.0.0/8"] },
      maxResponseBytes: 1024,
      resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
    });
    expect(await listed.callTool({ ...base(), url: fake.url })).toEqual({
      ok: false,
      failure: "url_not_allowed",
    });
    const named = fake.url.replace("127.0.0.1", "mcp.example.test");
    expect(await listed.callTool({ ...base(), url: named })).toEqual({
      ok: false,
      failure: "forbidden_address",
    });
    await listed.close();
    expect(fake.received).toEqual([]);
  });

  it("refuses a name when any of its addresses is internal (rebinding)", async () => {
    const mixed = createUpstreamClient({
      policy: { ...policy, allowedInternalCidrs: [] },
      maxResponseBytes: 1024,
      resolve: () =>
        Promise.resolve([
          { address: "93.184.215.14", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ]),
    });
    expect(
      await mixed.callTool({ ...base(), url: fake.url.replace("127.0.0.1", "mixed.example.test") }),
    ).toEqual({ ok: false, failure: "forbidden_address" });
    await mixed.close();
  });

  it("connects to the checked address of an allowed name", async () => {
    const resolving = createUpstreamClient({
      policy,
      addresses: LOCAL,
      maxResponseBytes: 64 * 1024,
      resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
    });
    const res = await resolving.callTool({
      ...base(),
      url: fake.url.replace("127.0.0.1", "mcp.example.test"),
    });
    expect(res.ok).toBe(true);
    await resolving.close();
  });
});

function base() {
  return {
    headers: {},
    tool: "get_issue",
    arguments: {},
    signal: AbortSignal.timeout(5_000),
  };
}
