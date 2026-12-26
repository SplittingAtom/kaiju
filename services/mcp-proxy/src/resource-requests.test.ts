import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { createInternalApp } from "./app.js";
import { SdkUpstream } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-1120 (RS-2): `/internal/v1/resources`, the refresh's resource probe (RS-1's
 * `ConnectorProbe.resources`), against real SDK 2.5 servers: the count (entries never passed on)
 * and the templates (`ui://` left out), the probe credential attached, the registered URL only.
 */
const KEY = "k".repeat(40);
const CONNECTOR = "11111111-1111-4111-8111-111111111111";
const withResources = new SdkUpstream("dual");
const without = new SdkUpstream("modern");
let upstream: UpstreamClient;

beforeAll(async () => {
  withResources.resources = { bigBytes: 10, reads: [] };
  await withResources.start();
  await without.start();
  upstream = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [withResources, without].map((u) => Number(new URL(u.url).port)),
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await upstream.close();
  await withResources.stop();
  await without.stop();
});

let registered = "";
const app = () =>
  createInternalApp(undefined, undefined, undefined, undefined, undefined, {
    internalKey: KEY,
    upstream,
    timeoutMs: 10_000,
    registeredUrl: (id: string) => Promise.resolve(id === CONNECTOR ? registered : undefined),
  });

async function post(url: string, body: Record<string, unknown>, auth = `Bearer ${KEY}`) {
  registered = url;
  const res = await app().request("/internal/v1/resources", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify({ connector_id: CONNECTOR, url, ...body }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe("/internal/v1/resources", () => {
  it("counts the listed resources (ui:// left out) and passes none on", async () => {
    withResources.received.length = 0;
    const { status, json } = await post(withResources.url, {
      method: "resources/list",
      api_key: "probe-key",
    });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, count: 3, truncated: false });
    const listed = withResources.received.find((r) => r.method === "resources/list");
    expect(listed?.headers.authorization).toBe("Bearer probe-key");
  });

  it("lists the templates without ui:// ones", async () => {
    const { json } = await post(withResources.url, { method: "resources/templates/list" });
    expect(json).toMatchObject({ ok: true, invalid: 0, truncated: false });
    expect(json.templates).toEqual([
      expect.objectContaining({ uriTemplate: "docs://{path}", name: "doc" }),
    ]);
  });

  it("answers an upstream without resources with its JSON-RPC error", async () => {
    const { json } = await post(without.url, { method: "resources/templates/list" });
    expect(json).toEqual({ ok: false, failure: "rpc_error", code: -32601 });
  });

  it("refuses a wrong key, an unregistered URL and a read", async () => {
    expect(
      (await post(withResources.url, { method: "resources/list" }, "Bearer nope")).status,
    ).toBe(401);
    registered = without.url;
    const res = await app().request("/internal/v1/resources", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        connector_id: CONNECTOR,
        url: withResources.url,
        method: "resources/list",
      }),
    });
    expect(res.status).toBe(403);
    const read = await post(withResources.url, { method: "resources/read", uri: "docs://readme" });
    expect(read.status).toBe(400);
  });
});
