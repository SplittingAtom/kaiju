import { afterEach, describe, expect, it } from "vitest";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import {
  remoteToConfig,
  startTelemetry,
  type RemoteTelemetry,
  type TelemetryHandle,
} from "./remote.js";
import { telemetryState } from "./state.js";

let handle: TelemetryHandle | undefined;
afterEach(async () => {
  await handle?.shutdown();
  handle = undefined;
});

const ON: RemoteTelemetry = {
  enabled: true,
  endpoint: "http://192.168.1.20:4318/",
  headers: { authorization: "Bearer test-only" },
  captureContent: false,
  restricted: false,
};
const LIST = [{ cidr: "192.168.1.0/24", ports: [4318] }];

describe("remoteToConfig (KOBE-643)", () => {
  it("maps the server's answer, restricting a Site endpoint to the chart's list", () => {
    expect(remoteToConfig(ON, "kaiju-mcp-proxy", LIST)).toEqual({
      enabled: true,
      endpoint: "http://192.168.1.20:4318",
      headers: { authorization: "Bearer test-only" },
      captureContent: false,
      serviceName: "kaiju-mcp-proxy",
    });
    expect(remoteToConfig({ ...ON, restricted: true }, "s", LIST).restrictTo).toEqual(LIST);
  });

  it("is off when disabled, without an endpoint, or restricted with no list", () => {
    expect(remoteToConfig({ ...ON, enabled: false }, "s", LIST).enabled).toBe(false);
    expect(remoteToConfig({ ...ON, endpoint: null }, "s", LIST).enabled).toBe(false);
    expect(remoteToConfig({ ...ON, endpoint: "file:///x" }, "s", LIST).enabled).toBe(false);
    expect(remoteToConfig({ ...ON, restricted: true }, "s", []).enabled).toBe(false);
  });
});

function fakeServer(answers: (RemoteTelemetry | number)[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const fetchFn = ((url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (typeof next === "number") return Promise.resolve(new Response("{}", { status: next }));
    return Promise.resolve(Response.json(next));
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("startTelemetry", () => {
  const env = {
    KAIJU_OTEL_CONFIG_URL: "http://kaiju-server:8082/",
    KAIJU_OTEL_CONFIG_KEY: "k".repeat(40),
  };

  it("starts from the Helm values and follows the server with its own key", async () => {
    const { calls, fetchFn } = fakeServer([ON, { ...ON, enabled: false }]);
    const warnings: unknown[] = [];
    handle = startTelemetry(env, "mcp-proxy", {
      fetch: fetchFn,
      pollMs: 3_600_000,
      exporter: new InMemorySpanExporter(),
      log: { warn: (f) => warnings.push(f), info: () => undefined },
    });
    await handle.refresh();
    expect(calls[0]).toEqual({
      url: "http://kaiju-server:8082/internal/v1/telemetry/config",
      auth: `Bearer ${"k".repeat(40)}`,
    });
    expect(telemetryState().enabled).toBe(true);
    await handle.refresh();
    expect(telemetryState().enabled).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("keeps the current configuration when the server fails, logging the status only", async () => {
    const { fetchFn } = fakeServer([ON, 503]);
    const warnings: Record<string, unknown>[] = [];
    handle = startTelemetry(env, "egress-proxy", {
      fetch: fetchFn,
      pollMs: 3_600_000,
      exporter: new InMemorySpanExporter(),
      log: { warn: (f) => warnings.push(f), info: () => undefined },
    });
    await handle.refresh();
    await handle.refresh();
    await handle.refresh();
    expect(telemetryState().enabled).toBe(true);
    expect(warnings).toEqual([{ status: 503 }]);
  });

  it("does not poll without the URL and key", async () => {
    const { calls, fetchFn } = fakeServer([ON]);
    handle = startTelemetry({}, "model-gateway", { fetch: fetchFn });
    await handle.refresh();
    expect(calls).toEqual([]);
    expect(telemetryState().enabled).toBe(false);
  });
});

describe("relay mode (the egress proxy)", () => {
  it("exports to the server's relay route with its own key, never to the collector", async () => {
    const { fetchFn } = fakeServer([{ ...ON, restricted: true }]);
    handle = startTelemetry(
      {
        KAIJU_OTEL_CONFIG_URL: "http://kaiju-server:8082",
        KAIJU_OTEL_CONFIG_KEY: "k".repeat(40),
        KAIJU_OTEL_RELAY: "true",
      },
      "egress-proxy",
      { fetch: fetchFn, pollMs: 3_600_000 },
    );
    await handle.refresh();
    expect(handle.controller.current()).toEqual({
      enabled: true,
      endpoint: "http://kaiju-server:8082/internal/v1/telemetry/relay",
      headers: { authorization: `Bearer ${"k".repeat(40)}` },
      captureContent: false,
      serviceName: "kaiju-egress-proxy",
    });
  });

  it("refuses relay mode without the server URL and key", () => {
    expect(() => startTelemetry({ KAIJU_OTEL_RELAY: "true" }, "egress-proxy")).toThrow(
      /KAIJU_OTEL_RELAY/,
    );
  });
});
