import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { SpanStatusCode } from "@kaiju/telemetry";
import { isChildOf, spanNamed, traced } from "./testing/traced.js";
import { createApp, createInternalApp } from "./app.js";
import { appCallRoutes } from "./app-calls.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import type { RegisteredEndpoint } from "./registered-url.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

const KEY = "k".repeat(40);
const CONNECTOR = "11111111-1111-4111-8111-111111111111";
const fake = new FakeUpstream();
let upstream: UpstreamClient;

beforeAll(async () => {
  await fake.start();
  upstream = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [Number(new URL(fake.url).port)],
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 64 * 1024,
    addresses: withTestLoopback(),
  });
});
afterAll(async () => {
  await upstream.close();
  await fake.stop();
});
beforeEach(() => {
  fake.options = {};
  fake.received.length = 0;
  registered = (id) => Promise.resolve(id === CONNECTOR ? fake.url : undefined);
  mismatches.length = 0;
});

/** The registry as the server answers it (KOBE-693): this connector is the fake upstream. */
let registered: (id: string) => Promise<string | RegisteredEndpoint | undefined>;
const mismatches: string[] = [];
const deps = () => ({
  internalKey: KEY,
  upstream,
  timeoutMs: 5_000,
  registeredUrl: (id: string) => registered(id),
  reportProtocolMismatch: (id: string) => mismatches.push(id),
});
const routes = () => appCallRoutes(deps());
const post = (body: unknown, auth = `Bearer ${KEY}`) =>
  routes().request("/", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify(body),
  });
const call = (extra: Record<string, unknown> = {}) => ({
  connector_id: CONNECTOR,
  url: fake.url,
  tool: "preview_table",
  arguments: { table: "t" },
  ...extra,
});

describe("app calls from the connector's stored protocol (KOBE-1012)", () => {
  const withProtocol = (protocol: RegisteredEndpoint["protocol"]) => {
    registered = (id) =>
      Promise.resolve(
        id === CONNECTOR ? { url: fake.url, ...(protocol ? { protocol } : {}) } : undefined,
      );
  };

  it("starts a legacy session without the discovery probe when the record matches", async () => {
    withProtocol({ era: "legacy", version: "2025-11-25" });
    const res = await post(call());
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    expect(fake.received.map((r) => r.method)).not.toContain("server/discover");
    expect(mismatches).toEqual([]);
  });

  it("asks for a re-probe when the server negotiates another version than stored", async () => {
    withProtocol({ era: "legacy", version: "2025-03-26" });
    const res = await post(call());
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    expect(mismatches).toEqual([CONNECTOR]);
  });
});

describe("POST /internal/v1/app-calls (KOBE-436)", () => {
  it("calls the upstream tool with the member's key and returns the result, never the key", async () => {
    const res = await post(call({ api_key: "sk-member-0123456789" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, result: { content: [{ type: "text" }] } });
    expect(JSON.stringify(body)).not.toContain("sk-member");
    expect(fake.calls()[0]?.headers.authorization).toBe("Bearer sk-member-0123456789");
    expect(fake.calls()[0]?.message.params).toEqual({
      name: "preview_table",
      arguments: { table: "t" },
    });
  });

  it("sends an OAuth access token as a bearer, and nothing for a none connector", async () => {
    await post(call({ access_token: "at-0123" }));
    expect(fake.calls().at(-1)?.headers.authorization).toBe("Bearer at-0123");
    await post(call());
    expect(fake.calls().at(-1)?.headers.authorization).toBeUndefined();
  });

  it("reports upstream failures as data", async () => {
    fake.options = { rpcError: true };
    expect(await (await post(call())).json()).toMatchObject({
      ok: false,
      failure: "rpc_error",
      code: -32010,
    });
    fake.options = { status: 401 };
    expect(await (await post(call())).json()).toEqual({ ok: false, failure: "auth_required" });
  });

  it("refuses without the internal key, bad bodies, both credentials and big bodies", async () => {
    expect((await post(call(), "Bearer sandbox-token")).status).toBe(401);
    expect((await post({ ...call(), extra: 1 })).status).toBe(400);
    expect((await post(call({ tool: "has space" }))).status).toBe(400);
    expect((await post(call({ api_key: "a", access_token: "b" }))).status).toBe(400);
    expect((await post(call({ arguments: { x: "y".repeat(100 * 1024) } }))).status).toBe(413);
    expect(fake.received).toHaveLength(0);
  });

  it("calls only the connector's registered URL (KOBE-693)", async () => {
    const other = await post(call({ url: "http://127.0.0.2:1/mcp" }));
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ code: "url_not_registered" });
    const unknown = await post(call({ connector_id: "22222222-2222-4222-8222-222222222222" }));
    expect(unknown.status).toBe(403);
    registered = () => Promise.reject(new Error("server down"));
    expect((await post(call())).status).toBe(503);
    expect(fake.received).toHaveLength(0);
  });

  it("is mounted only on the internal listener, and only when its deps are given", async () => {
    const res = await createInternalApp().request("/internal/v1/app-calls", { method: "POST" });
    expect(res.status).toBe(404);
    // The sandbox-facing listener never serves it (KOBE-693 ac-1).
    const sandboxFacing = await createApp().request("/internal/v1/app-calls", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(call()),
    });
    expect(sandboxFacing.status).toBe(404);
    expect(fake.received).toHaveLength(0);
  });
});

describe("upstream span (KOBE-527)", () => {
  const postTraced = (body: unknown) =>
    createInternalApp(undefined, deps()).request("/internal/v1/app-calls", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body),
    });

  it("records the app backend's round trip as a child of the route span, kind app", async () => {
    await traced(async (exporter) => {
      expect((await postTraced(call({ api_key: "sk-member-0123456789" }))).status).toBe(200);
      const route = spanNamed(exporter, "POST /internal/v1/app-calls");
      const span = spanNamed(exporter, "mcp.upstream");
      expect(isChildOf(span, route)).toBe(true);
      expect(span?.attributes).toMatchObject({
        "kaiju.upstream.kind": "app",
        "kaiju.upstream.method": "tools/call",
        "kaiju.upstream.outcome": "ok",
        "kaiju.upstream.error": false,
      });
      const text = JSON.stringify(span?.attributes);
      expect(text).not.toContain(CONNECTOR);
      expect(text).not.toContain("preview_table");
      expect(text).not.toContain("sk-member");
    });
  });

  it("flags an upstream JSON-RPC error", async () => {
    fake.options = { rpcError: true };
    await traced(async (exporter) => {
      await postTraced(call());
      const span = spanNamed(exporter, "mcp.upstream");
      expect(span?.attributes["kaiju.upstream.outcome"]).toBe("rpc_error");
      expect(span?.attributes["kaiju.upstream.error"]).toBe(true);
      expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    });
  });
});

describe("app calls with Mcp-Param headers (KOBE-1013)", () => {
  const HEADERS = [{ argument: ["table"], name: "Table" }];

  it("builds them from the call's own arguments and hands them to the upstream session", async () => {
    const seen: Parameters<UpstreamClient["callTool"]>[0][] = [];
    const real = upstream.callTool.bind(upstream);
    upstream.callTool = (c) => {
      seen.push(c);
      return real(c);
    };
    try {
      const res = await post(call({ param_headers: HEADERS }));
      expect(res.status).toBe(200);
      expect(seen[0]?.paramHeaders).toEqual({ "Mcp-Param-Table": "t" });
    } finally {
      upstream.callTool = real;
    }
  });

  it("refuses invalid declarations and values too large for headers, calling nothing", async () => {
    for (const name of ["Cookie", "A B", "X\nY"]) {
      const res = await post(call({ param_headers: [{ argument: ["table"], name }] }));
      expect(res.status, name).toBe(400);
    }
    const big = await post(
      call({ param_headers: HEADERS, arguments: { table: "t".repeat(9000) } }),
    );
    expect(await big.json()).toEqual({ ok: false, failure: "param_headers_too_large" });
    expect(fake.received).toHaveLength(0);
  });
});
