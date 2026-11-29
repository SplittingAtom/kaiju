import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { quoteIdent, TEAM_TABLES, withTeam, type KaijuTx } from "@kaiju/db";
import { metrics } from "@kaiju/telemetry";
import { runWithAuditContext } from "../audit/context.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { recordFailure, runDeletionPass, type DeletionJobDeps } from "./deletion-job.js";
import { parseProgress, type DeletionUnit } from "./progress.js";
import { confirmDeletion } from "./store.js";

/**
 * KOBE-793 (DW-6, spec delete-workspace §5.7, §5.16): the `workspace-deletion` job against
 * Workspaces seeded with a row in every team table (the cross-team probe fixtures), next to a
 * live Workspace whose rows are counted before and after.
 */
let h: Harness;
let adminId = "";
let live = "";
let liveBefore: Record<string, number> = {};

type Fixture = (tx: KaijuTx, teamId: string) => Promise<void>;
let fixtures: Readonly<Record<string, Fixture>> = {};

async function probeFixtures(): Promise<Readonly<Record<string, Fixture>>> {
  const path = fileURLToPath(
    new URL("../../../../packages/db/src/testing/probe-fixtures/index.ts", import.meta.url),
  );
  const mod = (await import(path)) as { PROBE_FIXTURES: Readonly<Record<string, Fixture>> };
  return mod.PROBE_FIXTURES;
}

async function asReplica(text: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

/** Halt emails to the test's Site admin about the Workspace named `name`. */
async function haltMails(name: string): Promise<string[]> {
  await h.deps.background.idle();
  return h.mailer
    .to("admin@dw6.test")
    .filter((m) => m.subject.includes(`deletion of the ${name} workspace stopped`))
    .map((m) => m.text);
}

/** A Workspace with a row in every team table (plus `extra` rows of some), named `name`. */
async function seed(name: string, extra: Partial<Record<string, number>> = {}): Promise<string> {
  const id = randomUUID();
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [
    id,
    `dj-${id.slice(0, 8)}`,
    name,
  ]);
  for (const table of TEAM_TABLES) {
    const fixture = fixtures[table];
    if (!fixture) throw new Error(`no probe fixture for ${table}`);
    for (let n = 0; n <= (extra[table] ?? 0); n++) {
      await withTeam(h.deps.database.db, id, (tx) => fixture(tx, id));
    }
  }
  return id;
}

/** Approved, grace period over (`delete_after` passed): due for the job. */
async function makeDue(id: string, deleteAfter = "now() - interval '1 minute'"): Promise<void> {
  await asReplica(
    `UPDATE teams SET state = 'pending_deletion', deletion_requested_by = $2,
            deletion_requested_at = now() - interval '31 days', deletion_reason = 'probe reason',
            deletion_rule = 'two_admins', deletion_approved_by = $2, deletion_self_approved = true,
            deletion_approved_at = now() - interval '30 days', delete_after = ${deleteAfter}
      WHERE id = $1`,
    [id, adminId],
  );
}

async function counts(teamId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TEAM_TABLES) {
    const { rows } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${quoteIdent(t)} WHERE team_id = $1`,
      [teamId],
    );
    out[t] = rows[0]?.n ?? 0;
  }
  return out;
}

const total = async (teamId: string) =>
  Object.values(await counts(teamId)).reduce((a, b) => a + b, 0);

async function teamRow(id: string) {
  const { rows } = await h.admin.query<{ state: string; deletion_progress: unknown }>(
    `SELECT state, deletion_progress FROM teams WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new Error("no team");
  return { state: row.state, progress: parseProgress(row.deletion_progress) };
}

async function audit(teamId: string) {
  const { rows } = await h.admin.query<{ action: string; target: Record<string, unknown> }>(
    `SELECT action, target FROM audit_log
      WHERE team_id = $1 AND action LIKE 'governance.workspace_deletion.%' ORDER BY seq`,
    [teamId],
  );
  return rows;
}

/** `kaiju_workspace_deletions{state}` equals the rows (KOBE-797). */
async function expectStateGauge(): Promise<void> {
  const { rows } = await h.admin.query<{ state: string; n: number }>(
    `SELECT CASE WHEN state = 'active' THEN 'requested' ELSE state::text END AS state,
            count(*)::int AS n
       FROM teams WHERE state <> 'active' OR deletion_requested_by IS NOT NULL GROUP BY 1`,
  );
  const want = new Map(rows.map((r) => [r.state, r.n]));
  expect(want.get("deleting") ?? 0).toBeGreaterThan(0);
  for (const state of ["requested", "pending_deletion", "deleting", "deleted"]) {
    expect(await metrics.value("kaiju_workspace_deletions", { state }), state).toBe(
      want.get(state) ?? 0,
    );
  }
}

interface Line {
  level: string;
  obj: Record<string, unknown>;
  msg: string;
}

function recorder() {
  const lines: Line[] = [];
  const at =
    (level: string) =>
    (obj: unknown, msg?: string): void => {
      lines.push(
        typeof obj === "string"
          ? { level, obj: {}, msg: obj }
          : { level, obj: obj as Record<string, unknown>, msg: msg ?? "" },
      );
    };
  return { lines, log: { info: at("info"), warn: at("warn"), error: at("error") } };
}

let clock = Date.now();
function deps(more: Partial<DeletionJobDeps> = {}): DeletionJobDeps & { lines: Line[] } {
  const r = recorder();
  return {
    db: h.deps.database.db,
    runs: h.deps.runs,
    hibernator: h.deps.teamHibernator,
    log: r.log as unknown as DeletionJobDeps["log"],
    now: () => new Date(clock),
    batchRows: 2,
    mail: h.deps,
    lines: r.lines,
    ...more,
  };
}

const asAdmin = <T>(fn: () => Promise<T>) =>
  runWithAuditContext({ actor: { kind: "user", id: adminId }, ip: null, userAgent: null }, fn);

async function placeHold(teamId: string): Promise<string> {
  const id = randomUUID();
  await asReplica(
    `INSERT INTO legal_holds (id, team_id, reason, status, placed_by, approved_by, approved_at,
                              self_approved)
     VALUES ($1, $2, 'probe hold', 'active', $3, $3, now(), true)`,
    [id, teamId, adminId],
  );
  return id;
}

async function releaseHold(holdId: string): Promise<void> {
  await asReplica(
    `UPDATE legal_holds SET status = 'released', release_requested_by = $2,
            release_requested_at = now(), release_reason = 'probe done', released_by = $2,
            released_at = now(), release_self_approved = true
      WHERE id = $1`,
    [holdId, adminId],
  );
}

beforeAll(async () => {
  h = await openHarness();
  adminId = await h.createUser("admin@dw6.test", "admin");
  fixtures = await probeFixtures();
  live = await seed("Live workspace");
  // Review M2: the probe's in-flight run (no lease) is what the harness's own run sweeper
  // recovers, on its timer, in every team. Ended here, the live Workspace holds nothing any
  // background job acts on, so its counts change only if the deletion job touches it.
  await asReplica(
    `UPDATE runs SET status = 'completed', ended_at = now(), started_at = COALESCE(started_at, now()),
            queue_pos = NULL, stop_mode = NULL, stop_requested_at = NULL
      WHERE team_id = $1 AND ended_at IS NULL`,
    [live],
  );
  liveBefore = await counts(live);
}, 300_000);

afterAll(async () => {
  expect(await counts(live), "the live Workspace's rows (ac-5)").toEqual(liveBefore);
  await h?.close();
});

describe("the workspace-deletion job (KOBE-793)", () => {
  it("moves a due Workspace to deleting and empties every team table in bounded batches (ac-1, ac-4, ac-5)", async () => {
    const going = await seed("Secret Project Falcon", { team_invitations: 5, schedules: 4 });
    await makeDue(going);
    // Not due: grace still running; held: a hold blocks the move (the guard would refuse it too).
    const early = await seed("Early");
    await makeDue(early, "now() + interval '1 day'");
    const held = await seed("Held");
    await makeDue(held);
    await placeHold(held);
    const units: string[] = [];
    const rowsBefore = await metrics.value("kaiju_workspace_deletion_rows_total", {
      phase: "threads",
    });
    const d = deps({ beforeCommit: (u: DeletionUnit) => void units.push(u.key) });
    const pass = await runDeletionPass(d);
    expect(pass).toMatchObject({ status: "ran", started: 1 });
    expect((await teamRow(early)).state).toBe("pending_deletion");
    expect((await teamRow(held)).state).toBe("pending_deletion");

    const row = await teamRow(going);
    expect(row.state).toBe("deleting");
    expect(row.progress).toMatchObject({
      unit: "step:object-storage",
      waiting: "object-storage",
      failures: 0,
      halted: null,
    });
    const left = Object.entries(await counts(going)).filter(
      ([t, n]) => n > 0 && t !== "retention_blob_deletions",
    );
    expect(left).toEqual([]);
    expect(await counts(live)).toEqual(liveBefore);

    // The legal-hold lock comes first in every batch; batches stay within the limit.
    const batches = d.lines.filter((l) => l.msg === "workspace deletion batch");
    const invitations = batches.filter((l) => l.obj.table === "team_invitations");
    expect(invitations.length).toBeGreaterThanOrEqual(3);
    expect(invitations.every((l) => Number(l.obj.rows) <= 2)).toBe(true);
    expect(units.filter((u) => u === "table:team_invitations").length).toBe(invitations.length);
    // One line per batch: ids, step, table and counts; never names or content.
    for (const l of batches) {
      expect(Object.keys(l.obj).sort()).toEqual(
        ["ms", "objects", "rows", "step", "table", "team_id"].sort(),
      );
    }
    expect(JSON.stringify(d.lines)).not.toMatch(/Falcon|dj-/);
    expect(
      await metrics.value("kaiju_workspace_deletion_rows_total", { phase: "threads" }),
    ).toBeGreaterThan(rowsBefore);

    const events = await audit(going);
    expect(events[0]).toMatchObject({
      action: "governance.workspace_deletion.started",
      target: { rule: "two_admins" },
    });
    expect(
      events
        .filter((e) => e.action === "governance.workspace_deletion.step_completed")
        .map((e) => e.target.step),
    ).toEqual([
      "freeze",
      "memberships",
      "files",
      "threads",
      "projects",
      "semantic_memory",
      "agents_skills",
      "schedules_notifications",
      "scratchspace",
      "usage_budgets",
      "settings",
    ]);

    // Waiting at the object storage step (DW-7): later passes do nothing more, quietly.
    const again = deps();
    await runDeletionPass(again);
    expect(again.lines.filter((l) => l.obj.team_id === going)).toEqual([]);
  }, 300_000);

  it("resumes from deletion_progress after a stop and a leader killed mid-step (ac-2)", async () => {
    const going = await seed("Resume", { threads: 6 });
    await makeDue(going);
    let n = 0;
    // First leader: stops between batches inside the threads step.
    const first = deps({
      beforeCommit: (u: DeletionUnit) => {
        if (u.key === "table:threads") n += 1;
      },
    });
    await runDeletionPass(first, { stop: () => n >= 1 });
    const stopped = await teamRow(going);
    expect(stopped.progress.unit).toBe("table:threads");
    const threadsAfterStop = (await counts(going)).threads;
    expect(threadsAfterStop).toBeGreaterThan(0);

    // Second leader: killed inside a batch, after its deletes and before its commit.
    const killed = deps({
      beforeCommit: (u: DeletionUnit) => {
        if (u.key === "table:threads") throw new Error("leader killed");
      },
    });
    await runDeletionPass(killed);
    const afterKill = await teamRow(going);
    expect((await counts(going)).threads).toBe(threadsAfterStop);
    expect(afterKill.progress.unit).toBe("table:threads");
    expect(afterKill.progress.rows).toEqual(stopped.progress.rows);

    // A new leader after the backoff: resumes where the progress says, ends with nothing left.
    clock += 2 * 60_000;
    const next = deps();
    await runDeletionPass(next);
    expect(next.lines.filter((l) => l.level === "error")).toEqual([]);
    const done = await teamRow(going);
    expect(done.progress).toMatchObject({
      unit: "step:object-storage",
      failures: 0,
      lastError: null,
    });
    const left = Object.entries(await counts(going)).filter(
      ([t, n]) => n > 0 && t !== "retention_blob_deletions",
    );
    expect(left).toEqual([]);
  }, 300_000);

  it("halts on a hold approved mid-deletion and resumes only after release and confirmation (ac-3)", async () => {
    const going = await seed("Hold", { threads: 4 });
    await makeDue(going);
    let n = 0;
    await runDeletionPass(
      deps({
        beforeCommit: (u: DeletionUnit) => {
          if (u.key === "table:threads") n += 1;
        },
      }),
      { stop: () => n >= 1 },
    );
    const hold = await placeHold(going);
    const before = await total(going);
    await runDeletionPass(deps());
    let row = await teamRow(going);
    expect(row.progress).toMatchObject({ halted: "legal_hold", unit: "table:threads" });
    expect(await total(going)).toBe(before);
    expect((await audit(going)).at(-1)).toMatchObject({
      action: "governance.workspace_deletion.halted",
      target: { reason: "legal_hold", step: "threads" },
    });
    expect(await metrics.value("kaiju_workspace_deletion_halted", { reason: "legal_hold" })).toBe(
      1,
    );
    // KOBE-797: Workspaces by deletion state, counted from the rows on the same pass.
    await expectStateGauge();
    // Site admins see the halt in the deletion's GET.
    const browser = await h.signIn("admin@dw6.test");
    const view = await browser.get(`/v1/site/teams/${going}/deletion`);
    expect(view.status).toBe(200);
    expect(view.json.deletion.progress).toMatchObject({
      step: "threads",
      halted: "legal_hold",
      failures: 0,
      lastError: null,
    });
    // Not while the hold still covers it: the guard would refuse the confirmation.
    expect(view.json.deletion.actions.confirm).toBe(false);
    // Site admins are emailed once per halt (review M3), not on every tick.
    await runDeletionPass(deps());
    const mails = await haltMails("Hold");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatch(/legal hold/);
    expect(mails[0]).not.toMatch(/dj-/);

    // Released, but not confirmed again: still halted.
    await releaseHold(hold);
    await runDeletionPass(deps());
    expect((await teamRow(going)).progress.halted).toBe("legal_hold");
    expect(await total(going)).toBe(before);
    // Released: the panel offers Confirm deletion to resume it.
    const resumable = await browser.get(`/v1/site/teams/${going}/deletion`);
    expect(resumable.json.deletion.actions.confirm).toBe(true);

    const confirmed = await asAdmin(() =>
      confirmDeletion(h.deps.database.db, { teamId: going, by: adminId }),
    );
    expect(confirmed.ok).toBe(true);
    await runDeletionPass(deps());
    row = await teamRow(going);
    expect(row.progress).toMatchObject({ halted: null, unit: "step:object-storage" });
    expect(await metrics.value("kaiju_workspace_deletion_halted", { reason: "legal_hold" })).toBe(
      0,
    );
  }, 300_000);

  it("halts after 10 failures in a row and goes on after a confirmation (ac-3)", async () => {
    const going = await seed("Failing");
    await makeDue(going);
    const failing = () =>
      deps({
        beforeCommit: (u: DeletionUnit) => {
          if (u.key === "table:schedules") throw new Error("schedules keep failing");
        },
      });
    for (let i = 1; i <= 10; i++) {
      await runDeletionPass(failing());
      const p = (await teamRow(going)).progress;
      expect(p.failures).toBe(i);
      expect(p.lastError).toMatchObject({
        step: "schedules-notifications",
        message: "unexpected error (Error)",
      });
      // Within the backoff nothing runs.
      const quiet = failing();
      await runDeletionPass(quiet);
      expect((await teamRow(going)).progress.failures).toBe(i);
      clock += 2 * 3_600_000;
    }
    expect((await teamRow(going)).progress.halted).toBe("failed");
    const halted = await audit(going);
    expect(halted.at(-1)).toMatchObject({
      action: "governance.workspace_deletion.halted",
      target: { reason: "failure", step: "schedules_notifications" },
    });
    await runDeletionPass(failing());
    expect((await teamRow(going)).progress.failures).toBe(10);
    const mails = await haltMails("Failing");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatch(/failed 10 times in a row/);
    // A second leader that read the row before the halt: its failure changes nothing (review L6).
    const halts = (await audit(going)).filter(
      (e) => e.action === "governance.workspace_deletion.halted",
    ).length;
    await recordFailure(deps(), going, "schedules-notifications", new Error("late leader"));
    expect((await teamRow(going)).progress).toMatchObject({ halted: "failed", failures: 10 });
    expect(
      (await audit(going)).filter((e) => e.action === "governance.workspace_deletion.halted"),
    ).toHaveLength(halts);
    expect(await haltMails("Failing")).toHaveLength(1);

    const confirmed = await asAdmin(() =>
      confirmDeletion(h.deps.database.db, { teamId: going, by: adminId }),
    );
    expect(confirmed.ok).toBe(true);
    await runDeletionPass(deps());
    expect((await teamRow(going)).progress).toMatchObject({
      halted: null,
      failures: 0,
      unit: "step:object-storage",
    });
  }, 600_000);

  it("starts over at the freeze check when the recorded step left the plan, without spinning (review M1)", async () => {
    const going = await seed("Upgraded");
    await makeDue(going);
    let n = 0;
    await runDeletionPass(
      deps({
        beforeCommit: (u: DeletionUnit) => {
          if (u.key === "table:threads") n += 1;
        },
      }),
      { stop: () => n >= 1 },
    );
    // An upgrade renamed the table this Workspace was on.
    await h.admin.query(
      `UPDATE teams SET deletion_progress = jsonb_set(deletion_progress, '{unit}', '"table:gone"')
        WHERE id = $1`,
      [going],
    );
    const units: string[] = [];
    const d = deps({ beforeCommit: (u: DeletionUnit) => void units.push(u.key) });
    const started = Date.now();
    await runDeletionPass(d);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(units).toEqual([]);
    expect((await teamRow(going)).progress).toMatchObject({
      unit: "freeze",
      failures: 1,
      lastError: { step: "plan" },
    });
    // After the backoff it starts over and finishes.
    clock += 2 * 60_000;
    await runDeletionPass(deps());
    expect((await teamRow(going)).progress).toMatchObject({
      unit: "step:object-storage",
      failures: 0,
    });
    const left = Object.entries(await counts(going)).filter(
      ([t, c]) => c > 0 && t !== "retention_blob_deletions",
    );
    expect(left).toEqual([]);
  }, 300_000);

  it("treats rows held by another transaction as busy: no failure reset, no batch (review L2)", async () => {
    const going = await seed("Busy");
    await makeDue(going);
    await runDeletionPass(deps(), { stop: () => true }); // started, no batch yet
    expect((await teamRow(going)).state).toBe("deleting");
    await h.admin.query(
      `UPDATE teams SET deletion_progress = deletion_progress
              || '{"failures": 2, "unit": "table:team_invitations"}'::jsonb
        WHERE id = $1`,
      [going],
    );
    const locker = new pg.Client({ connectionString: h.adminUrl });
    await locker.connect();
    try {
      await locker.query("BEGIN");
      await locker.query(`SELECT 1 FROM team_invitations WHERE team_id = $1 FOR UPDATE`, [going]);
      await runDeletionPass(deps());
      const p = (await teamRow(going)).progress;
      expect(p.unit).toBe("table:team_invitations");
      expect(p.failures).toBe(2);
      expect(p.busySince).not.toBeNull();
    } finally {
      await locker.query("ROLLBACK");
      await locker.end();
    }
    clock += 2 * 3_600_000;
    await runDeletionPass(deps());
    expect((await teamRow(going)).progress).toMatchObject({
      unit: "step:object-storage",
      failures: 0,
      busySince: null,
    });
  }, 300_000);

  it("does nothing while KAIJU_RETENTION_PAUSED is set (ac-4)", async () => {
    const going = await seed("Paused");
    await makeDue(going);
    const before = await total(going);
    expect(await runDeletionPass(deps({ paused: true }))).toMatchObject({ status: "paused" });
    expect((await teamRow(going)).state).toBe("pending_deletion");
    expect(await total(going)).toBe(before);
    // Clean up for the next suites: let it run to the waiting step.
    await runDeletionPass(deps());
    expect((await teamRow(going)).state).toBe("deleting");
  }, 300_000);
});
