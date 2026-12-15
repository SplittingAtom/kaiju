import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { SpanKind, SpanStatusCode } from "@kaiju/telemetry";
import { isChildOf, spanNamed, traced } from "./testing/traced.js";
import { createApp, createInternalApp } from "./app.js";
import type { UpstreamPolicy } from "./config.js";
import { probeFailure, probeRoutes } from "./probe.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

const KEY = "k".repeat(40);
const CONNECTOR = "11111111-1111-4111-8111-111111111111";
/** What the fake upstream (2025-11-25, no server/discover) negotiates (KOBE-1012). */
const LEGACY = { era: "legacy", version: "2025-11-25" };
const fake = new FakeUpstream();
let upstream: UpstreamClient;

beforeAll(async () => {
  await fake.start();
  const policy: UpstreamPolicy = {
    allowInsecureHttp: true,
    allowedPorts: [Number(new URL(fake.url).port)],
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
  upstream = createUpstreamClient({
    policy,
    maxResponseBytes: 64 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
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
});

/** The registry as the server answers it (KOBE-693): this connector is the fake upstream. */
let registered: (id: string) => Promise<string | undefined>;
const deps = () => ({
  internalKey: KEY,
  upstream,
  timeoutMs: 5_000,
  maxRequestBytes: 4096,
  registeredUrl: (id: string) => registered(id),
});
const probe = () => probeRoutes(deps());
const post = (body: unknown, auth: string | undefined = `Bearer ${KEY}`) =>
  probe().request("/", {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify(body),
  });

describe("POST /internal/v1/probe", () => {
  it("returns the live tools/list for the server", async () => {
    const tools = [{ name: "a", description: "d", inputSchema: { type: "object" } }];
    fake.options = { tools };
    const res = await post({ connector_id: CONNECTOR, url: fake.url });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, tools, protocol: LEGACY });
  });

  it("reports the protocol the session negotiated, found afresh every time (KOBE-1012)", async () => {
    fake.options = { tools: [], protocolVersion: "2025-06-18" };
    const res = await post({ connector_id: CONNECTOR, url: fake.url });
    expect(await res.json()).toEqual({
      ok: true,
      tools: [],
      protocol: { era: "legacy", version: "2025-06-18" },
    });
    // The modern probe comes first: a stored or remembered era never decides a pin.
    expect(fake.received[0]?.method).toBe("server/discover");
  });

  it("lists with the user's API key as a bearer token when the server sends one (KOBE-108)", async () => {
    fake.options = { tools: [] };
    await post({ connector_id: CONNECTOR, url: fake.url, api_key: "sk-live-0123456789" });
    expect(fake.received.at(-1)?.headers.authorization).toBe("Bearer sk-live-0123456789");
    fake.received.length = 0;
    await post({ connector_id: CONNECTOR, url: fake.url });
    expect(fake.received.at(-1)?.headers.authorization).toBeUndefined();
  });

  it("lists with a site admin's OAuth access token as a bearer token (KOBE-784)", async () => {
    fake.options = { tools: [] };
    await post({ connector_id: CONNECTOR, url: fake.url, access_token: "at-admin-0123456789" });
    expect(fake.received.at(-1)?.headers.authorization).toBe("Bearer at-admin-0123456789");
    fake.received.length = 0;
    // Never both.
    expect(
      (
        await post({
          connector_id: CONNECTOR,
          url: fake.url,
          api_key: "sk-live-0123456789",
          access_token: "at-admin-0123456789",
        })
      ).status,
    ).toBe(400);
    expect(fake.received).toHaveLength(0);
  });

  it("refuses an api_key that is not a plain header value", async () => {
    expect(
      (await post({ connector_id: CONNECTOR, url: fake.url, api_key: "has space" })).status,
    ).toBe(400);
    expect(fake.received).toHaveLength(0);
  });

  it("reports an upstream failure as data", async () => {
    fake.options = { status: 401 };
    expect(await (await post({ connector_id: CONNECTOR, url: fake.url })).json()).toEqual({
      ok: false,
      failure: "auth_required",
    });
  });

  it("answers 401 without the internal key, and a sandbox token is not a key", async () => {
    expect((await post({ connector_id: CONNECTOR, url: fake.url }, "")).status).toBe(401);
    expect((await post({ connector_id: CONNECTOR, url: fake.url }, "Bearer wrong")).status).toBe(
      401,
    );
    expect(fake.received).toHaveLength(0);
  });

  it("rejects unknown fields and bad bodies", async () => {
    expect(
      (await post({ connector_id: CONNECTOR, url: fake.url, headers: { authorization: "x" } }))
        .status,
    ).toBe(400);
    expect((await post({})).status).toBe(400);
    // The connector is named (KOBE-693).
    expect((await post({ url: fake.url })).status).toBe(400);
  });

  it("adds the ui:// templates the tools name when asked (KOBE-433)", async () => {
    const tools = [{ name: "open", inputSchema: {}, _meta: { ui: { resourceUri: "ui://c/app" } } }];
    fake.options = {
      tools,
      resources: [{ uri: "ui://c/app", mimeType: "text/html;profile=mcp-app", text: "<p/>" }],
    };
    expect(
      await (await post({ connector_id: CONNECTOR, url: fake.url, ui_resources: true })).json(),
    ).toEqual({
      ok: true,
      tools,
      ui_resources: [
        { uri: "ui://c/app", mimeType: "text/html;profile=mcp-app", text: "<p/>", meta: {} },
      ],
      protocol: LEGACY,
    });
    fake.received.length = 0;
    expect(await (await post({ connector_id: CONNECTOR, url: fake.url })).json()).toEqual({
      ok: true,
      tools,
      protocol: LEGACY,
    });
    expect(fake.received.map((r) => r.method)).not.toContain("resources/read");
    expect(
      (await post({ connector_id: CONNECTOR, url: fake.url, ui_resources: ["ui://c/app"] })).status,
    ).toBe(400);
    // A failing resources/list skips only the template part (review MEDIUM-3).
    fake.options = { ...fake.options, listErrorCode: -32603 };
    expect(
      await (await post({ connector_id: CONNECTOR, url: fake.url, ui_resources: true })).json(),
    ).toEqual({
      ok: true,
      tools,
      ui_resources_skipped: "rpc_error",
      protocol: LEGACY,
    });
  });

  it("probes only the connector's registered URL (KOBE-693)", async () => {
    fake.options = { tools: [] };
    const other = await post({ connector_id: CONNECTOR, url: "http://127.0.0.2:1/mcp" });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ code: "url_not_registered" });
    const unknown = await post({
      connector_id: "22222222-2222-4222-8222-222222222222",
      url: fake.url,
    });
    expect(unknown.status).toBe(403);
    registered = () => Promise.reject(new Error("server down"));
    const down = await post({ connector_id: CONNECTOR, url: fake.url });
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ code: "registry_unavailable" });
    expect(fake.received).toHaveLength(0);
  });

  it("is mounted only on the internal listener, and only when probe deps are given", async () => {
    const without = createInternalApp();
    expect((await without.request("/internal/v1/probe", { method: "POST" })).status).toBe(404);
    // The sandbox-facing listener never serves it (KOBE-693 ac-1).
    const body = JSON.stringify({ connector_id: CONNECTOR, url: fake.url });
    const sandboxFacing = await createApp().request("/internal/v1/probe", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body,
    });
    expect(sandboxFacing.status).toBe(404);
    expect(fake.received).toHaveLength(0);
  });
});

describe("upstream span (KOBE-528)", () => {
  const traceApp = () => createInternalApp(deps());
  const postTraced = (body: unknown) =>
    traceApp().request("/internal/v1/probe", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(body),
    });

  it("records the upstream round trip as a child of the route span, without the connector's URL", async () => {
    fake.options = { tools: [{ name: "a", inputSchema: { type: "object" } }] };
    await traced(async (exporter) => {
      expect((await postTraced({ connector_id: CONNECTOR, url: fake.url })).status).toBe(200);
      const route = spanNamed(exporter, "POST /internal/v1/probe");
      const span = spanNamed(exporter, "mcp.upstream");
      expect(isChildOf(span, route)).toBe(true);
      expect(span?.kind).toBe(SpanKind.CLIENT);
      expect(span?.attributes).toEqual({
        "kaiju.upstream.kind": "probe",
        "kaiju.upstream.method": "tools/list",
        "kaiju.upstream.outcome": "ok",
        "kaiju.upstream.error": false,
        // server/discover (KOBE-1011), initialize, notifications/initialized, tools/list
        "kaiju.upstream.requests": 4,
      });
      expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
      expect(JSON.stringify(span?.attributes)).not.toContain("127.0.0.1");
    });
  });

  it("flags a failed probe as an error with its failure kind", async () => {
    fake.options = { status: 401 };
    await traced(async (exporter) => {
      await postTraced({ connector_id: CONNECTOR, url: fake.url });
      const span = spanNamed(exporter, "mcp.upstream");
      expect(span?.attributes["kaiju.upstream.outcome"]).toBe("auth_required");
      expect(span?.attributes["kaiju.upstream.error"]).toBe(true);
      expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    });
  });
});

describe("probe failures the server knows (KOBE-1011)", () => {
  it("passes MCP 2026-07-28 refusals on as kinds in the server's closed list", () => {
    expect(probeFailure("header_mismatch")).toBe("rpc_error");
    expect(probeFailure("missing_capability")).toBe("rpc_error");
    expect(probeFailure("unsupported_version")).toBe("rpc_error");
    expect(probeFailure("unsupported_result")).toBe("protocol_error");
    expect(probeFailure("auth_required")).toBe("auth_required");
    expect(probeFailure("rpc_error")).toBe("rpc_error");
  });
});
