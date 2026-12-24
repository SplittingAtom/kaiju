import { describe, expect, it } from "vitest";
import type { ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { waitFor } from "@kaiju/protocol/testing";
import type { FakeSandbox } from "../testing/fake-sandbox.js";
import {
  fx,
  started,
  world,
  events,
  runRow,
  delta,
  assistantStart,
  sleep,
  useSandboxWireWorld,
} from "./sandbox-wire.test-helpers.js";

useSandboxWireWorld();

/** The agent's outbox dedupe (sandbox-agent `wire/outbox.ts` RESEND_DEDUPE_MS). */
const AGENT_DEDUPE_MS = 2_000;

/**
 * Plays the sandbox agent's side of delivery: every frame is kept until acked, and `resend` is
 * served like the real outbox, ignoring one that repeats a resend served in the last 2 s.
 */
function agentOutbox(sb: FakeSandbox, runId: string, threadId: string) {
  const sent: { seq: number; event: Record<string, unknown> }[] = [];
  let last: { from: number; through: number; at: number } | undefined;
  const stats = { served: 0, ignored: 0 };
  sb.onFrame = (frame: ServerToSandboxFrame) => {
    if (frame.type !== "resend" || frame.run_id !== runId) return;
    const now = Date.now();
    const through = sent.length;
    if (last && frame.from_seq >= last.from && frame.from_seq <= last.through) {
      if (now - last.at < AGENT_DEDUPE_MS) {
        stats.ignored += 1;
        return;
      }
    }
    last = { from: frame.from_seq, through, at: now };
    stats.served += 1;
    for (const f of sent) if (f.seq >= frame.from_seq) sb.event(runId, threadId, f.seq, f.event);
  };
  return {
    stats,
    emit(event: Record<string, unknown>) {
      const seq = sent.length + 1;
      sent.push({ seq, event });
      sb.event(runId, threadId, seq, event);
    },
  };
}

/** Ends every app session of the test database, as a switchover or a primary kill does. */
async function terminateAppSessions(): Promise<number> {
  const { rows } = await fx.admin.query<{ n: number }>(
    `SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename = $1`,
    [fx.database.appRole],
  );
  return rows[0]?.n ?? 0;
}

/** Rounds of session ending done by the current outage (the cut has begun once this is 1). */
let outageRounds = 0;

/** Keeps ending app sessions for `ms`: no write can commit until the "new primary" is up. */
async function outage(ms: number): Promise<number> {
  const until = Date.now() + ms;
  let killed = 0;
  outageRounds = 0;
  while (Date.now() < until) {
    killed += await terminateAppSessions();
    outageRounds += 1;
    await sleep(5);
  }
  return killed;
}

describe("a database cut in the middle of a run (KOBE-994)", () => {
  it("the run goes on and completes: retried resends are not lost to the agent's dedupe", async () => {
    const w = await world();
    const sb = await started(w);
    const agent = agentOutbox(sb, w.runId, w.threadId);
    agent.emit(assistantStart);
    agent.emit(delta("before "));
    await sb.until(() => sb.acked(w.runId) >= 2);

    // Pi goes on during the cut; the turn ends before the database is back.
    const cut = outage(1_500);
    await waitFor(() => outageRounds > 0, "the cut to begin");
    agent.emit(delta("during "));
    agent.emit(delta("cut "));
    agent.emit({ type: "agent_settled" });
    expect(await cut).toBeGreaterThan(0);

    await expect
      .poll(async () => (await runRow(w.team, w.runId)).status, { timeout: 45_000, interval: 250 })
      .toBe("completed");
    const text = (await events(w.team, w.runId))
      .map((e) => (e.payload as { delta?: string }).delta ?? "")
      .join("");
    expect(text).toBe("before during cut ");
    expect((await runRow(w.team, w.runId)).sandbox_seq).toBe(5);
  }, 60_000);
});
