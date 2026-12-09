import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { logger } from "../logger.js";
import { RetentionJob } from "../retention/job.js";
import { createPgReconcileLock } from "../sandbox/reconcile-lock.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { FAST_INTERVAL_MS, type CheckStatus, type SystemCheckDef } from "./checks.js";
import { createJobRunRecorder, readJobRuns, recordJobRun } from "./job-runs.js";
import { readLatestHealth, STALE_LABEL } from "./latest.js";
import { SYSTEM_HEALTH_LOCK, SystemHealthRunner, sweepHealthTransitions } from "./runner.js";

/**
 * KOBE-928 (System health SH-1, ac-2 and ac-3): one replica at a time runs the checks under an
 * advisory lock and records the latest result per check and each status change; a second replica
 * runs no check; background jobs record their passes.
 */
let h: Harness;
beforeAll(async () => {
  h = await openHarness();
});
afterAll(async () => {
  await h?.close();
});

const silent = { warn: () => undefined, debug: () => undefined };
const T0 = new Date("2026-12-01T10:00:00Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

/** A check whose status the test sets; counts its runs. */
function fakeCheck(id: string) {
  const state = { status: "green" as CheckStatus, runs: 0 };
  const def: SystemCheckDef = {
    id,
    title: id,
    card: "services",
    intervalMs: FAST_INTERVAL_MS,
    href: null,
    docs: "/docs/admin/system-health#x",
    threshold: () => null,
    run: async () => {
      state.runs += 1;
      return { status: state.status, label: `is ${state.status}`, value: "1" };
    },
  };
  return { def, state };
}

function runner(checks: SystemCheckDef[], now: () => Date) {
  return new SystemHealthRunner({
    db: h.deps.database.db,
    lock: createPgReconcileLock(h.deps.database.pool, () => undefined, SYSTEM_HEALTH_LOCK),
    log: silent,
    checks,
    now,
    providerCalls: async () => ({ calls: 0, errors: 0 }),
  });
}

beforeEach(async () => {
  await h.admin.query(`DELETE FROM system_health_latest`);
  await h.admin.query(`DELETE FROM system_health_transitions`);
  await h.admin.query(`DELETE FROM system_job_runs`);
});

describe("System health runner (ac-2)", () => {
  it("writes the latest result per check and a transition for each status change only", async () => {
    const a = fakeCheck("alpha");
    let now = T0;
    const r = runner([a.def], () => now);
    expect(await r.tick()).toEqual({ ran: true, checked: ["alpha"] });
    now = plus(FAST_INTERVAL_MS);
    expect(await r.tick()).toEqual({ ran: true, checked: ["alpha"] });
    a.state.status = "red";
    now = plus(2 * FAST_INTERVAL_MS);
    await r.tick();
    const latest = await h.admin.query(
      `SELECT status, label, value, reason, checked_at, changed_at FROM system_health_latest WHERE check_id = 'alpha'`,
    );
    expect(latest.rows[0]).toMatchObject({
      status: "red",
      label: "is red",
      value: "1",
      reason: null,
    });
    expect((latest.rows[0].changed_at as Date).toISOString()).toBe(now.toISOString());
    const transitions = await h.admin.query(
      `SELECT from_status, to_status FROM system_health_transitions WHERE check_id = 'alpha' ORDER BY at`,
    );
    expect(transitions.rows).toEqual([
      { from_status: null, to_status: "green" },
      { from_status: "green", to_status: "red" },
    ]);
  });

  it("stores an unknown answer's reason", async () => {
    const a = fakeCheck("alpha");
    a.state.status = "unknown";
    await runner([a.def], () => T0).tick();
    const { rows } = await h.admin.query(`SELECT reason FROM system_health_latest`);
    expect(rows).toEqual([{ reason: "is unknown" }]);
  });

  // KOBE-948: the stored status enum takes not_configured; its label is kept as the reason.
  it("stores a not_configured answer with its reason and its transitions", async () => {
    const a = fakeCheck("alpha");
    let now = T0;
    const r = runner([a.def], () => now);
    a.state.status = "not_configured";
    await r.tick();
    expect((await h.admin.query(`SELECT status, reason FROM system_health_latest`)).rows).toEqual([
      { status: "not_configured", reason: "is not_configured" },
    ]);
    a.state.status = "green";
    now = plus(FAST_INTERVAL_MS);
    await r.tick();
    const t = await h.admin.query(
      `SELECT from_status, to_status FROM system_health_transitions ORDER BY at`,
    );
    expect(t.rows).toEqual([
      { from_status: null, to_status: "not_configured" },
      { from_status: "not_configured", to_status: "green" },
    ]);
    const latest = await readLatestHealth(h.deps.database.db, now, [a.def]);
    expect(latest.map((l) => l.status)).toEqual(["green"]);
  });

  it("refuses a status outside the enum", async () => {
    await expect(
      h.admin.query(
        `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
         VALUES ('beta', 'purple', 'x', now(), now())`,
      ),
    ).rejects.toThrow(/system_health_latest_status/);
  });

  it("runs no check on a second replica: not while the lock is held, nor right after a pass", async () => {
    const a = fakeCheck("alpha");
    const first = runner([a.def], () => T0);
    const second = runner([a.def], () => plus(1_000));
    // Another replica holds the lock (a pass in flight elsewhere).
    const holder = new pg.Client({ connectionString: h.adminUrl });
    await holder.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [SYSTEM_HEALTH_LOCK]);
      expect(await second.tick()).toEqual({ ran: false });
      await holder.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [
        SYSTEM_HEALTH_LOCK,
      ]);
    } finally {
      await holder.end();
    }
    expect(a.state.runs).toBe(0);
    expect(await first.tick()).toEqual({ ran: true, checked: ["alpha"] });
    // The second replica gets the lock a second later: nothing is due.
    expect(await second.tick()).toEqual({ ran: true, checked: [] });
    expect(a.state.runs).toBe(1);
  });

  it("answers a stale result as unknown when no replica has run the checks since", async () => {
    const a = fakeCheck("alpha");
    await runner([a.def], () => T0).tick();
    expect(await readLatestHealth(h.deps.database.db, plus(1_000), [a.def])).toMatchObject([
      { id: "alpha", status: "green", label: "is green", value: "1" },
    ]);
    expect(
      await readLatestHealth(h.deps.database.db, plus(3 * FAST_INTERVAL_MS + 1), [a.def]),
    ).toMatchObject([{ id: "alpha", status: "unknown", label: STALE_LABEL }]);
  });

  it("keeps 30 days of transitions (D8)", async () => {
    await h.admin.query(
      `INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
       VALUES ('alpha', NULL, 'green', $1), ('alpha', 'green', 'red', $2)`,
      [plus(-31 * 86_400_000), plus(-29 * 86_400_000)],
    );
    expect(await sweepHealthTransitions(h.deps.database.db, T0)).toBe(1);
    const { rows } = await h.admin.query(`SELECT to_status FROM system_health_transitions`);
    expect(rows).toEqual([{ to_status: "red" }]);
  });
});

describe("background job record (ac-3)", () => {
  it("records starts, successes and failures in a row, with a fixed error class", async () => {
    const db = h.deps.database.db;
    let now = T0;
    const rec = createJobRunRecorder(db, silent, () => now);
    await rec.track("audit-anchor", 300, async () => "ok");
    const boom = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:5432"), {
      code: "ECONNREFUSED",
    });
    for (let i = 1; i <= 2; i += 1) {
      now = plus(i * 300_000);
      await expect(
        rec.track("audit-anchor", 300, async () => {
          throw boom;
        }),
      ).rejects.toBe(boom);
    }
    const [row] = await readJobRuns(db);
    expect(row).toEqual({
      job: "audit-anchor",
      intervalS: 300,
      lastStartedAt: plus(600_000),
      lastSucceededAt: T0,
      lastFailedAt: plus(600_000),
      failuresInRow: 2,
      lastErrorClass: "network",
    });
    now = plus(900_000);
    await rec.track("audit-anchor", 300, async () => undefined);
    expect((await readJobRuns(db))[0]).toMatchObject({ failuresInRow: 0, lastSucceededAt: now });
  });

  it("keeps the latest time when replicas report out of order", async () => {
    const db = h.deps.database.db;
    await recordJobRun(db, "connector-refresh", 3600, { phase: "succeeded" }, plus(10_000));
    await recordJobRun(db, "connector-refresh", 3600, { phase: "succeeded" }, T0);
    expect((await readJobRuns(db))[0]?.lastSucceededAt).toEqual(plus(10_000));
  });

  it("never fails the job when the record cannot be written", async () => {
    const warns: unknown[] = [];
    const broken = {
      execute: async () => {
        throw new Error("db down");
      },
    } as unknown as typeof h.deps.database.db;
    const rec = createJobRunRecorder(broken, { warn: (o: unknown) => warns.push(o) });
    await expect(rec.track("audit-pii", 3600, async () => 7)).resolves.toBe(7);
    // Warned once for the job, not per write.
    expect(warns).toHaveLength(1);
  });
});

describe("the nightly retention pass (D8, ac-3)", () => {
  it("drops transitions past 30 days and records its three retention jobs", async () => {
    const db = h.deps.database.db;
    await h.admin.query(
      `INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
       VALUES ('alpha', NULL, 'green', now() - interval '40 days'), ('alpha', 'green', 'red', now())`,
    );
    const job = new RetentionJob({
      db,
      pool: h.deps.database.pool,
      logger,
      hourUtc: new Date().getUTCHours(),
      jobRuns: createJobRunRecorder(db, silent),
    });
    expect(await job.tick(true)).toBe("ran");
    const { rows } = await h.admin.query(`SELECT to_status FROM system_health_transitions`);
    expect(rows).toEqual([{ to_status: "red" }]);
    const runs = await readJobRuns(db);
    expect(
      runs.map((r) => [r.job, r.intervalS, r.failuresInRow, r.lastSucceededAt !== null]),
    ).toEqual([
      ["retention-file-versions", 86_400, 0, true],
      ["retention-memory", 86_400, 0, true],
      ["retention-table-sweeps", 86_400, 0, true],
    ]);
  });
});
