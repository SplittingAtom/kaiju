import { writeFile } from "node:fs/promises";
import path from "node:path";
import { SANDBOX_CLOSE_CODES, type ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import {
  RUN,
  SANDBOX_ID,
  THREAD,
  TOKEN,
  runStart,
  startHarness,
  until,
  type Harness,
} from "./testing/harness.js";

let h: Harness;
afterEach(async () => {
  expect(h.server.violations).toEqual([]);
  await h.close();
});

const helloOn = (connection: number) => () =>
  h.server.received.some((r) => r.connection === connection && r.frame.type === "hello");

describe("dial-out connection", () => {
  it("dials the contract path with the token in Authorization and says hello", async () => {
    h = await startHarness();
    expect(h.server.upgrades[0]).toEqual({
      authorization: `Bearer ${TOKEN}`,
      path: "/v1/sandbox/connect",
    });
    expect(h.server.frames("hello")[0]).toEqual({
      v: 1,
      type: "hello",
      sandbox_id: SANDBOX_ID,
      agent_version: "0.0.0-test",
      pi_version: "1.0.0",
      runs: [],
      capabilities: [
        "app_cards",
        "kaiju_names",
        "trace_spans",
        "session_renew",
        "thread_context",
        "git",
      ],
    });
  });

  it("reports what the move of the pre-rename .kobe folder did, only when there was one (KOBE-827)", async () => {
    h = await startHarness({ stateFolder: { outcome: "failed", code: "EACCES" } });
    expect(h.server.frames("hello")[0]).toMatchObject({
      state_folder: { outcome: "failed", code: "EACCES" },
    });
    await h.close();
    h = await startHarness();
    expect(h.server.frames("hello")[0]).not.toHaveProperty("state_folder");
  });

  it("announces workspace_moves with move replay, and replays when told a move happened (KOBE-304)", async () => {
    let moved = 0;
    h = await startHarness({
      workspace: () => ({
        beforeRun: () => Promise.resolve(),
        runEnded: () => undefined,
        flush: () => Promise.resolve(),
        movedOnServer: () => {
          moved += 1;
        },
      }),
    });
    expect(h.server.frames("hello")[0]?.capabilities).toContain("workspace_moves");
    h.server.send({ v: 1, type: "workspace.moved" });
    await until(() => moved === 1);
  });

  it("announces workspace_sync_now and answers workspace.synced after the push (KOBE-599)", async () => {
    let pushes = 0;
    const asked: (string | undefined)[] = [];
    h = await startHarness({
      workspace: () => ({
        beforeRun: () => Promise.resolve(),
        runEnded: () => undefined,
        flush: () => Promise.resolve(),
        syncNow: (projectId?: string) => {
          asked.push(projectId);
          pushes += 1;
          return Promise.resolve(pushes === 1);
        },
      }),
    });
    expect(h.server.frames("hello")[0]?.capabilities).toEqual(
      expect.arrayContaining(["workspace_sync_now", "workspace_sync_project"]),
    );
    const id = "6c8f2a14-1d3b-4e5f-9a7b-0c1d2e3f4a5b";
    h.server.send({ v: 1, type: "workspace.sync_now", request_id: id });
    await h.server.waitFor((f) => f.type === "workspace.synced" && f.request_id === id);
    expect(h.server.frames("workspace.synced")[0]).toEqual({
      v: 1,
      type: "workspace.synced",
      request_id: id,
      ok: true,
    });
    const id2 = "7d9f3b25-2e4c-4f60-8b8c-1d2e3f4a5b6c";
    const project_id = "8ea04c36-3f5d-4a71-9c9d-2e3f4a5b6c7d";
    h.server.send({ v: 1, type: "workspace.sync_now", request_id: id2, project_id });
    await h.server.waitFor(
      (f) => f.type === "workspace.synced" && f.request_id === id2 && f.ok === false,
    );
    expect(asked).toEqual([undefined, project_id]); // KOBE-1201
  });

  it("keeps retrying with backoff while the token is refused, and picks up a rotated token", async () => {
    h = await startHarness();
    await writeFile(path.join(h.dir, "token"), "stale-token");
    h.server.terminate();
    await until(() => h.server.upgrades.length >= 3);
    expect(h.server.connections).toBe(1);
    await writeFile(path.join(h.dir, "token"), TOKEN);
    await until(helloOn(2));
  });

  it("answers server pings and reports malformed server frames without disconnecting", async () => {
    h = await startHarness();
    h.server.send({ v: 1, type: "ping", nonce: "n1" });
    await h.server.waitFor((f) => f.type === "pong" && f.nonce === "n1");
    h.server.sendRaw('{"v":1,"type":"run.start","command_id":"x","command_id":"y"}');
    await h.server.waitFor((f) => f.type === "error" && f.code === "malformed_frame");
    h.server.sendRaw(JSON.stringify({ v: 1, type: "pi.raw", line: "{}" }));
    await h.server.waitFor(
      (f) =>
        f.type === "error" && f.code === "malformed_frame" && h.server.frames("error").length === 2,
    );
    expect(h.server.connections).toBe(1);
  });

  it("drops a connection whose server stops answering heartbeats and dials again", async () => {
    h = await startHarness({
      server: { heartbeatIntervalMs: 1000, respondPings: false },
      heartbeatTimeoutMs: 100,
    });
    await until(helloOn(2), 8000);
  }, 15_000);

  it.each([
    ["hibernating", SANDBOX_CLOSE_CODES.hibernating, 0],
    ["sandbox_destroyed", SANDBOX_CLOSE_CODES.sandbox_destroyed, 0],
    ["replaced", SANDBOX_CLOSE_CODES.replaced, 0],
    ["unsupported_version", SANDBOX_CLOSE_CODES.unsupported_version, 1],
  ])("stops for good on %s", async (_name, code, exit) => {
    h = await startHarness();
    h.server.close(code);
    await until(() => h.exits.length > 0);
    expect(h.exits).toEqual([exit]);
    // eslint-disable-next-line kaiju/no-test-sleep -- proves no reconnect after a final close; the agent is gone, so no sentinel can answer
    await new Promise((r) => setTimeout(r, 200));
    expect(h.server.connections).toBe(1);
  });

  it("drains on a shutdown frame: waits for the active run, then exits", async () => {
    h = await startHarness();
    await h.server.command(runStart("hang"));
    h.server.send({ v: 1, type: "shutdown", reason: "hibernate", deadline_ms: 300 });
    await until(() => h.exits.length > 0);
    expect(h.exits).toEqual([0]);
    const types = (await h.commandsLog()).map((c) => c.type);
    expect(types).toContain("abort");
  });
});

describe("delivery and resume", () => {
  it("re-sends un-acked events after a reconnect, from the server's durable seq", async () => {
    let durable = 0;
    h = await startHarness({
      server: {
        autoAck: false,
        ackRuns: (hello) =>
          hello.runs.map((r) => ({
            run_id: r.run_id,
            thread_id: r.thread_id,
            durable_seq: durable,
          })),
      },
    });
    await h.server.command(runStart("say:Hello"));
    await h.server.waitFor((f) => f.type === "pi.event" && f.event.type === "agent_settled");
    const first = h.server.frames("pi.event").map((f) => f.seq);
    expect(first).toEqual([1, 2, 3, 4, 5, 6]);
    durable = 2;
    h.server.terminate();
    await until(helloOn(2));
    const hello = h.server.frames("hello")[1];
    expect(hello?.runs).toEqual([{ run_id: RUN, thread_id: THREAD, last_seq: 6 }]);
    await h.server.waitForOn(2, (f) => f.type === "pi.event" && f.event.type === "agent_settled");
    const resent = h.server.received
      .filter((r) => r.connection === 2 && r.frame.type === "pi.event")
      .map((r) => (r.frame as { seq: number }).seq);
    expect(resent).toEqual([3, 4, 5, 6]);
  });

  it("forgets a finished run once everything is acked (not listed in the next hello)", async () => {
    h = await startHarness();
    await h.server.command(runStart("say:Hi"));
    await h.server.waitFor((f) => f.type === "pi.event" && f.event.type === "agent_settled");
    await until(() => h.agent.deliveryState().length === 0); // every frame acked
    h.server.terminate();
    await until(helloOn(2));
    expect(h.server.frames("hello")[1]?.runs).toEqual([]);
  });

  it("serves resend on a live socket once and ignores its duplicates", async () => {
    h = await startHarness({ server: { autoAck: false } });
    await h.server.command(runStart("say:Hello"));
    await h.server.waitFor((f) => f.type === "pi.event" && f.event.type === "agent_settled");
    const before = h.server.frames("pi.event").length;
    h.server.send({ v: 1, type: "resend", run_id: RUN, from_seq: 4 });
    h.server.send({ v: 1, type: "resend", run_id: RUN, from_seq: 4 });
    h.server.send({ v: 1, type: "ack", run_id: RUN, seq: 6 });
    await until(() => h.server.frames("pi.event").length >= before + 3);
    await h.server.roundTrip();
    expect(
      h.server
        .frames("pi.event")
        .slice(before)
        .map((f) => f.seq),
    ).toEqual([4, 5, 6]);
  });

  it("never answers a command on a later connection than the one it arrived on", async () => {
    h = await startHarness();
    await h.server.command(runStart("hang"));
    h.server.send({
      v: 1,
      type: "run.stop",
      command_id: "old-conn",
      run_id: RUN,
      thread_id: THREAD,
      mode: "after_step",
      reason: "budget_exhausted",
    });
    await h.server.roundTrip();
    h.server.terminate();
    await until(helloOn(2));
    const stop = await h.server.command({
      type: "run.stop",
      run_id: RUN,
      thread_id: THREAD,
      mode: "abort",
      reason: "user_cancelled",
    });
    expect(stop).toMatchObject({ ok: true });
    await h.server.roundTrip();
    expect(h.server.frames("command.result").map((f) => f.command_id)).not.toContain("old-conn");
  });

  it("abandons a run whose frames the server lost after acking them", async () => {
    let durable = 6;
    h = await startHarness({
      server: {
        ackRuns: (hello) =>
          hello.runs.map((r) => ({
            run_id: r.run_id,
            thread_id: r.thread_id,
            durable_seq: durable,
          })),
      },
    });
    await h.server.command(runStart("hang"));
    await h.server.waitFor((f) => f.type === "pi.event" && f.event.type === "agent_start");
    await until(() => (h.agent.deliveryState()[0]?.acked_seq ?? 0) >= 1);
    durable = 0; // server regressed below what it acked
    h.server.terminate();
    await until(helloOn(3));
    expect(h.server.frames("hello")[2]?.runs).toEqual([]);
    // Fake Pi logs the abort asynchronously; under load it may land after the third hello.
    await until(async () => (await h.commandsLog()).some((c) => c.type === "abort"));
  });

  it("aborts runs the server no longer lists after a reconnect", async () => {
    h = await startHarness({ server: { ackRuns: () => [] } });
    await h.server.command(runStart("hang"));
    h.server.terminate();
    await until(helloOn(2));
    await until(async () => (await h.commandsLog()).some((c) => c.type === "abort"));
    h.server.terminate();
    await until(helloOn(3));
    expect(h.server.frames("hello")[2]?.runs).toEqual([]);
  });

  it("never names a run the server no longer lists, even when Pi emits for it while aborting (KOBE-483)", async () => {
    h = await startHarness({ server: { ackRuns: () => [] } });
    await h.server.command(runStart("status-hang"));
    h.server.terminate();
    await until(helloOn(2));
    await until(async () => (await h.commandsLog()).some((c) => c.type === "abort"));
    // eslint-disable-next-line kaiju/no-test-sleep -- Pi's setStatus and settle are dropped for an unlisted run, so nothing observable marks them
    await new Promise((r) => setTimeout(r, 300)); // Pi's setStatus and settle have come and gone
    const late = h.server.received.filter(
      (r) => r.connection >= 2 && "run_id" in r.frame && r.frame.run_id === RUN,
    );
    expect(late.map((r) => r.frame.type)).toEqual([]);
  });

  // 600 bytes overflow on a later event; 50 on Pi's first one, before the run.start result is out.
  it.each(["600", "50"])(
    "gives up a run whose un-acked events exceed the outbox limit (%s bytes)",
    async (maxBytes) => {
      h = await startHarness({
        server: { autoAck: false, ackRuns: () => [] },
        env: { KAIJU_OUTBOX_MAX_BYTES: maxBytes },
      });
      // Not `command()`: the overflow reconnects, and when it beats the run.start result (Pi's
      // events race the prompt answer) the agent rightly drops that result (KOBE-1127).
      h.server.send({
        v: 1,
        command_id: "overflow",
        ...runStart("say:Hello"),
      } as ServerToSandboxFrame);
      await until(helloOn(2));
      expect(h.server.frames("hello")[1]?.runs).toEqual([]);
      expect(h.agent.deliveryState()).toEqual([]);
    },
  );
});
