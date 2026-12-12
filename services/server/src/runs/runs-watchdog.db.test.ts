import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunFixture, piDelta } from "../testing/run-fixture.js";

/**
 * KOBE-994: a message run that stays `running` with no new event past `progressDeadlineMs` (its
 * events stopped at a database cut, its sandbox went quiet) is ended by the run sweep with a
 * visible `no_progress` failure; Pi is told to abort it and the queue moves on.
 */
const f = new RunFixture();

beforeAll(async () => {
  await f.setup();
});

afterAll(async () => {
  await f.teardown();
});

/** Moves the run's start and every event of it two hours back. */
async function age(team: string, runId: string): Promise<void> {
  await f.fx.admin.query(
    `UPDATE runs SET started_at = now() - interval '2 hours' WHERE team_id = $1 AND id = $2`,
    [team, runId],
  );
  await f.fx.admin.query(
    `UPDATE run_events SET created_at = now() - interval '2 hours' WHERE team_id = $1 AND run_id = $2`,
    [team, runId],
  );
}

describe("run watchdog (KOBE-994)", () => {
  it("fails a leased run with no progress past the deadline, aborts Pi and starts the next", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "one");
    const queued = await f.message(w.owner, threadId, "two");
    const start = await ws.started(run);
    ws.event(start, { type: "agent_start" });
    ws.event(start, piDelta("partial"));
    await ws.acked(run);
    await age(w.team, run);

    const result = await f.fx.replica(1).deps.runs.sweep();
    expect(result.stalledRuns.map((s) => s.runId)).toContain(run);
    expect(await f.status(w.team, run)).toBe("failed");
    expect((await f.events(w.team, run)).at(-1)).toMatchObject({
      type: "run.failed",
      payload: { error: { code: "no_progress", message: expect.stringMatching(/progress/) } },
    });
    const stop = await ws.sb.until(() => ws.sb.frames("run.stop").find((s) => s.run_id === run));
    expect(stop.mode).toBe("abort");
    await f.until(w.team, queued, "running");
    const audit = await f.fx.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'run.failed_stalled'`,
      [w.team],
    );
    expect(audit.rows.map((r) => r.target)).toEqual([
      { runId: run, threadId, idleMinutes: expect.any(Number) },
    ]);
    expect(audit.rows[0]?.target.idleMinutes).toBeGreaterThanOrEqual(119);
  });

  it("two replicas sweeping at once fail the run once", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "race");
    await ws.started(run);
    await age(w.team, run);
    await Promise.all([f.fx.replica(0).deps.runs.sweep(), f.fx.replica(1).deps.runs.sweep()]);
    expect(await f.status(w.team, run)).toBe("failed");
    expect((await f.types(w.team, run)).filter((t) => t === "run.failed")).toHaveLength(1);
    expect((await f.auditActions(w.team)).filter((a) => a === "run.failed_stalled")).toHaveLength(
      1,
    );
  });

  it("leaves a run with a stop pending to the stop sweep", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "stopping");
    await ws.started(run);
    await f.fx.admin.query(
      `UPDATE runs SET stop_mode = 'after_step', stop_requested_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, run],
    );
    await age(w.team, run);
    const result = await f.fx.replica(1).deps.runs.sweep();
    expect(result.stalledRuns.map((s) => s.runId)).not.toContain(run);
    expect(await f.status(w.team, run)).toBe("running");
  });

  it("in a Workspace pending deletion: fails the stalled run, starts nothing queued", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "one");
    const queued = await f.message(w.owner, threadId, "two");
    await ws.started(run);
    await age(w.team, run);
    await f.fx.admin.query(`SET session_replication_role = replica`);
    try {
      await f.fx.admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = $1`, [w.team]);
    } finally {
      await f.fx.admin.query(`SET session_replication_role = origin`);
    }
    const result = await f.fx.replica(1).deps.runs.sweep();
    expect(result.stalledRuns).toContainEqual({
      teamId: w.team,
      runId: run,
      threadId,
      advance: false,
    });
    expect(await f.status(w.team, run)).toBe("failed");
    await ws.sb.until(() => ws.sb.frames("run.stop").find((s) => s.run_id === run));
    await f.fx.replica(1).deps.runs.idle();
    expect(await f.status(w.team, queued)).toBe("queued");
  });

  it("keeps a run whose last event is recent, however long it has run", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "long");
    const start = await ws.started(run);
    ws.event(start, { type: "agent_start" });
    await ws.acked(run);
    await age(w.team, run);
    ws.event(start, piDelta("still going"));
    await ws.acked(run);

    const result = await f.fx.replica(1).deps.runs.sweep();
    expect(result.stalledRuns.map((s) => s.runId)).not.toContain(run);
    expect(await f.status(w.team, run)).toBe("running");
    ws.reply(start, "done");
    await f.until(w.team, run, "completed");
  });

  it("leaves a run waiting for an approval alone", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const run = await f.message(w.owner, threadId, "approve me");
    await ws.started(run);
    await f.fx.admin.query(
      `UPDATE runs SET status = 'waiting_approval' WHERE team_id = $1 AND id = $2`,
      [w.team, run],
    );
    await age(w.team, run);
    const result = await f.fx.replica(1).deps.runs.sweep();
    expect(result.stalledRuns.map((s) => s.runId)).not.toContain(run);
    expect(await f.status(w.team, run)).toBe("waiting_approval");
  });
});
