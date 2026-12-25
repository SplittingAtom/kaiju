import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import type { UpstreamPolicy } from "./config.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import { SdkUpstream } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";
import { CANCEL_REASON } from "./upstream-session.js";

/**
 * KOBE-985 (MCP-3): a connector tool call carries a `progressToken`, hears the upstream's
 * `notifications/progress` on the response's SSE stream in both eras, and is cancelled upstream
 * when its signal fires: the modern era aborts the HTTP request (and sends nothing else); a
 * legacy session gets `notifications/cancelled` for the call, before its DELETE.
 */
const LOCAL = withTestLoopback();

const modern = new SdkUpstream("modern");
const legacySdk = new SdkUpstream("legacy");
const legacy = new FakeUpstream();
let client: UpstreamClient;

const until = async (check: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
};

beforeAll(async () => {
  await Promise.all([modern.start(), legacySdk.start(), legacy.start()]);
  const policy: UpstreamPolicy = {
    allowInsecureHttp: true,
    allowedPorts: [modern.url, legacySdk.url, legacy.url].map((u) => Number(new URL(u).port)),
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
  client = createUpstreamClient({
    policy,
    maxResponseBytes: 64 * 1024,
    addresses: LOCAL,
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await client.close();
  await Promise.all([modern.stop(), legacySdk.stop(), legacy.stop()]);
});
beforeEach(() => {
  modern.received.length = 0;
  modern.slow.tokens.length = 0;
  modern.slow.aborted = 0;
  legacy.received.length = 0;
  legacy.order.length = 0;
  legacy.deletes.length = 0;
  legacy.abandoned = 0;
  legacy.options = { session: true };
});

describe("modern era", () => {
  it("sends a progressToken and hears each progress; aborting ends the HTTP request only", async () => {
    const heard: Record<string, unknown>[] = [];
    const stop = new AbortController();
    const done = client.callTool({
      url: modern.url,
      headers: {},
      tool: "slow",
      arguments: {},
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5_000)]),
      onProgress: (p) => {
        heard.push(p);
        if (heard.length === 3) stop.abort();
      },
    });
    const res = await done;
    expect(res.ok).toBe(false);
    expect(heard).toEqual([
      { progress: 1, total: 10, message: "step 1" },
      { progress: 2, total: 10, message: "step 2" },
      { progress: 3, total: 10, message: "step 3" },
    ]);
    expect(modern.slow.tokens).toHaveLength(1);
    expect(modern.slow.tokens[0]).toBeDefined();
    // The upstream's handler saw its request end; no cancellation message, no DELETE.
    await until(() => modern.slow.aborted === 1);
    expect(modern.received.map((r) => r.method).slice(0, 2)).toEqual([
      "server/discover",
      "tools/call",
    ]);
    // Sentinel: a later call to the same upstream is answered; nothing else came in between.
    const echo = await client.callTool({
      url: modern.url,
      headers: {},
      tool: "echo",
      arguments: {},
      signal: AbortSignal.timeout(5_000),
    });
    expect(echo.ok).toBe(true);
    expect(modern.received.filter((r) => r.method === "notifications/cancelled")).toEqual([]);
    expect(modern.received.filter((r) => r.method === "tools/call")).toHaveLength(2);
    expect(modern.received.some((r) => r.httpMethod === "DELETE")).toBe(false);
  });

  it("sends no progressToken without a listener", async () => {
    const stop = new AbortController();
    const done = client.callTool({
      url: modern.url,
      headers: {},
      tool: "slow",
      arguments: {},
      signal: stop.signal,
    });
    await until(() => modern.slow.tokens.length === 1);
    stop.abort();
    await done;
    expect(modern.slow.tokens).toEqual([undefined]);
  });
});

describe("legacy era", () => {
  it("hears progress on the SSE answer and returns the result", async () => {
    legacy.options = {
      session: true,
      progress: { steps: [{ progress: 1 }, { progress: 2, total: 2, message: "almost" }] },
    };
    const heard: Record<string, unknown>[] = [];
    const res = await client.callTool({
      url: legacy.url,
      headers: {},
      tool: "t",
      arguments: {},
      signal: AbortSignal.timeout(5_000),
      onProgress: (p) => heard.push(p),
    });
    expect(res).toMatchObject({ ok: true, result: { content: [{ text: "done" }] } });
    expect(heard).toEqual([{ progress: 1 }, { progress: 2, total: 2, message: "almost" }]);
    const params = legacy.calls()[0]?.message.params as { _meta?: { progressToken?: unknown } };
    expect(params._meta?.progressToken).toBeDefined();
    // Nothing was cancelled: only the DELETE ends the session.
    await until(() => legacy.deletes.length === 1);
    expect(legacy.order.filter((m) => m === "POST notifications/cancelled")).toEqual([]);
  });

  it("cancels in-session with notifications/cancelled, then DELETEs", async () => {
    legacy.options = {
      session: true,
      progress: { steps: [{ progress: 1 }], hold: true },
    };
    const stop = new AbortController();
    const res = await client.callTool({
      url: legacy.url,
      headers: { authorization: "Bearer member" },
      tool: "t",
      arguments: {},
      signal: stop.signal,
      onProgress: () => stop.abort(),
    });
    expect(res).toMatchObject({ ok: false, failure: "timeout" });
    await until(() => legacy.deletes.length === 1);
    const tail = legacy.order.slice(legacy.order.indexOf("POST tools/call") + 1);
    expect(tail).toEqual(["POST notifications/cancelled", "DELETE"]);
    const callId = legacy.calls()[0]?.message.id;
    const notice = legacy.received.find((r) => r.method === "notifications/cancelled");
    expect(notice?.message.params).toEqual({ requestId: callId, reason: CANCEL_REASON });
    expect(notice?.headers["mcp-session-id"]).toBe("sess-1");
    expect(notice?.headers.authorization).toBe("Bearer member");
    await until(() => legacy.abandoned === 1);
  });

  it("cancels a call that times out the same way", async () => {
    legacy.options = { session: true, progress: { steps: [], hold: true } };
    const res = await client.callTool({
      url: legacy.url,
      headers: {},
      tool: "t",
      arguments: {},
      signal: AbortSignal.timeout(300),
    });
    expect(res).toMatchObject({ ok: false, failure: "timeout" });
    await until(() => legacy.deletes.length === 1);
    expect(legacy.order.slice(-2)).toEqual(["POST notifications/cancelled", "DELETE"]);
  });

  it("sends notifications/cancelled without a session to a stateless legacy server", async () => {
    const stop = new AbortController();
    const done = client.callTool({
      url: legacySdk.url,
      headers: {},
      tool: "slow",
      arguments: {},
      signal: stop.signal,
      onProgress: () => stop.abort(),
    });
    await done;
    await until(() => legacySdk.methods().includes("notifications/cancelled"));
    const notice = legacySdk.received.find((r) => r.method === "notifications/cancelled");
    expect(notice?.headers["mcp-session-id"]).toBeUndefined();
  });
});
