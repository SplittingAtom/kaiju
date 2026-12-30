import { waitFor } from "@kaiju/protocol/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunFixture } from "../testing/run-fixture.js";

/**
 * KOBE-1176: a run's start is an orchestrator background task that waits for the run's sandbox
 * to connect (up to the run.start deadline, minutes in production). Shutdown (the deps' close,
 * which ends the pools last) left it running: it outlived the pools. Draining it plainly hung for
 * that long instead (KOBE-1175). Now the close stops waiting for the sandbox's answer at once and
 * leaves the durable `run.start` command in place, which is how a run whose server exited is
 * picked up today: whichever replica holds the sandbox's socket delivers it.
 */
const f = new RunFixture();

beforeAll(async () => {
  // Long enough that waiting for the deadline would show as a hang.
  await f.setup({ startTimeoutMs: 60_000 });
});

afterAll(async () => {
  await f.teardown();
});

async function pendingStart(team: string, runId: string): Promise<boolean> {
  const { rows } = await f.fx.admin.query(
    `SELECT 1 FROM sandbox_commands
      WHERE team_id = $1 AND run_id = $2 AND kind = 'run.start' AND status = 'pending'`,
    [team, runId],
  );
  return rows.length === 1;
}

describe("run starts at shutdown (KOBE-1176)", () => {
  it("closing a replica ends its run start waiting for a sandbox; another replica delivers it", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    // No sandbox is connected: replica 0's start waits for one.
    const runId = await f.message(w.owner, threadId, "wait for me", 0);
    await waitFor(() => pendingStart(w.team, runId), "the run.start command");

    const r0 = f.fx.replica(0).deps;
    const started = Date.now();
    await r0.close();
    // Shutdown does not hang on the start (well inside the drain bound and the pod's grace).
    expect(Date.now() - started).toBeLessThan(5_000);

    // Nothing the orchestrator started outlives the close (before: the start still waited).
    let idle = false;
    void r0.runs.idle().then(() => {
      idle = true;
    });
    await waitFor(() => idle, { timeout: 1_000, description: "replica 0's runs to be idle" });

    // The run keeps what the next server needs: still running, its run.start still pending.
    expect(await f.status(w.team, runId)).toBe("running");
    expect(await pendingStart(w.team, runId)).toBe(true);

    // The sandbox connects to the other replica, which delivers the start; the run completes.
    const ws = await f.connect(w, 1);
    ws.reply(await ws.started(runId), "done");
    await f.until(w.team, runId, "completed");
  });
});
