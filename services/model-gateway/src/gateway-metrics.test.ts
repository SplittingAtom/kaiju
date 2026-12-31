import type { RequestListener } from "node:http";
import { describe, expect, it } from "vitest";
import { metrics } from "@kaiju/telemetry";
import { modelLabels } from "./gateway/metrics.js";
import {
  bearer,
  bifrost,
  call,
  hits,
  knownVks,
  must,
  records,
  setGate,
  setLoadDelayMs,
  team,
  user,
  useGatewayHarness,
} from "./testing/gateway-harness.js";

useGatewayHarness();

describe("model gateway metrics (KOBE-854 ac-3)", () => {
  it("counts a forwarded call by provider, catalog model id and outcome, with its tokens", async () => {
    const ok = { provider: "openai", model: "openai/m", outcome: "ok" };
    const before = await metrics.value("kaiju_model_calls_total", ok);
    const http = await metrics.value("kaiju_http_requests_total", {
      route: "/v1/chat/completions",
      status: "200",
    });
    const r = await call("/v1/chat/completions", { headers: bearer() });
    expect(r.status).toBe(200);
    await expect.poll(() => metrics.value("kaiju_model_calls_total", ok)).toBe(before + 1);
    expect(
      await metrics.value("kaiju_http_requests_total", {
        route: "/v1/chat/completions",
        status: "200",
      }),
    ).toBe(http + 1);
    expect(
      await metrics.value("kaiju_model_call_duration_seconds", {
        provider: "openai",
        model: "openai/m",
      }),
    ).toBeGreaterThan(0);
    const usage = records.at(-1)?.usage;
    if (usage) {
      expect(
        await metrics.value("kaiju_model_tokens_total", { model: "openai/m", direction: "in" }),
      ).toBeGreaterThanOrEqual(usage.counts.input);
    }
    // The team is never a label unless the install turns it on.
    expect(await metrics.text()).not.toContain(team);
  });

  it("never labels a model id Bifrost did not accept", () => {
    expect(modelLabels("anything the sandbox typed", false)).toEqual({
      provider: "unknown",
      model: "unlisted",
    });
    expect(modelLabels("anthropic/claude", true)).toEqual({
      provider: "anthropic",
      model: "anthropic/claude",
    });
    expect(modelLabels("x", true)).toEqual({ provider: "unknown", model: "x" });
  });
});

const OVERHEAD = "kaiju_model_gateway_overhead_seconds";
const FIRST_BYTE = "kaiju_model_first_byte_seconds";
const CHAT = "/v1/chat/completions";

/** A histogram series' summed seconds and count, from the exposition text. */
async function series(name: string, labels: Record<string, string>) {
  const text = await metrics.text();
  const total = (suffix: string) =>
    text
      .split("\n")
      .filter((l) => l.startsWith(`${name}_${suffix}{`))
      .filter((l) => Object.entries(labels).every(([k, v]) => l.includes(`${k}="${v}"`)))
      .reduce((n, l) => n + Number(l.slice(l.lastIndexOf(" ") + 1)), 0);
  return { count: total("count"), sum: total("sum") };
}

/** What `run` adds to the overhead of a chat call and to one first-byte series. */
async function added(firstByte: Record<string, string>, run: () => Promise<unknown>) {
  const read = async () => ({
    overhead: await series(OVERHEAD, { route: CHAT }),
    first: await series(FIRST_BYTE, firstByte),
    all: await series(FIRST_BYTE, {}),
  });
  const before = await read();
  const seen = records.length;
  await run();
  await expect.poll(() => records.length).toBe(seen + 1);
  const after = await read();
  const diff = (k: keyof typeof before) => ({
    count: after[k].count - before[k].count,
    sum: after[k].sum - before[k].sum,
  });
  return { overhead: diff("overhead"), first: diff("first"), all: diff("all") };
}

const listed = { provider: "openai", model: "openai/m" };
const unlisted = { provider: "unknown", model: "unlisted" };

describe("gateway overhead and time to first byte (KOBE-1084)", () => {
  it("splits a call: the shim's own time is overhead, the upstream's wait is not", async () => {
    setLoadDelayMs(80); // the shim's principal lookup
    const d = await added({ ...listed, kind: "full" }, async () => {
      const r = await call(CHAT, { headers: bearer(), body: { model: "openai/m", slow: true } });
      expect(r.status).toBe(200);
    });
    expect(d.overhead.count).toBe(1);
    expect(d.overhead.sum).toBeGreaterThanOrEqual(0.075);
    // The fake upstream answers after 500 ms: in the first byte's time only.
    expect(d.first.count).toBe(1);
    expect(d.first.sum).toBeGreaterThanOrEqual(0.45);
    const total = must(records.at(-1)).durationMs / 1000;
    expect(d.overhead.sum + d.first.sum).toBeLessThanOrEqual(total + 0.05);
  });

  it("a stream is timed to its first byte, not to its end or its headers", async () => {
    // Headers at once, the first event after 150 ms, the end 200 ms later.
    const [answer] = bifrost.listeners("request") as RequestListener[];
    bifrost.removeAllListeners("request");
    bifrost.on("request", (req, res) => {
      req.resume().on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.flushHeaders();
        setTimeout(() => res.write("data: one\n\n"), 150);
        setTimeout(() => res.end("data: [DONE]\n\n"), 350);
      });
    });
    try {
      const d = await added({ ...listed, kind: "stream" }, async () => {
        const r = await call(CHAT, {
          headers: bearer(),
          body: { model: "openai/m", stream: true },
        });
        expect(r.text).toContain("[DONE]");
      });
      expect(d.overhead.count).toBe(1);
      expect(d.first.count).toBe(1);
      expect(d.first.sum).toBeGreaterThanOrEqual(0.14);
      expect(must(records.at(-1)).durationMs / 1000 - d.first.sum).toBeGreaterThanOrEqual(0.15);
    } finally {
      bifrost.removeAllListeners("request");
      if (answer) bifrost.on("request", answer);
    }
  });

  it("an upstream error answer is timed without naming the model", async () => {
    const d = await added({ ...unlisted, kind: "full" }, async () => {
      const r = await call(CHAT, { headers: bearer(), body: { model: "openai/m", fail: 500 } });
      expect(r.status).toBe(500);
    });
    expect(d.overhead.count).toBe(1);
    expect(d.first.count).toBe(1);
    expect(d.all.count).toBe(1);
  });

  it("an upstream that never answers has overhead but no first byte", async () => {
    const [answer] = bifrost.listeners("request") as RequestListener[];
    bifrost.removeAllListeners("request");
    bifrost.on("request", (req) => req.socket.destroy());
    try {
      const d = await added({}, async () => {
        expect((await call(CHAT, { headers: bearer() })).status).toBe(502);
      });
      expect(d.overhead.count).toBe(1);
      expect(d.all.count).toBe(0);
    } finally {
      bifrost.removeAllListeners("request");
      if (answer) bifrost.on("request", answer);
    }
  });

  it("a call the gateway refuses itself has neither", async () => {
    setGate({
      admit: () =>
        Promise.resolve({ ok: false, status: 402, code: "budget_exceeded", message: "no" }),
    });
    const d = await added({}, async () => {
      expect((await call(CHAT, { headers: bearer() })).status).toBe(402);
    });
    expect(hits).toHaveLength(0);
    expect(d.overhead.count).toBe(0);
    expect(d.all.count).toBe(0);
  });

  it("a retry after a forgotten key counts once, with the overhead before the first attempt", async () => {
    knownVks.clear();
    const d = await added({}, async () => {
      expect((await call(CHAT, { headers: bearer() })).status).toBe(503);
    });
    expect(d.overhead.count).toBe(1);
    // Bifrost's 401 was never the call's answer.
    expect(d.all.count).toBe(0);
  });

  it("carries only closed labels: no team, member or model on the overhead", async () => {
    await call(CHAT, { headers: bearer(), body: { model: "openai/m", messages: ["secret"] } });
    const lines = (await metrics.text())
      .split("\n")
      .filter((l) => l.startsWith(OVERHEAD) || l.startsWith(FIRST_BYTE));
    const names = new Set(lines.flatMap((l) => [...l.matchAll(/(\w+)="/g)].map((m) => m[1])));
    expect([...names].sort()).toEqual(["kind", "le", "model", "provider", "route"]);
    expect(lines.filter((l) => l.startsWith(OVERHEAD) && l.includes("model="))).toEqual([]);
    expect(lines.join("\n")).not.toContain(team);
    expect(lines.join("\n")).not.toContain(user);
    expect(lines.join("\n")).not.toContain("secret");
  });
});
