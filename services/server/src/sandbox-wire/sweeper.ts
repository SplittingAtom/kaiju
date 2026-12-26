import {
  sql,
  teams,
  teamStateIn,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import { withAppendTx } from "../event-stream/append.js";
import type { SandboxBus } from "./bus.js";
import type { WireTuning } from "./constants.js";
import { endRunInTx } from "./run-state.js";

/** Completed command rows are kept this long for a requester that polls late, then deleted. */
const RESULT_RETENTION_SECONDS = 600;
const CONTEXT_RESULT_RETENTION_SECONDS = 60;

export interface SweepResult {
  readonly interrupted: { teamId: string; runId: string; threadId: string }[];
  readonly expired: number;
  /** Teams whose sweep failed (logged); the others were still swept. */
  readonly failedTeams: number;
}

const secs = (ms: number) => ms / 1000;

/**
 * "This sandbox has no live connection": none at all, closed for longer than the grace period (a
 * reconnect within it resumes the run), or still open but not touched for `staleConnectionMs`
 * (its replica died with the socket). `c` is the member's connection row, `e` an eval sandbox's
 * (KOBE-325): an eval lease is judged only by its own sandbox's row (its thread and claim UID), a
 * member's only by the member's, so a closed eval sandbox never interrupts the member's runs.
 */
function goneSql(tuning: WireTuning) {
  const gone = (a: string) => {
    const t = sql.raw(a);
    return sql`(${t}.user_id IS NULL
      OR (${t}.closed_at IS NOT NULL
          AND ${t}.closed_at < now() - make_interval(secs => ${secs(tuning.lostGraceMs)}))
      OR (${t}.closed_at IS NULL
          AND ${t}.last_seen_at < now() - make_interval(secs => ${secs(tuning.staleConnectionMs)})))`;
  };
  return sql`(CASE WHEN l.slot = '' THEN ${gone("c")} ELSE ${gone("e")} END)`;
}

const connectionJoins = sql`
      LEFT JOIN sandbox_connections c
        ON l.slot = '' AND c.team_id = l.team_id AND c.user_id = l.user_id
      LEFT JOIN sandbox_eval_connections e
        ON l.slot <> '' AND e.team_id = l.team_id AND e.thread_id = l.thread_id
       AND e.sandbox_id = l.sandbox_id`;

interface LostRun {
  readonly runId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly slot: string;
}

async function lostRuns(tx: KaijuTx, teamId: string, tuning: WireTuning): Promise<LostRun[]> {
  const res = await tx.execute<{
    run_id: string;
    user_id: string;
    thread_id: string;
    slot: string;
  }>(sql`
    SELECT l.run_id, l.user_id, l.thread_id, l.slot
      FROM sandbox_run_leases l
      JOIN runs r ON r.team_id = l.team_id AND r.id = l.run_id
      ${connectionJoins}
     WHERE l.team_id = ${teamId}
       AND r.status IN ('running', 'waiting_approval')
       AND l.leased_at < now() - make_interval(secs => ${secs(tuning.lostGraceMs)})
       AND ${goneSql(tuning)}`);
  return res.rows.map((r) => ({
    runId: r.run_id,
    userId: r.user_id,
    threadId: r.thread_id,
    slot: r.slot,
  }));
}

/**
 * Ends one lost run, re-checking inside the same transaction that its sandbox is still gone: the
 * connection row is locked first, so a `hello` that resumes the run (it registers by updating that
 * row) either commits before this check — the run is kept — or waits until the run is ended, and
 * then does not list it.
 */
async function interruptIfStillGone(
  db: KaijuDb,
  teamId: string,
  run: LostRun,
  tuning: WireTuning,
): Promise<{ ended: boolean; threadId?: string }> {
  return withAppendTx(db, teamId, async (tx) => {
    await tx.execute(
      run.slot === ""
        ? sql`
      SELECT 1 FROM sandbox_connections
       WHERE team_id = ${teamId} AND user_id = ${run.userId} FOR UPDATE`
        : sql`
      SELECT 1 FROM sandbox_eval_connections
       WHERE team_id = ${teamId} AND thread_id = ${run.threadId} FOR UPDATE`,
    );
    const still = await tx.execute(sql`
      SELECT 1 FROM sandbox_run_leases l
        ${connectionJoins}
       WHERE l.team_id = ${teamId} AND l.run_id = ${run.runId} AND ${goneSql(tuning)}`);
    if (still.rowCount !== 1) return { ended: false };
    return endRunInTx(tx, teamId, run.runId, { status: "interrupted" }, "sandbox_gone");
  });
}

async function expireCommands(tx: KaijuTx, bus: SandboxBus, teamId: string): Promise<number> {
  // Commands past their deadline: failed for their requester, then forgotten.
  const timedOut = await tx.execute<{ id: string }>(sql`
    UPDATE sandbox_commands
       SET status = 'failed', completed_at = now(),
           result = '{"ok":false,"error":{"code":"timeout","message":"the sandbox did not answer in time"}}'::jsonb
     WHERE team_id = ${teamId} AND status IN ('pending', 'delivered') AND expires_at < now()
    RETURNING id`);
  for (const row of timedOut.rows) await bus.notifyInTx(tx, { kind: "res", id: row.id });
  await tx.execute(sql`
    DELETE FROM sandbox_commands
     WHERE team_id = ${teamId} AND status IN ('done', 'failed')
       AND completed_at < now() - make_interval(secs => ${RESULT_RETENTION_SECONDS})`);
  // A context answer (KOBE-470) is sealed to a key only its requester held; one nobody read within
  // a minute (the requester died) is useless and goes at once. A variables snapshot (KOBE-803)
  // holds reprs in plaintext that only the owner's request may read: the same minute.
  await tx.execute(sql`
    DELETE FROM sandbox_commands
     WHERE team_id = ${teamId} AND kind IN ('thread.context', 'notebook.inspect')
       AND status IN ('done', 'failed')
       AND completed_at < now() - make_interval(secs => ${CONTEXT_RESULT_RETENTION_SECONDS})`);
  return timedOut.rows.length;
}

/**
 * Whether this team's sandbox sweep has anything to do (KOBE-1089, perf P10): command expiry needs
 * a command row and the lost-run check a run lease. Most Workspaces have neither, so one cheap
 * statement on the two primary keys replaces the expiry update, the two deletes and the lease query.
 */
export async function wireWorkOf(tx: KaijuTx, teamId: string): Promise<boolean> {
  const res = await tx.execute<{ work: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM sandbox_commands WHERE team_id = ${teamId})
        OR EXISTS (SELECT 1 FROM sandbox_run_leases WHERE team_id = ${teamId}) AS work`);
  return res.rows[0]?.work === true;
}

/**
 * Lost-sandbox sweep (D14) and command expiry, per team (team tables are only readable inside
 * withTeam). Idempotent: every replica runs it and guarded updates make concurrent sweeps harmless.
 * A failing team is logged and skipped, never blocks the others.
 */
export async function sweepOnce(
  db: KaijuDb,
  bus: SandboxBus,
  tuning: WireTuning,
  log: Logger,
): Promise<SweepResult> {
  const interrupted: SweepResult["interrupted"] = [];
  let expired = 0;
  let failedTeams = 0;
  const all = await db.select({ id: teams.id }).from(teams).where(teamStateIn(WORKING_TEAM_STATES));
  for (const { id: teamId } of all) {
    try {
      const lost = await withTeam(db, teamId, async (tx) => {
        // Most Workspaces have no command and no lease: one cheap check instead of four statements.
        if (!(await wireWorkOf(tx, teamId))) return [];
        expired += await expireCommands(tx, bus, teamId);
        return lostRuns(tx, teamId, tuning);
      });
      for (const run of lost) {
        const { ended, threadId } = await interruptIfStillGone(db, teamId, run, tuning);
        if (ended && threadId) interrupted.push({ teamId, runId: run.runId, threadId });
      }
    } catch (err) {
      failedTeams += 1;
      log.error({ err, team_id: teamId }, "sandbox sweep failed for a team");
    }
  }
  return { interrupted, expired, failedTeams };
}
