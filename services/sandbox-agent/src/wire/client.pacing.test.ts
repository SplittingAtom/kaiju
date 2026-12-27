import type { AddressInfo } from "node:net";
import { SANDBOX_WS_SUBPROTOCOL } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
import { WebSocketServer, type WebSocket } from "ws";
import { WireClient } from "./client.js";
import type { PaceLimits } from "./pacer.js";

/**
 * KOBE-429: a reconnect replays the whole un-acked backlog at once. The fake server enforces the
 * server's per-connection token bucket (connection.ts #rateOk) and closes on the first frame over
 * it, as the real server does ("frame rate exceeded", 4006).
 */
// The agent's pace sits well under the server's limit, as SANDBOX_SEND_PACE does, so frames that
// arrive bunched (a busy event loop) still fit the server's burst.
const SERVER = { framesPerSec: 400, frameBurst: 100, bytesPerSec: 64 * 1024, byteBurst: 64 * 1024 };
const AGENT: PaceLimits = {
  framesPerSec: 300,
  frameBurst: 20,
  bytesPerSec: 48 * 1024,
  byteBurst: 32 * 1024,
};

let wss: WebSocketServer | undefined;
let client: WireClient | undefined;
afterEach(async () => {
  await client?.stop();
  await new Promise((r) => (wss ? wss.close(() => r(undefined)) : r(undefined)));
});

function rateLimitedServer() {
  const received: string[] = [];
  const closes: string[] = [];
  wss = new WebSocketServer({ port: 0, handleProtocols: () => SANDBOX_WS_SUBPROTOCOL });
  wss.on("connection", (ws: WebSocket) => {
    let frames = SERVER.frameBurst;
    let bytes = SERVER.byteBurst;
    let at = Date.now();
    ws.on("message", (data: Buffer) => {
      const now = Date.now();
      frames = Math.min(SERVER.frameBurst, frames + ((now - at) / 1000) * SERVER.framesPerSec);
      bytes = Math.min(SERVER.byteBurst, bytes + ((now - at) / 1000) * SERVER.bytesPerSec);
      at = now;
      if (frames < 1 || bytes < data.length) {
        closes.push("rate");
        ws.close(4006, "frame rate exceeded");
        return;
      }
      frames -= 1;
      bytes -= data.length;
      const frame = JSON.parse(data.toString()) as { type: string; seq?: number };
      if (frame.type === "hello") {
        ws.send(
          JSON.stringify({
            v: 1,
            type: "hello.ack",
            connection_id: "conn_1",
            server_time: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
            heartbeat_interval_ms: 15_000,
            runs: [],
          }),
        );
        return;
      }
      received.push(data.toString());
    });
  });
  const port = (wss.address() as AddressInfo).port;
  return { url: `ws://127.0.0.1:${port}/v1/sandbox/connect`, received, closes };
}

describe("WireClient send pacing (KOBE-429)", () => {
  it("replays a backlog far larger than one burst without tripping the server's rate limit, in order", async () => {
    const server = rateLimitedServer();
    const backlog = Array.from({ length: 300 }, (_, i) =>
      JSON.stringify({ v: 1, type: "pi.event", seq: i + 1, pad: "p".repeat(200) }),
    );
    let disconnected = 0;
    const ready = new Promise<void>((resolve) => {
      client = new WireClient({
        url: server.url,
        readToken: () => Promise.resolve("t"),
        hello: () =>
          ({
            v: 1,
            type: "hello",
            sandbox_id: "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b",
            agent_version: "0.0.0-test",
            pi_version: "1.0.0",
            runs: [],
          }) as never,
        onReady: () => {
          for (const text of backlog) expect(client?.sendText(text)).toBe(true);
          resolve();
        },
        onFrame: () => undefined,
        onDisconnected: () => (disconnected += 1),
        onFatal: () => undefined,
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        pace: AGENT,
      });
      client.start();
    });
    await ready;
    const deadline = Date.now() + 5_000;
    while (
      server.received.length < backlog.length &&
      server.closes.length === 0 &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(server.closes).toEqual([]);
    expect(disconnected).toBe(0);
    expect(server.received).toEqual(backlog);
  }, 15_000);
});

describe("WireClient control lane (KOBE-953)", () => {
  it("sends a policy check ahead of a long event backlog, and the events still in order", async () => {
    const server = rateLimitedServer();
    const slow: PaceLimits = {
      framesPerSec: 50,
      frameBurst: 5,
      bytesPerSec: 48 * 1024,
      byteBurst: 32 * 1024,
    };
    const run = "11111111-1111-4111-8111-111111111111";
    const backlog = Array.from({ length: 500 }, (_, i) =>
      JSON.stringify({ v: 1, type: "pi.event", run_id: run, seq: i + 1 }),
    );
    const ready = new Promise<void>((resolve) => {
      client = new WireClient({
        url: server.url,
        readToken: () => Promise.resolve("t"),
        hello: () =>
          ({
            v: 1,
            type: "hello",
            sandbox_id: "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b",
            agent_version: "0.0.0-test",
            pi_version: "1.0.0",
            runs: [],
          }) as never,
        onReady: () => resolve(),
        onFrame: () => undefined,
        onDisconnected: () => undefined,
        onFatal: () => undefined,
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        pace: slow,
      });
      client.start();
    });
    await ready;
    const c = client as WireClient;
    for (const text of backlog) c.sendText(text); // 10 s of events at 50 frames/s
    const sent = c.send({
      v: 1,
      type: "policy.check",
      request_id: "pc_1",
      run_id: run,
      thread_id: "33333333-3333-4333-8333-333333333333",
      tool_call_id: "c1",
      tool: "propose_file_edit",
      input: { path: "a.md", content: "x", summary: "s" },
    });
    expect(sent).toBe(true);
    const deadline = Date.now() + 2_000;
    const types = () => server.received.map((t) => (JSON.parse(t) as { type: string }).type);
    while (!types().includes("policy.check") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const at = types().indexOf("policy.check");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(20); // after the burst and a frame or two, not after 500 events
    const seqs = server.received
      .map((t) => JSON.parse(t) as { type: string; seq?: number })
      .filter((f) => f.type === "pi.event")
      .map((f) => f.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  }, 10_000);
});

describe("WireClient ended runs (KOBE-483)", () => {
  const RUN_A = "11111111-1111-4111-8111-111111111111";
  const RUN_B = "22222222-2222-4222-8222-222222222222";
  const THREAD = "33333333-3333-4333-8333-333333333333";
  const ui = (runId: string, id: string) =>
    ({
      v: 1,
      type: "pi.ui_request",
      thread_id: THREAD,
      run_id: runId,
      request: { type: "extension_ui_request", id, method: "setStatus" },
    }) as const;

  it("drops queued frames of a run once it ended and refuses later ones; events and other runs go out", async () => {
    const server = rateLimitedServer();
    const slow: PaceLimits = {
      framesPerSec: 20,
      frameBurst: 2,
      bytesPerSec: 48 * 1024,
      byteBurst: 32 * 1024,
    };
    const ready = new Promise<void>((resolve) => {
      client = new WireClient({
        url: server.url,
        readToken: () => Promise.resolve("t"),
        hello: () =>
          ({
            v: 1,
            type: "hello",
            sandbox_id: "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b",
            agent_version: "0.0.0-test",
            pi_version: "1.0.0",
            runs: [],
          }) as never,
        onReady: () => resolve(),
        onFrame: () => undefined,
        onDisconnected: () => undefined,
        onFatal: () => undefined,
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        pace: slow,
      });
      client.start();
    });
    await ready;
    const c = client as WireClient;
    const event = JSON.stringify({ v: 1, type: "pi.event", run_id: RUN_A, seq: 1 });
    for (let i = 0; i < 4; i++) c.send(ui(RUN_B, `b${i}`)); // fill the burst and queue
    expect(c.send(ui(RUN_A, "late"))).toBe(true); // queued behind the pacer
    c.sendText(event); // durable events of an ended run still go (the outbox owns them)
    c.endRun(RUN_A);
    expect(c.send(ui(RUN_A, "later"))).toBe(false);
    // A sentinel queued behind them: the pacer is first in, first out, so a dropped frame that
    // did go would arrive before it.
    expect(c.send(ui(RUN_B, "sentinel"))).toBe(true);
    const idsOf = () =>
      server.received.map((t) => {
        const f = JSON.parse(t) as { type: string; request?: { id: string } };
        return f.type === "pi.ui_request" ? f.request?.id : f.type;
      });
    await waitFor(() => idsOf().includes("sentinel") && idsOf().includes("pi.event"), {
      timeout: 5_000,
      description: "the sentinel frame and the event",
    });
    expect(idsOf().filter((id) => id !== "sentinel")).toEqual(["b0", "b1", "b2", "b3", "pi.event"]);
  }, 10_000);

  it("sends frames of a run again once it starts again under the same id", async () => {
    const server = rateLimitedServer();
    const ready = new Promise<void>((resolve) => {
      client = new WireClient({
        url: server.url,
        readToken: () => Promise.resolve("t"),
        hello: () =>
          ({
            v: 1,
            type: "hello",
            sandbox_id: "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b",
            agent_version: "0.0.0-test",
            pi_version: "1.0.0",
            runs: [],
          }) as never,
        onReady: () => resolve(),
        onFrame: () => undefined,
        onDisconnected: () => undefined,
        onFatal: () => undefined,
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        pace: AGENT,
      });
      client.start();
    });
    await ready;
    const c = client as WireClient;
    c.endRun(RUN_A);
    expect(c.send(ui(RUN_A, "ended"))).toBe(false);
    c.startRun(RUN_A);
    expect(c.send(ui(RUN_A, "again"))).toBe(true);
    const deadline = Date.now() + 3_000;
    while (server.received.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const ids = server.received.map(
      (t) => (JSON.parse(t) as { request?: { id: string } }).request?.id,
    );
    expect(ids).toEqual(["again"]);
  }, 10_000);
});

describe("WireClient session renewal (KOBE-483)", () => {
  it("hands the live connection each fresh token once, never the one it dialled with", async () => {
    const server = rateLimitedServer();
    let token = "token-one-aaaaaaaaaaaaaaaa";
    const ready = new Promise<void>((resolve) => {
      client = new WireClient({
        url: server.url,
        readToken: () => Promise.resolve(token),
        hello: () =>
          ({
            v: 1,
            type: "hello",
            sandbox_id: "6f1c2b9e-3a4d-4e5f-8a7b-1c2d3e4f5a6b",
            agent_version: "0.0.0-test",
            pi_version: "1.0.0",
            runs: [],
          }) as never,
        onReady: () => resolve(),
        onFrame: () => undefined,
        onDisconnected: () => undefined,
        onFatal: () => undefined,
        logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        pace: AGENT,
        renewIntervalMs: 30,
      });
      client.start();
    });
    await ready;
    // eslint-disable-next-line kaiju/no-test-sleep -- the window is the test: renewal ticks (30 ms) with an unchanged token send nothing
    await new Promise((r) => setTimeout(r, 150));
    token = "token-two-bbbbbbbbbbbbbbbb";
    const renewalsOf = () =>
      server.received
        .map((t) => JSON.parse(t) as { type: string; token?: string })
        .filter((f) => f.type === "session.renew");
    await waitFor(() => renewalsOf().length > 0, "the renewal with the new token");
    const renewals = renewalsOf();
    expect(renewals).toEqual([
      { v: 1, type: "session.renew", token: "token-two-bbbbbbbbbbbbbbbb" },
    ]);
  }, 10_000);
});
