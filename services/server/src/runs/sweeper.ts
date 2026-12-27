import {
  readBudgetStopScope,
  sql,
  teams,
  teamStateIn,
  withTeam,
  type KaijuDb,
  type KaijuTx,
  VISIBLE_TEAM_STATES,
} from "@kaiju/db";
import type { Logger } from "pino";

/** A `running` run with no lease and no start (`run.start`, `thread.compact`) in flight. */
export interface LostStart {
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  /** Since the run started. */
  readonly ageMs: number;
}

/** A stop the sandbox has not answered (`runs.stop_mode`) and no `run.stop` is in flight. */
export interface PendingStop {
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly ownerUserId: string;
  readonly mode: "abort" | "after_step";
  readonly budgetScope: "site" | "team" | "user" | null;
  /** Since the stop was requested. */
  readonly ageMs: number;
}

/** A message run with no progress past `progressDeadlineMs` (KOBE-994). */
export interface StalledRun {
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  /** The Workspace is active: only then may the thread's queue move on. */
  readonly advance: boolean;
}

export interface RunSweepResult {
  readonly lostStarts: readonly LostStart[];
  /** Message runs with no new event past `progressDeadlineMs` (KOBE-994). */
  readonly stalledRuns: readonly StalledRun[];
  /** Compaction runs older than their deadline (KOBE-213): their requester is gone. */
  readonly staleCompactions: readonly StaleCompaction[];
  readonly pendingStops: readonly PendingStop[];
  /** Threads with queued runs and nothing active for a while (a promotion was lost). */
  readonly stalledThreads: readonly { readonly teamId: string; readonly threadId: string }[];
  readonly failedTeams: number;
}

/** A compaction or branch summary run still active past `compactionDeadlineMs` (KOBE-213, KOBE-548). */
export interface StaleCompaction {
  readonly kind: "compaction" | "branch_summary";
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly ownerUserId: string;
}

export interface SweepTuning {
  readonly startDeadlineMs: number;
  /** Longer than a compaction's whole command deadline (wake + Pi's 10 min). */
  readonly compactionDeadlineMs: number;
  readonly progressDeadlineMs: number;
  readonly stallMs: number;
  readonly stopResendMs: number;
}

const secs = (ms: number) => ms / 1000;

async function lostStarts(tx: KaijuTx, teamId: string, deadlineMs: number): Promise<LostStart[]> {
  const res = await tx.execute<{ id: string; thread_id: string; age_ms: string | number }>(sql`
    SELECT r.id, r.thread_id, extract(epoch FROM now() - r.started_at) * 1000 AS age_ms
      FROM runs r
     WHERE r.team_id = ${teamId} AND r.status = 'running'
       AND r.started_at < now() - make_interval(secs => ${secs(deadlineMs)})
       AND NOT EXISTS (SELECT 1 FROM sandbox_run_leases l
                        WHERE l.team_id = r.team_id AND l.run_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM sandbox_commands c
                        WHERE c.team_id = r.team_id AND c.run_id = r.id
                          AND c.kind IN ('run.start', 'thread.compact', 'thread.branch_summary', 'notebook.execute')
                          AND c.status IN ('pending', 'delivered'))`);
  return res.rows.map((r) => ({
    teamId,
    runId: r.id,
    threadId: r.thread_id,
    ageMs: Number(r.age_ms),
  }));
}

/**
 * Compaction runs active past their deadline (KOBE-213). Their requester (or the replica that
 * delivered them) died before ending them, and no answer can arrive any more: they are failed and
 * Pi is told to abort, so the thread is never held by one.
 */
async function staleCompactions(
  tx: KaijuTx,
  teamId: string,
  deadlineMs: number,
): Promise<StaleCompaction[]> {
  const res = await tx.execute<{
    id: string;
    kind: StaleCompaction["kind"];
    thread_id: string;
    owner_user_id: string;
  }>(sql`
    SELECT r.id, r.kind, r.thread_id, t.owner_user_id
      FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${teamId} AND r.kind IN ('compaction', 'branch_summary')
       AND r.status IN ('running', 'waiting_approval')
       AND r.started_at < now() - make_interval(secs => ${secs(deadlineMs)})`);
  return res.rows.map((r) => ({
    kind: r.kind,
    teamId,
    runId: r.id,
    threadId: r.thread_id,
    ownerUserId: r.owner_user_id,
  }));
}

/**
 * When the run last made progress: its newest event (`last_seq` is the newest seq), else its
 * start. Shared with the re-check under the run lock ({@link stalledMinutesInTx}).
 */
const lastProgressSql = sql`GREATEST(r.started_at,
  (SELECT e.created_at FROM run_events e
    WHERE e.team_id = r.team_id AND e.run_id = r.id AND e.seq = r.last_seq))`;

/** The stall condition on `runs r` (KOBE-994); stops in flight are the stop sweep's. */
function stalledSql(deadlineMs: number) {
  return sql`r.status = 'running' AND r.kind = 'message' AND r.stop_mode IS NULL
       AND r.started_at IS NOT NULL
       AND ${lastProgressSql} < now() - make_interval(secs => ${secs(deadlineMs)})`;
}

async function stalledRuns(
  tx: KaijuTx,
  teamId: string,
  deadlineMs: number,
  advance: boolean,
): Promise<StalledRun[]> {
  const res = await tx.execute<{ id: string; thread_id: string }>(sql`
    SELECT r.id, r.thread_id FROM runs r
     WHERE r.team_id = ${teamId} AND ${stalledSql(deadlineMs)}`);
  return res.rows.map((r) => ({ teamId, runId: r.id, threadId: r.thread_id, advance }));
}

/**
 * Re-check of one run under its row lock, so an event that just landed keeps it (KOBE-994): the
 * whole minutes since its last progress, or undefined when it is not stalled (any more).
 */
export async function stalledMinutesInTx(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  deadlineMs: number,
): Promise<number | undefined> {
  const res = await tx.execute<{ idle_minutes: string | number }>(sql`
    SELECT floor(extract(epoch FROM now() - ${lastProgressSql}) / 60) AS idle_minutes FROM runs r
     WHERE r.team_id = ${teamId} AND r.id = ${runId} AND ${stalledSql(deadlineMs)}`);
  const row = res.rows[0];
  return row === undefined ? undefined : Math.max(0, Number(row.idle_minutes));
}

async function pendingStops(tx: KaijuTx, teamId: string, resendMs: number): Promise<PendingStop[]> {
  const res = await tx.execute<{
    id: string;
    thread_id: string;
    owner_user_id: string;
    stop_mode: "abort" | "after_step";
    budget_stop_scope: string | null;
    age_ms: string | number;
  }>(sql`
    SELECT r.id, r.thread_id, t.owner_user_id, r.stop_mode, r.budget_stop_scope,
           extract(epoch FROM now() - r.stop_requested_at) * 1000 AS age_ms
      FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${teamId} AND r.stop_mode IS NOT NULL
       AND r.stop_requested_at < now() - make_interval(secs => ${secs(resendMs)})
       AND NOT EXISTS (SELECT 1 FROM sandbox_commands c
                        WHERE c.team_id = r.team_id AND c.run_id = r.id AND c.kind = 'run.stop'
                          AND c.status IN ('pending', 'delivered'))`);
  return res.rows.map((r) => ({
    teamId,
    runId: r.id,
    threadId: r.thread_id,
    ownerUserId: r.owner_user_id,
    mode: r.stop_mode,
    budgetScope: readBudgetStopScope(r.budget_stop_scope),
    ageMs: Number(r.age_ms),
  }));
}

async function stalledThreads(tx: KaijuTx, teamId: string, stallMs: number) {
  const res = await tx.execute<{ thread_id: string }>(sql`
    SELECT DISTINCT q.thread_id FROM runs q
      JOIN threads t ON t.team_id = q.team_id AND t.id = q.thread_id
     WHERE q.team_id = ${teamId} AND q.status = 'queued' AND t.deleted_at IS NULL
       AND ((t.status = 'idle' AND t.queue_paused_at IS NULL) OR q.retry_of_run_id IS NOT NULL)
       AND q.created_at < now() - make_interval(secs => ${secs(stallMs)})
       AND NOT EXISTS (SELECT 1 FROM runs a
                        WHERE a.team_id = q.team_id AND a.thread_id = q.thread_id
                          AND (a.status IN ('running', 'waiting_approval')
                               OR a.ended_at > now() - make_interval(secs => ${secs(stallMs)})))
    UNION
    -- App cards still waiting with no run left to end (KOBE-440 re-review LOW-R2: they wait out
    -- Stop's abort hold, then the promotion inserts them).
    SELECT DISTINCT w.thread_id FROM thread_app_results w
      JOIN threads t ON t.team_id = w.team_id AND t.id = w.thread_id
     WHERE w.team_id = ${teamId} AND w.queued_at IS NOT NULL AND t.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM runs a
                        WHERE a.team_id = w.team_id AND a.thread_id = w.thread_id
                          AND (a.status IN ('running', 'waiting_approval')
                               OR a.ended_at > now() - make_interval(secs => ${secs(stallMs)})))`);
  return res.rows.map((r) => ({ teamId, threadId: r.thread_id }));
}

/**
 * Whether this team's run sweep has anything to look at (KOBE-1089, perf P10). Every replica and
 * the scheduler sweep every Workspace, and almost none has a live run: every finding needs a
 * queued, running or approval-waiting run (`runs_live_idx`), a stop in flight
 * (`runs_stop_pending_idx`) or a queued app card, so one cheap statement on those partial indexes
 * replaces the five finding queries for an idle Workspace.
 */
export async function runWorkOf(tx: KaijuTx, teamId: string): Promise<boolean> {
  const res = await tx.execute<{ work: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM runs
                    WHERE team_id = ${teamId}
                      AND status IN ('queued', 'running', 'waiting_approval'))
        OR EXISTS (SELECT 1 FROM runs WHERE team_id = ${teamId} AND stop_mode IS NOT NULL)
        OR EXISTS (SELECT 1 FROM thread_app_results
                    WHERE team_id = ${teamId} AND queued_at IS NOT NULL) AS work`);
  return res.rows[0]?.work === true;
}

/**
 * Finds work a replica dropped (crash between commit and the next step): lost starts, unsent or
 * unanswered stops, stalled queues, runs with no progress (KOBE-994). Read-only; the orchestrator acts on each finding with a
 * re-check under the thread lock, so concurrent sweeps on every replica are harmless. Per team
 * (team tables are only readable inside withTeam); a failing team is logged and skipped.
 */
export async function sweepRuns(
  db: KaijuDb,
  tuning: SweepTuning,
  log: Logger,
): Promise<RunSweepResult> {
  const lost: LostStart[] = [];
  const stalledRunList: StalledRun[] = [];
  const compactions: StaleCompaction[] = [];
  const stops: PendingStop[] = [];
  const stalled: { teamId: string; threadId: string }[] = [];
  let failedTeams = 0;
  // Pending deletion too, but only for stops (KOBE-789): re-sending an unanswered stop is the safe
  // direction. Lost starts, stale compactions and stalled queues are acted on by re-dispatching or
  // promoting queued work, which must never start in a read-only Workspace (review R1); DW-3's
  // approval cancels those runs.
  const all = await db
    .select({ id: teams.id, state: teams.state })
    .from(teams)
    .where(teamStateIn(VISIBLE_TEAM_STATES));
  for (const { id: teamId, state } of all) {
    try {
      await withTeam(db, teamId, async (tx) => {
        // Most Workspaces have no live run: one cheap check instead of the finding queries.
        if (!(await runWorkOf(tx, teamId))) return;
        stops.push(...(await pendingStops(tx, teamId, tuning.stopResendMs)));
        // Ending a stalled run is safe in a Workspace pending deletion too (like a stop); its
        // queue then waits for the deletion, which cancels it (KOBE-994).
        const active = state === "active";
        stalledRunList.push(...(await stalledRuns(tx, teamId, tuning.progressDeadlineMs, active)));
        if (!active) return;
        lost.push(...(await lostStarts(tx, teamId, tuning.startDeadlineMs)));
        compactions.push(...(await staleCompactions(tx, teamId, tuning.compactionDeadlineMs)));
        stalled.push(...(await stalledThreads(tx, teamId, tuning.stallMs)));
      });
    } catch (err) {
      failedTeams += 1;
      log.error({ err, team_id: teamId }, "run sweep failed for a team");
    }
  }
  return {
    lostStarts: lost,
    stalledRuns: stalledRunList,
    staleCompactions: compactions,
    pendingStops: stops,
    stalledThreads: stalled,
    failedTeams,
  };
}
