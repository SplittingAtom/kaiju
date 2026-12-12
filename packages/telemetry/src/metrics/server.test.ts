import { afterEach, describe, expect, it } from "vitest";
import { loadMetricsConfig } from "./config.js";
import { MetricsRegistry } from "./registry.js";
import { startMetricsServer, type MetricsServer } from "./server.js";

let server: MetricsServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(token?: string) {
  const registry = new MetricsRegistry();
  registry.counter({ name: "kaiju_t_events_total", help: "x", labels: [] }).inc({});
  server = await startMetricsServer({
    registry,
    port: 0,
    host: "127.0.0.1",
    ...(token === undefined ? {} : { token }),
  });
  return `http://127.0.0.1:${server.port}`;
}

describe("metrics listener (KOBE-854 ac-2)", () => {
  it("serves GET /metrics in the Prometheus text format and nothing else", async () => {
    const base = await start();
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain; version=0\.0\.4/);
    expect(await res.text()).toContain("kaiju_t_events_total 1");
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(`${base}/metrics/x`)).status).toBe(404);
    expect((await fetch(`${base}/metrics`, { method: "POST" })).status).toBe(405);
  });

  it("requires the bearer token when one is configured", async () => {
    const base = await start("s3cret-token-0123456789");
    const none = await fetch(`${base}/metrics`);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe("Bearer");
    expect(
      (await fetch(`${base}/metrics`, { headers: { authorization: "Bearer wrong" } })).status,
    ).toBe(401);
    const ok = await fetch(`${base}/metrics`, {
      headers: { authorization: "Bearer s3cret-token-0123456789" },
    });
    expect(ok.status).toBe(200);
  });

  it("reports the port it listens on", async () => {
    await start();
    expect(server?.port).toBeGreaterThan(0);
  });
});

describe("loadMetricsConfig", () => {
  it("is off without a port", () => {
    expect(loadMetricsConfig({}, "server")).toMatchObject({ enabled: false, teamLabel: false });
  });

  it("reads port, token, team switch and build info", () => {
    const c = loadMetricsConfig(
      {
        KAIJU_METRICS_PORT: "9464",
        KAIJU_METRICS_TOKEN: "s3cret-token-0123456789",
        KAIJU_METRICS_TEAM_LABEL: "true",
        KAIJU_BUILD_VERSION: "1.4.0",
        KAIJU_BUILD_SHA: "abc123def456",
        KAIJU_BUILD_DATE: "2026-11-29T00:00:00Z",
        KAIJU_BUILD_NUMBER: "112926-1",
      },
      "mcp-proxy",
    );
    expect(c).toEqual({
      enabled: true,
      port: 9464,
      token: "s3cret-token-0123456789",
      teamLabel: true,
      service: "kaiju-mcp-proxy",
      build: {
        version: "1.4.0",
        sha: "abc123def456",
        date: "2026-11-29T00:00:00Z",
        number: "112926-1",
      },
    });
  });

  it("fails fast on a bad port or a short token, never echoing the token", () => {
    expect(() => loadMetricsConfig({ KAIJU_METRICS_PORT: "http" }, "server")).toThrow(
      /KAIJU_METRICS_PORT/,
    );
    let message = "";
    try {
      loadMetricsConfig({ KAIJU_METRICS_PORT: "9464", KAIJU_METRICS_TOKEN: "short1" }, "server");
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/KAIJU_METRICS_TOKEN/);
    expect(message).not.toContain("short1");
  });
});
