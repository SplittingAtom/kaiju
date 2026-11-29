import {
  JOB_STATEMENT_TIMEOUT,
  SYSTEM_ACTOR,
  isLegalHoldViolation,
  isLockConflict,
  lockLegalHolds,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { kaijuMetrics, secondsSince, timeJob } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import type { ServerDeps } from "../deps.js";
import { auditTimeout } from "../retention/locks.js";
import type { ServerRunOrchestrator } from "../runs/orchestrator.js";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import type { TeamHibernator } from "./hibernate.js";
import { mailDeletionAdmins, type JobAdminMail } from "./notify.js";
import {
  afterBusy,
  afterFailure,
  afterSuccess,
  auditStep,
  deletionUnits,
  errorSummary,
  halt,
  initialProgress,
  isKnownUnit,
  parseProgress,
  readiness,
  restartUnknownUnit,
  resumed,
  unitIndex,
  type DeletionProgress,
  type DeletionUnit,
  type KubernetesProgress,
  type LaterStep,
} from "./progress.js";
import { takeSnapshot } from "./snapshot.js";
import { BATCH_ROWS, tableBatch, type BatchResult } from "./table-steps.js";

/**
 * The `workspace-deletion` job (KOBE-793, spec delete-workspace §5.7, §5.16, D7, D21): one replica
 * at a time (leader lock `kaiju.workspace-deletion`), every minute.
 *
 * 1. Workspaces pending deletion past `delete_after`, with no requested or active hold and no hold
 *    released since the last confirmation, move to `deleting` through the `teams` guard (which
 *    checks all of that again and refuses otherwise).
 * 2. Workspaces in `deleting` run their steps, one Workspace at a time, for at most 10 minutes per
 *    tick: step 1 (freeze check: runs cancelled, sandboxes stopped), then the table steps 2-11 in
 *    plan order. Every batch is one short `withTeam` transaction: `lock_timeout` 5 s, the job
 *    statement timeout, the legal-hold lock first, then the `teams` row (FOR UPDATE: the cursor is
 *    exact even if two replicas overlap), a hold check, at most 5,000 rows, and the new progress
 *    (with the step's audit row when it completes) written in the same transaction.
 * 3. Object storage (DW-7), Kubernetes (DW-8), site-level settlement and verification (DW-9) are
 *    {@link LaterStepHandler} hooks; without one the Workspace waits at that step, in `deleting`.
 *
 * A hold found by a batch halts the Workspace (`halted: legal_hold`); 10 failures in a row halt it
 * (`halted: failed`), with backoff from 1 minute doubling to 1 hour before that. A halt ends with
 * a renewed confirmation (`/confirm`, after the hold is released). KAIJU_RETENTION_PAUSED pauses
 * the job. One log line per batch, with ids, step, table and counts only.
 */
export const WORKSPACE_DELETION_LOCK = "kaiju.workspace-deletion";
export const WORKSPACE_DELETION_MS = 60_000;
/** Time spent on deletions per tick (§5.7). */
export const WORKSPACE_DELETION_BUDGET_MS = 10 * 60_000;

/**
 * What the job hands a later step: the progress as it was read, a locked update of it (returns
 * the progress written, undefined when `change` declined or the Workspace left `deleting`), the
 * job's clock, `stop()` (budget or shutdown: stop between batches) and the Site admin alert for a
 * stuck namespace (KOBE-795). A step that writes progress in the same transaction as its work
 * uses {@link lockDeletingTeam} and {@link writeProgress} itself (DW-7).
 */
export interface LaterStepContext {
  readonly progress: DeletionProgress;
  update(
    change: (p: DeletionProgress) => DeletionProgress | undefined,
  ): Promise<DeletionProgress | undefined>;
  alertNamespaceStuck(record: KubernetesProgress): Promise<void>;
  /**
   * Runs `fn` (an irreversible delete outside Postgres) inside a short team transaction locked by
   * {@link lockDeletingTeam} (legal-hold lock, `teams` row FOR UPDATE, hold check); a hold halts
   * the deletion (`legal_hold`) and `fn` never runs (review H1). A hold approval waits for the
   * lock, so none can slip in between the check and `fn`.
   */
  underHoldLock<T>(fn: () => Promise<T>): Promise<T>;
  /** True once the tick's budget is spent or the job is stopping. */
  stop(): boolean;
  now(): Date;
}

/** A later step: returns `done` once the step finished (it records its own progress). */
export type LaterStepHandler = (
  teamId: string,
  ctx: LaterStepContext,
) => Promise<{ readonly done: boolean }>;

export interface DeletionJobDeps {
  readonly db: KaijuDb;
  readonly runs: Pick<ServerRunOrchestrator, "cancelTeamRuns">;
  readonly hibernator: Pick<TeamHibernator, "hibernateTeam">;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** KAIJU_RETENTION_PAUSED (§5.16, D21): nothing starts and nothing is deleted. */
  readonly paused?: boolean;
  readonly now?: () => Date;
  readonly budgetMs?: number;
  /** Rows per batch (tests make it small). */
  readonly batchRows?: number;
  /** DW-7 (object storage), DW-8 (Kubernetes), DW-9 (settlement, verification). */
  readonly laterSteps?: Partial<Record<LaterStep, LaterStepHandler>>;
  /**
   * Emails Site admins once per halt (§5.6, §5.16) through `mailDeletionAdmins`; without it (a
   * process with no mail settings) the halt is in the audit log, the gauge and `GET …/deletion`.
   */
  readonly mail?: Pick<ServerDeps, "database" | "mailer" | "background" | "publicUrl">;
  /** Tests: runs inside every batch's transaction, just before its progress is written. */
  readonly beforeCommit?: (unit: DeletionUnit) => void | Promise<void>;
}

export interface DeletionPassResult {
  readonly status: "ran" | "paused";
  /** Workspaces moved to `deleting` in this pass. */
  readonly started: number;
  /** Workspaces in `deleting` that ran at least one batch. */
  readonly worked: number;
}

/** `busy`: rows held by other transactions; nothing was done (review L2). */
type Outcome = "advanced" | "stop" | "busy";

/** The legal hold found in a batch: the transaction rolls back and the Workspace halts. */
export class HoldFound extends Error {}
/** The Workspace left `deleting` (it cannot, but never act on another state). */
export class NotDeleting extends Error {}

const nowOf = (d: DeletionJobDeps) => d.now?.() ?? new Date();

/** Moves due Workspaces to `deleting`; each in its own transaction, the guard decides. */
async function startDue(d: DeletionJobDeps): Promise<number> {
  const due = await d.db.execute<{ id: string }>(sql`
    -- team-walker-ok: the deletion job's own pick of Workspaces whose grace period ended.
    SELECT id FROM teams
     WHERE state = 'pending_deletion' AND delete_after <= now()
       AND NOT public.workspace_hold_blocks(id)
       AND NOT public.workspace_hold_released_since(
             id, COALESCE(deletion_confirmed_at, deletion_approved_at))
     ORDER BY delete_after, id`);
  let started = 0;
  for (const { id } of due.rows) {
    try {
      await d.db.transaction(async (tx) => {
        const res = await tx.execute<{ deletion_rule: "two_admins" | "owner_only" | null }>(sql`
          UPDATE teams SET state = 'deleting', deletion_progress = ${JSON.stringify(initialProgress())}::jsonb
           WHERE id = ${id} AND state = 'pending_deletion'
          RETURNING deletion_rule`);
        const row = res.rows[0];
        if (!row) return;
        await recordAudit(tx, {
          action: "governance.workspace_deletion.started",
          actor: SYSTEM_ACTOR,
          teamId: id,
          target: { rule: row.deletion_rule ?? "two_admins" },
        });
        started += 1;
      });
      d.log.info({ team_id: id }, "workspace deletion started");
    } catch (err) {
      // The guard refused (a hold or a release raced the pick): the next tick looks again.
      d.log.warn({ team_id: id, code: errorSummary(err).code }, "workspace deletion not started");
    }
  }
  return started;
}

interface TeamRow {
  readonly progress: DeletionProgress;
  readonly confirmedAt: Date | null;
  readonly held: boolean;
  readonly dbNow: Date;
}

async function readTeam(db: KaijuDb | KaijuTx, teamId: string, lock = false) {
  const res = await db.execute<{
    state: string;
    deletion_progress: unknown;
    deletion_confirmed_at: Date | string | null;
    held: boolean;
    db_now: Date | string;
  }>(sql`
    SELECT state, deletion_progress, deletion_confirmed_at,
           public.workspace_hold_blocks(id) AS held, now() AS db_now
      FROM teams WHERE id = ${teamId} ${lock ? sql`FOR UPDATE` : sql``}`);
  const row = res.rows[0];
  if (!row) return undefined;
  return {
    state: row.state,
    progress: parseProgress(row.deletion_progress),
    confirmedAt: row.deletion_confirmed_at ? new Date(row.deletion_confirmed_at) : null,
    held: row.held,
    /** The database's clock: halts are compared with the guard's confirmation stamp. */
    dbNow: new Date(row.db_now),
  };
}

export async function writeProgress(
  tx: KaijuTx,
  teamId: string,
  p: DeletionProgress,
): Promise<void> {
  await tx.execute(sql`
    UPDATE teams SET deletion_progress = ${JSON.stringify(p)}::jsonb
     WHERE id = ${teamId} AND state = 'deleting'`);
}

/** Progress written outside a batch (halts, failures, resumes, waiting) under the row lock. */
async function updateProgress(
  db: KaijuDb,
  teamId: string,
  change: (p: DeletionProgress, row: TeamRow) => DeletionProgress | undefined,
  audit?: (tx: KaijuTx, next: DeletionProgress) => Promise<void>,
): Promise<DeletionProgress | undefined> {
  return db.transaction(async (tx) => {
    const row = await readTeam(tx, teamId, true);
    if (row?.state !== "deleting") return undefined;
    const next = change(row.progress, row);
    if (!next) return undefined;
    await writeProgress(tx, teamId, next);
    await audit?.(tx, next);
    return next;
  });
}

/**
 * The start of every batch, in the caller's `withTeam` transaction: `lock_timeout` 5 s, the job
 * statement timeout, the legal-hold lock (shared), then the `teams` row FOR UPDATE (overlapping
 * leaders serialise). Throws {@link NotDeleting} unless the Workspace is `deleting`, and
 * {@link HoldFound} while a requested or active hold covers it (the job halts it). Returns the
 * progress, to be written back with {@link writeProgress} in the same transaction.
 */
export async function lockDeletingTeam(tx: KaijuTx, teamId: string): Promise<DeletionProgress> {
  // Before the hold lock: a pending hold approval must not make a batch wait without bound.
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '5s'`));
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${JOB_STATEMENT_TIMEOUT}'`));
  await lockLegalHolds(tx);
  const row = await readTeam(tx, teamId, true);
  if (row?.state !== "deleting") throw new NotDeleting();
  if (row.held) throw new HoldFound();
  return row.progress;
}

/**
 * One batch of `unit` in its own team transaction (see the module comment). `work` runs after
 * the hold check; the progress moves on when it says the unit is done.
 */
async function batch(
  d: DeletionJobDeps,
  teamId: string,
  unit: DeletionUnit,
  work: (tx: KaijuTx) => Promise<BatchResult>,
): Promise<{
  readonly result: BatchResult;
  readonly progress: DeletionProgress;
  readonly stale?: boolean;
}> {
  return withTeam(d.db, teamId, async (tx) => {
    const p = await lockDeletingTeam(tx, teamId);
    // Another replica moved on meanwhile: nothing to do here, the caller re-reads.
    if (unitIndex(p.unit) !== unitIndex(unit.key) || p.halted) {
      return { result: { rows: 0, done: false }, progress: p, stale: true };
    }
    const result = await work(tx);
    // Nothing done, rows held elsewhere: no progress write, so failures are never reset by it.
    if (result.busy && result.rows === 0) return { result, progress: p };
    const units = deletionUnits();
    const at = unitIndex(unit.key);
    const next = result.done ? units[at + 1] : unit;
    const rows = { ...p.rows, [unit.step]: (p.rows[unit.step] ?? 0) + result.rows };
    const progress: DeletionProgress = {
      ...afterSuccess(p),
      unit: next?.key ?? unit.key,
      rows,
      waiting: null,
      // KOBE-796: the tombstone's totals, read once before any row goes (kept on a restart).
      snapshot:
        unit.kind === "freeze" && p.snapshot === null
          ? await takeSnapshot(tx, teamId, nowOf(d))
          : p.snapshot,
    };
    await auditTimeout(tx);
    if (result.done && next?.step !== unit.step) {
      await recordAudit(tx, {
        action: "governance.workspace_deletion.step_completed",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { step: auditStep(unit.step), rows: rows[unit.step] ?? 0 },
      });
    }
    await d.beforeCommit?.(unit);
    await writeProgress(tx, teamId, progress);
    return { result, progress };
  });
}

/** {@link LaterStepContext.underHoldLock}: the hold check and lock of a batch around `fn`. */
function underHoldLock<T>(d: DeletionJobDeps, teamId: string, fn: () => Promise<T>): Promise<T> {
  return withTeam(d.db, teamId, async (tx) => {
    await lockDeletingTeam(tx, teamId);
    return fn();
  });
}

/** Step 1: runs that slipped through are cancelled and sandboxes stopped (§5.7). */
async function freeze(d: DeletionJobDeps, teamId: string): Promise<BatchResult> {
  // Each cancelled run is audited (`run.cancelled`, reason workspace_deletion) by the cancel path.
  await d.runs.cancelTeamRuns(teamId, "workspace_deletion");
  const sandboxes = await d.hibernator.hibernateTeam(teamId);
  if (sandboxes.left > 0) {
    // Removed with the namespace (DW-8); nothing waits for them here.
    d.log.warn({ team_id: teamId, left: sandboxes.left }, "workspace deletion: sandboxes running");
  }
  return { rows: 0, done: true };
}

/** Whether the team still has a run the purge would skip (cancel it before the threads step). */
async function pendingRuns(db: KaijuDb, teamId: string): Promise<boolean> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute(sql`
      SELECT 1 FROM runs WHERE team_id = ${teamId}
         AND status IN ('queued', 'running', 'waiting_approval') LIMIT 1`),
  );
  return (res.rowCount ?? 0) > 0;
}

async function haltForHold(d: DeletionJobDeps, teamId: string, step: string): Promise<void> {
  const next = await updateProgress(
    d.db,
    teamId,
    (p, row) => (p.halted === "legal_hold" ? undefined : halt(p, "legal_hold", row.dbNow)),
    async (tx) => {
      await recordAudit(tx, {
        action: "governance.workspace_deletion.halted",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { reason: "legal_hold", step: auditStep(step) },
      });
    },
  );
  if (next) {
    d.log.warn({ team_id: teamId, step }, "workspace deletion halted: legal hold");
    await mailHalt(d, teamId, "legal_hold", step);
  }
}

/** Emails the Site admins about the job's own news (best effort, in the background). */
async function mailAdmins(d: DeletionJobDeps, teamId: string, mail: JobAdminMail): Promise<void> {
  if (!d.mail) return;
  const res = await d.db.execute<{ name: string }>(
    sql`SELECT name FROM teams WHERE id = ${teamId}`,
  );
  const name = res.rows[0]?.name;
  if (name === undefined) return;
  mailDeletionAdmins(d.mail, { id: teamId, name }, mail, d);
}

/** Emails the Site admins about a new halt. */
const mailHalt = (
  d: DeletionJobDeps,
  teamId: string,
  reason: "legal_hold" | "failed",
  step: string,
) => mailAdmins(d, teamId, { kind: "halted", reason, step });

/** Rows held by other transactions: an hour of it counts as a failure (review L2). */
/** Like {@link recordFailure}: nothing changes once halted (review L6). */
async function recordBusy(d: DeletionJobDeps, teamId: string, step: string): Promise<void> {
  const now = nowOf(d);
  const next = await updateProgress(
    d.db,
    teamId,
    (p, row) => (p.halted ? undefined : afterBusy(p, step, now, row.dbNow)),
    async (tx, p) => {
      if (p.halted !== "failed") return;
      await recordAudit(tx, {
        action: "governance.workspace_deletion.halted",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { reason: "failure", step: auditStep(step) },
      });
    },
  );
  d.log.info({ team_id: teamId, step }, "workspace deletion busy; next tick");
  if (next?.halted === "failed") await mailHalt(d, teamId, "failed", step);
}

/**
 * Counts a step failure. Under the `teams` row lock: a leader that overlaps one which already
 * halted the Workspace changes nothing, so the halt is audited and emailed once (review L6).
 * Exported for that test.
 */
export async function recordFailure(
  d: DeletionJobDeps,
  teamId: string,
  step: string,
  err: unknown,
): Promise<void> {
  const summary = errorSummary(err);
  const now = nowOf(d);
  const next = await updateProgress(
    d.db,
    teamId,
    (p, row) => (p.halted ? undefined : afterFailure(p, summary, step, now, row.dbNow)),
    async (tx, p) => {
      if (p.halted !== "failed") return;
      await recordAudit(tx, {
        action: "governance.workspace_deletion.halted",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { reason: "failure", step: auditStep(step) },
      });
    },
  );
  d.log.error(
    { team_id: teamId, step, code: summary.code, failures: next?.failures },
    next?.halted === "failed"
      ? "workspace deletion halted: a step kept failing"
      : "workspace deletion step failed; retrying later",
  );
  if (next?.halted === "failed") await mailHalt(d, teamId, "failed", step);
}

/** Runs one unit's batches until it is done, the budget ends or it must stop. */
async function runUnit(
  d: DeletionJobDeps,
  teamId: string,
  unit: DeletionUnit,
  stop: () => boolean,
): Promise<Outcome> {
  if (unit.kind === "later") {
    const handler = d.laterSteps?.[unit.step];
    if (!handler) {
      const next = await updateProgress(d.db, teamId, (p) =>
        p.waiting === unit.step ? undefined : { ...p, waiting: unit.step },
      );
      if (next) {
        d.log.info(
          { team_id: teamId, step: unit.step },
          "workspace deletion waiting for a later step",
        );
      }
      return "stop";
    }
    const current = await readTeam(d.db, teamId);
    if (current?.state !== "deleting") return "stop";
    // Like every batch: a hold covering the Workspace stops the later steps too (review H1).
    if (current.held) throw new HoldFound();
    const { done } = await handler(teamId, {
      progress: current.progress,
      update: (change) => updateProgress(d.db, teamId, (p) => change(p)),
      alertNamespaceStuck: (record) =>
        mailAdmins(d, teamId, {
          kind: "namespace_stuck",
          namespace: record.namespace,
          remaining: [...record.remaining, ...record.finalizers.map((f) => `finalizer ${f}`)],
        }),
      underHoldLock: (fn) => underHoldLock(d, teamId, fn),
      stop,
      now: () => nowOf(d),
    });
    if (!done) return "stop";
    const units = deletionUnits();
    const following = units[unitIndex(unit.key) + 1];
    await updateProgress(d.db, teamId, (p) =>
      p.unit === unit.key
        ? { ...afterSuccess(p), unit: following?.key ?? p.unit, waiting: null }
        : undefined,
    );
    return following ? "advanced" : "stop";
  }
  if (unit.kind === "table" && unit.table === "threads" && (await pendingRuns(d.db, teamId))) {
    await d.runs.cancelTeamRuns(teamId, "workspace_deletion");
  }
  const limit = d.batchRows ?? BATCH_ROWS;
  const pre = unit.kind === "freeze" ? await freeze(d, teamId) : undefined;
  const run = unit.kind === "table" ? tableBatch(unit.table) : undefined;
  for (;;) {
    if (stop()) return "stop";
    const startedAt = Date.now();
    const { result, progress, stale } = await batch(d, teamId, unit, (tx) =>
      run ? run(tx, teamId, limit) : Promise.resolve(pre ?? { rows: 0, done: true }),
    );
    if (stale) {
      return unitIndex(progress.unit) !== unitIndex(unit.key) && !progress.halted
        ? "advanced"
        : "stop";
    }
    if (result.busy && result.rows === 0) return "busy";
    const table = unit.kind === "table" ? unit.table : null;
    kaijuMetrics.workspaceDeletionRows.inc({ phase: unit.step }, result.rows);
    kaijuMetrics.workspaceDeletionBatchDuration.observe(
      { phase: unit.step },
      secondsSince(startedAt),
    );
    d.log.info(
      {
        team_id: teamId,
        step: unit.step,
        table,
        rows: result.rows,
        objects: 0,
        ms: Date.now() - startedAt,
      },
      "workspace deletion batch",
    );
    if (progress.unit !== unit.key) return "advanced";
    if (result.busy) return "stop";
  }
}

/** Works on one deleting Workspace until it waits, halts, fails or the budget ends. */
async function runWorkspace(
  d: DeletionJobDeps,
  teamId: string,
  stop: () => boolean,
): Promise<boolean> {
  const row = await readTeam(d.db, teamId);
  if (row?.state !== "deleting") return false;
  const ready = readiness(row.progress, nowOf(d), row);
  if (ready === "halted" || ready === "wait") return false;
  if (ready === "resume") {
    await updateProgress(d.db, teamId, (p) => (p.halted ? resumed(p) : undefined));
    d.log.info({ team_id: teamId }, "workspace deletion resumed after a confirmation");
  }
  if (!isKnownUnit(row.progress.unit)) {
    // An upgrade renamed or removed the recorded step (review M1): start over, as a failure.
    const now = nowOf(d);
    await updateProgress(d.db, teamId, (p, r) =>
      isKnownUnit(p.unit) ? undefined : restartUnknownUnit(p, now, r.dbNow),
    );
    d.log.warn({ team_id: teamId }, "workspace deletion plan changed; starting over");
    return false;
  }
  let worked = false;
  let previous: string | undefined;
  for (;;) {
    const current = await readTeam(d.db, teamId);
    if (current?.state !== "deleting" || current.progress.halted) return worked;
    // Never spin: a unit that "advanced" must have moved the progress.
    if (current.progress.unit === previous) return worked;
    previous = current.progress.unit;
    const unit = deletionUnits()[unitIndex(current.progress.unit)];
    if (!unit) return worked;
    try {
      const outcome = await runUnit(d, teamId, unit, stop);
      worked = true;
      if (outcome === "busy") {
        await recordBusy(d, teamId, unit.step);
        return worked;
      }
      if (outcome === "stop") return worked;
    } catch (err) {
      if (err instanceof NotDeleting) return worked;
      if (err instanceof HoldFound || isLegalHoldViolation(err)) {
        await haltForHold(d, teamId, unit.step);
        return worked;
      }
      if (isLockConflict(err)) {
        await recordBusy(d, teamId, unit.step);
        return worked;
      }
      await recordFailure(d, teamId, unit.step, err);
      return worked;
    }
  }
}

/** The deletion states the `kaiju_workspace_deletions` gauge reports (KOBE-797). */
const GAUGE_STATES = ["requested", "pending_deletion", "deleting", "deleted"] as const;
const HALT_REASONS = ["legal_hold", "failed"] as const;

/** A replica that does not lead (or is paused) reports 0 on every deletion gauge. */
function zeroGauges(): void {
  for (const state of GAUGE_STATES) kaijuMetrics.workspaceDeletions.set({ state }, 0);
  for (const reason of HALT_REASONS) kaijuMetrics.workspaceDeletionHalted.set({ reason }, 0);
  kaijuMetrics.workspaceDeletionNamespacesStuck.set({}, 0);
}

/**
 * Sets the deletion gauges from the rows (every replica's scrape sees the leader's last pass):
 * Workspaces by deletion state (`requested` is an active Workspace with a request waiting for its
 * approval), halted deletions and stuck namespaces.
 */
async function reportHalted(db: KaijuDb): Promise<void> {
  const states = await db.execute<{ state: string; n: number }>(sql`
    -- team-walker-ok: counts Workspaces per deletion state for the gauge.
    SELECT CASE WHEN state = 'active' THEN 'requested' ELSE state::text END AS state,
           count(*)::int AS n FROM teams
     WHERE state <> 'active' OR deletion_requested_by IS NOT NULL
     GROUP BY 1`);
  const byState = new Map(states.rows.map((r) => [r.state, r.n]));
  for (const state of GAUGE_STATES) {
    kaijuMetrics.workspaceDeletions.set({ state }, byState.get(state) ?? 0);
  }
  const res = await db.execute<{ reason: string; n: number }>(sql`
    -- team-walker-ok: counts halted deletions for the gauge.
    SELECT deletion_progress->>'halted' AS reason, count(*)::int AS n FROM teams
     WHERE state = 'deleting' AND deletion_progress->>'halted' IS NOT NULL
     GROUP BY 1`);
  const by = new Map(res.rows.map((r) => [r.reason, r.n]));
  for (const reason of HALT_REASONS) {
    kaijuMetrics.workspaceDeletionHalted.set({ reason }, by.get(reason) ?? 0);
  }
  // KOBE-795: namespaces still Terminating 30 minutes after the delete, at the Kubernetes step.
  const stuck = await db.execute<{ n: number }>(sql`
    -- team-walker-ok: counts stuck namespaces of deleting Workspaces for the gauge.
    SELECT count(*)::int AS n FROM teams
     WHERE state = 'deleting' AND deletion_progress->>'unit' = 'step:kubernetes'
       AND deletion_progress->'kubernetes'->>'stuckAt' IS NOT NULL`);
  kaijuMetrics.workspaceDeletionNamespacesStuck.set({}, stuck.rows[0]?.n ?? 0);
}

/** One pass of the job (the leader lock is the caller's). */
export async function runDeletionPass(
  d: DeletionJobDeps,
  options: { readonly stop?: () => boolean } = {},
): Promise<DeletionPassResult> {
  if (d.paused) return { status: "paused", started: 0, worked: 0 };
  const started = await startDue(d);
  const deadline = Date.now() + (d.budgetMs ?? WORKSPACE_DELETION_BUDGET_MS);
  const stop = () => (options.stop?.() ?? false) || Date.now() >= deadline;
  const deleting = await d.db.execute<{ id: string }>(sql`
    -- team-walker-ok: the deletion job's own Workspaces.
    SELECT id FROM teams WHERE state = 'deleting' ORDER BY deletion_started_at, id`);
  let worked = 0;
  for (const { id } of deleting.rows) {
    if (stop()) break;
    try {
      if (await runWorkspace(d, id, stop)) worked += 1;
    } catch (err) {
      d.log.error(
        { team_id: id, code: errorSummary(err).code },
        "workspace deletion pass failed for a team",
      );
    }
  }
  await reportHalted(d.db).catch((err: unknown) =>
    d.log.warn({ code: errorSummary(err).code }, "workspace deletion gauge not updated"),
  );
  return { status: "ran", started, worked };
}

/** Runs {@link runDeletionPass} every minute under the leader lock; stops between batches. */
export class WorkspaceDeletionJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly d: DeletionJobDeps & {
      readonly lock: ReconcileLock;
      readonly everyMs?: number;
    },
  ) {}

  async runOnce(): Promise<DeletionPassResult | undefined> {
    if (this.d.paused) {
      zeroGauges();
      return { status: "paused", started: 0, worked: 0 };
    }
    const outcome = await this.d.lock.runExclusive(() =>
      runDeletionPass(this.d, { stop: () => this.stopping }),
    );
    // Not the leader (or no longer): this replica's series read 0, so `max()` over replicas is
    // the current leader's value, never a former leader's (KOBE-797 review L5).
    if (!outcome.ran) zeroGauges();
    return outcome.ran ? outcome.value : undefined;
  }

  start(): void {
    if (this.d.paused) {
      this.d.log.warn("workspace deletion is paused (KAIJU_RETENTION_PAUSED); nothing is deleted");
    }
    this.stopping = false;
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = timeJob("workspace-deletion", () => this.runOnce())
        .catch((err: unknown) =>
          this.d.log.error({ code: errorSummary(err).code }, "workspace deletion job failed"),
        )
        .finally(() => {
          this.running = false;
        });
    };
    run();
    this.timer ??= setInterval(run, this.d.everyMs ?? WORKSPACE_DELETION_MS);
    this.timer.unref();
  }

  stop(): Promise<unknown> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    return this.current;
  }
}
