import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import { createRateLimiter } from "../sandbox/rate-limit.js";
import { loadTracingHelm } from "../tracing/settings.js";
import { createInternalTelemetryRoutes } from "./internal-telemetry.js";

const MCP = "m".repeat(40);
const GATEWAY = "g".repeat(40);
const EGRESS = "e".repeat(40);
const noRows = { execute: () => Promise.resolve({ rows: [] }) } as unknown as KaijuDb;

let collector: Server;
let endpoint: string;
const seen: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
beforeAll(async () => {
  collector = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((r) => collector.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => collector.close(() => r())));

const appWith = (env: Record<string, string>, limit = { capacity: 40, refillPerSecond: 10 }) =>
  createInternalTelemetryRoutes({
    db: noRows,
    envelope: undefined,
    helm: loadTracingHelm(env, "server"),
    keys: [MCP, GATEWAY],
    relayKeys: [EGRESS],
    relayLimiter: createRateLimiter(limit),
  });
const auth = (key: string) => ({ authorization: `Bearer ${key}` });

describe("internal tracing configuration route (KOBE-643)", () => {
  const app = appWith({ KAIJU_OTEL_ENDPOINT: "http://otel:4318", KAIJU_OTEL_HEADERS: "a=b" });

  it("answers each direct caller's key with the configuration in force, headers included", async () => {
    for (const key of [MCP, GATEWAY]) {
      const res = await app.request("/config", { headers: auth(key) });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        enabled: true,
        endpoint: "http://otel:4318",
        headers: { a: "b" },
        captureContent: false,
        restricted: false,
      });
    }
  });

  it("never gives the relay caller (egress proxy) the collector's headers", async () => {
    const res = await app.request("/config", { headers: auth(EGRESS) });
    expect(((await res.json()) as { headers: unknown }).headers).toEqual({});
  });

  it("refuses without a key, with another key, and through a forwarding proxy", async () => {
    expect((await app.request("/config")).status).toBe(401);
    expect((await app.request("/config", { headers: auth("x".repeat(40)) })).status).toBe(401);
    const forwarded = await app.request("/config", {
      headers: { ...auth(MCP), "x-forwarded-for": "1.2.3.4" },
    });
    expect(forwarded.status).toBe(404);
  });
});

describe("relay route (the egress proxy's spans)", () => {
  const post = (
    app: ReturnType<typeof appWith>,
    key: string,
    body = '{"resourceSpans":[]}',
    type = "application/json",
  ) =>
    app.request("/relay/v1/traces", {
      method: "POST",
      headers: { ...auth(key), "content-type": type },
      body,
    });

  it("forwards an export to the collector in force with its headers", async () => {
    const app = appWith({
      KAIJU_OTEL_ENDPOINT: endpoint,
      KAIJU_OTEL_HEADERS: "authorization=Basic c",
    });
    seen.length = 0;
    const res = await post(app, EGRESS, '{"resourceSpans":["relayed"]}');
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ path: "/v1/traces", body: '{"resourceSpans":["relayed"]}' });
    expect(seen[0]?.headers.authorization).toBe("Basic c");
    // The egress key never reaches the collector.
    expect(JSON.stringify(seen[0]?.headers)).not.toContain(EGRESS);
  });

  it("is for relay callers only, OTLP only, size- and rate-capped; drops while tracing is off", async () => {
    const app = appWith({ KAIJU_OTEL_ENDPOINT: endpoint }, { capacity: 1, refillPerSecond: 0.001 });
    expect((await post(app, MCP)).status).toBe(403);
    expect((await post(app, EGRESS, "x", "text/plain")).status).toBe(415);
    expect((await post(app, EGRESS, "x".repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await post(app, EGRESS)).status).toBe(200);
    expect((await post(app, EGRESS)).status).toBe(429);
    const off = appWith({});
    seen.length = 0;
    expect((await post(off, EGRESS)).status).toBe(200);
    expect(seen).toEqual([]);
  });
});
