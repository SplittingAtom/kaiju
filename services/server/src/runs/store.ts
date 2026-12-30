import { cancelRunQuestionsInTx } from "../agent-questions/run-end.js";
import {
  canTransition,
  isActiveRunStatus,
  isTerminalRunStatus,
  nextThreadStatus,
  runViewingContextSchema,
  type ApprovalMode,
  type RunSnapshot,
  type RunStatus,
  type RunTransitionCause,
  type RunTrigger,
  type RunViewingContext,
  type ThinkingLevel,
  type ThreadStatus,
} from "@kaiju/protocol";
import { readBudgetStopScope, sql, type AgentScope, type KaijuTx, type RunKind } from "@kaiju/db";
import {
  auditExpiredApprovals,
  expireRunApprovalsInTx,
  expiryCauseOf,
} from "../approvals/run-end.js";
import { appendRunEventsInTx, RUN_ROW_LOCKED, type NewRunEvent } from "../event-stream/append.js";
import { notifyScheduledRunEndInTx } from "../notifications/record.js";
import { reportSkippedActionsInTx } from "../policy/skipped-summary.js";
import { THREAD_LOCK_TIMEOUT } from "../threads/repository.js";
import { RunError } from "./errors.js";
import { bindUserEntry, keepPromptAtEndInTx } from "./run-prompt.js";

export { bindUserEntry };

/**
 * Run rows and the thread lock (KOBE-30). Everything here runs inside the caller's `withTeam`
 * transaction and carries explicit `team_id` predicates (RLS is the wall; the predicate leads the
 * index). Lock order is always thread row → run row (KOBE-29), and every status change writes the
 * run, the thread status (`nextThreadStatus`) and the `run.*` event in the same transaction
 * (KOBE-31).
 */

export interface RunRow {
  readonly id: string;
  readonly teamId: string;
  readonly threadId: string;
  readonly status: RunStatus;
  readonly trigger: RunTrigger;
  /** `message`, or `compaction` (KOBE-213): never queued, retried or shown as a chat turn. */
  readonly kind: RunKind;
  readonly queuePos: number | null;
  readonly retryOfRunId: string | null;
  readonly userEntryId: string | null;
  readonly approvalMode: ApprovalMode;
  readonly input: string;
  readonly parentEntryId: string | null;
  readonly budgetStopScope: "site" | "team" | "user" | null;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  /** `runs.last_seq` when read (KOBE-484). */
  readonly lastSeq: number;
  /** 1-based position among the thread's queued runs (retries first); null unless queued. */
  readonly queueRank: number | null;
}

type RawRun = {
  id: string;
  team_id: string;
  thread_id: string;
  status: RunStatus;
  trigger: RunTrigger;
  kind: RunKind;
  queue_pos: number | null;
  retry_of_run_id: string | null;
  user_entry_id: string | null;
  approval_mode: ApprovalMode;
  input: string;
  parent_entry_id: string | null;
  /** "install" on runs stopped before KOBE-256 (read as "site"). */
  budget_stop_scope: string | null;
  started_at: Date | string | null;
  ended_at: Date | string | null;
  last_seq: number | string;
  queue_rank: string | number | null;
};

const asDate = (v: Date | string | null): Date | null =>
  v === null ? null : v instanceof Date ? v : new Date(v);

function fromRaw(r: RawRun): RunRow {
  return {
    id: r.id,
    teamId: r.team_id,
    threadId: r.thread_id,
    status: r.status,
    trigger: r.trigger,
    kind: r.kind,
    queuePos: r.queue_pos,
    retryOfRunId: r.retry_of_run_id,
    userEntryId: r.user_entry_id,
    approvalMode: r.approval_mode,
    input: r.input,
    parentEntryId: r.parent_entry_id,
    budgetStopScope: readBudgetStopScope(r.budget_stop_scope),
    startedAt: asDate(r.started_at),
    endedAt: asDate(r.ended_at),
    lastSeq: Number(r.last_seq),
    queueRank: r.queue_rank === null ? null : Number(r.queue_rank),
  };
}

/**
 * Queue order: retries first (D14: "Retry runs first"), then `queue_pos`. The rank is computed, not
 * stored, so dequeuing or cancelling never renumbers rows (KOBE-29: `queue_pos` is unique among a
 * thread's queued runs).
 */
const RUN_SELECT = sql`
  SELECT r.id, r.team_id, r.thread_id, r.status, r.trigger, r.kind, r.queue_pos, r.retry_of_run_id,
         r.user_entry_id, r.approval_mode, r.input, r.parent_entry_id, r.budget_stop_scope,
         r.started_at, r.ended_at, r.last_seq,
         CASE WHEN r.status = 'queued' THEN (
           SELECT count(*) FROM runs q
            WHERE q.team_id = r.team_id AND q.thread_id = r.thread_id AND q.status = 'queued'
              AND (q.retry_of_run_id IS NULL, q.queue_pos) <= (r.retry_of_run_id IS NULL, r.queue_pos)
         ) END AS queue_rank
    FROM runs r`;

/** A chat turn (KOBE-213): what the run list, pending messages, Retry and markers show. */
export const isMessageRun = (run: Pick<RunRow, "kind">): boolean => run.kind === "message";

export function toSnapshot(run: RunRow): RunSnapshot {
  return {
    run_id: run.id,
    thread_id: run.threadId,
    team_id: run.teamId,
    status: run.status,
    trigger: run.trigger,
    approval_mode: run.approvalMode,
    ...(run.queueRank !== null ? { queue_pos: run.queueRank } : {}),
    ...(run.retryOfRunId !== null ? { retry_of_run_id: run.retryOfRunId } : {}),
    ...(run.userEntryId !== null ? { user_entry_id: run.userEntryId } : {}),
    ...(run.startedAt !== null ? { started_at: run.startedAt.toISOString() } : {}),
    ...(run.endedAt !== null ? { ended_at: run.endedAt.toISOString() } : {}),
    last_seq: run.lastSeq,
  };
}

export async function getRunRow(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<RunRow | undefined> {
  const res = await tx.execute<RawRun>(sql`${RUN_SELECT}
     WHERE r.team_id = ${teamId} AND r.id = ${runId}`);
  const row = res.rows[0];
  return row ? fromRaw(row) : undefined;
}

/** Locks the run row (after its thread's row) and returns it. */
export async function lockRunRow(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<RunRow | undefined> {
  await tx.execute(sql`
    SELECT 1 FROM runs WHERE team_id = ${teamId} AND id = ${runId} FOR NO KEY UPDATE`);
  return getRunRow(tx, teamId, runId);
}

/**
 * The thread's active run (if any), then its queued runs in start order. The active run may be a
 * compaction (KOBE-213): it holds the thread like any run; callers that list chat turns filter
 * with `isMessageRun`.
 */
export async function threadRunRows(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<RunRow[]> {
  const res = await tx.execute<RawRun>(sql`${RUN_SELECT}
     WHERE r.team_id = ${teamId} AND r.thread_id = ${threadId}
       AND r.status IN ('running', 'waiting_approval', 'queued')
     ORDER BY r.status = 'queued', r.retry_of_run_id IS NULL, r.queue_pos`);
  return res.rows.map(fromRaw);
}

/** Every run of a thread in creation order, as `checkRetry` needs them. */
export async function retryCandidates(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<{ run_id: string; status: RunStatus; retry_of_run_id?: string }[]> {
  // Runs that ended without ever starting (a deleted or failed queued message) are not "ended
  // runs" for Retry: they never ran, so they can't hide an interrupted run from it. Nor are
  // compactions (KOBE-213): they are not turns, and are never retried.
  const res = await tx.execute<{ id: string; status: RunStatus; retry_of_run_id: string | null }>(
    sql`
    SELECT id, status, retry_of_run_id FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND kind = 'message'
       AND (started_at IS NOT NULL OR status = 'queued')
     ORDER BY created_at, id`,
  );
  return res.rows.map((r) => ({
    run_id: r.id,
    status: r.status,
    ...(r.retry_of_run_id !== null ? { retry_of_run_id: r.retry_of_run_id } : {}),
  }));
}

// ------------------------------------------------------------------------------ the thread lock

export interface ThreadRow {
  readonly id: string;
  readonly ownerUserId: string;
  readonly status: ThreadStatus;
  readonly leafEntryId: string | null;
  readonly agentScope: AgentScope | null;
  readonly agentId: string | null;
  readonly agentVersion: number | null;
  readonly deletedAt: Date | null;
  /** The thread's chosen model alias (KOBE-44): the run's requested model; null = none chosen. */
  readonly modelAlias: string | null;
  /** The project the thread belongs to (KOBE-161): its instructions go to every run. */
  readonly projectId: string | null;
  /** The conversation's thinking level (KOBE-260); null or absent = the model's default. */
  readonly thinkingLevel?: ThinkingLevel | null;
  /** A Workbench test chat (KOBE-323) and its draft (null once deleted); absent = ordinary. */
  readonly skillTest?: boolean;
  readonly skillDraftId?: string | null;
  /** A skill eval's thread (KOBE-325); absent = ordinary. */
  readonly skillEval?: boolean;
}

/** Fail fast instead of queueing behind a long-held thread row (KOBE-29/34: status writers). */
export async function setThreadLockTimeout(tx: KaijuTx): Promise<void> {
  await tx.execute(sql`SELECT set_config('lock_timeout', ${THREAD_LOCK_TIMEOUT}, true)`);
}

/**
 * Locks the thread row by id (system paths: promotion, sweeps, wire hooks). The thread lock is the
 * per-thread mutex of D17 across replicas; the partial unique index `runs_one_active_per_thread`
 * backs it in the database.
 *
 * `FOR NO KEY UPDATE`, never `FOR UPDATE` (KOBE-266): it excludes every other thread locker just
 * the same, but not the `FOR KEY SHARE` that foreign-key checks take. An appender holding the run
 * row re-checks `runs.thread_id` on its seq trigger's second update of that row (Postgres re-checks
 * a row its own transaction wrote), so with `FOR UPDATE` here a thread → run locker and a run's
 * event writer deadlocked (40P01).
 */
export async function lockThreadRow(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  /**
   * KOBE-1154: only a row this condition (on `threads`) admits is read and locked, e.g. the
   * viewer's read access, so an access check and the lock are one statement.
   */
  only?: ReturnType<typeof sql>,
): Promise<ThreadRow | undefined> {
  const res = await tx.execute<{
    id: string;
    owner_user_id: string;
    status: ThreadStatus;
    leaf_entry_id: string | null;
    agent_scope: AgentScope | null;
    agent_id: string | null;
    agent_version: number | null;
    deleted_at: Date | string | null;
    model_alias: string | null;
    project_id: string | null;
    thinking_level: ThinkingLevel | null;
    skill_test: boolean;
    skill_draft_id: string | null;
    skill_eval: boolean;
  }>(sql`
    SELECT id, owner_user_id, status, leaf_entry_id, agent_scope, agent_id, agent_version,
           deleted_at, model_alias, project_id, thinking_level, skill_test, skill_draft_id,
           skill_eval
      FROM threads WHERE team_id = ${teamId} AND id = ${threadId}
       ${only === undefined ? sql`` : sql`AND (${only})`} FOR NO KEY UPDATE`);
  const r = res.rows[0];
  return r
    ? {
        id: r.id,
        ownerUserId: r.owner_user_id,
        status: r.status,
        leafEntryId: r.leaf_entry_id,
        agentScope: r.agent_scope,
        agentId: r.agent_id,
        agentVersion: r.agent_version,
        deletedAt: asDate(r.deleted_at),
        modelAlias: r.model_alias,
        projectId: r.project_id,
        thinkingLevel: r.thinking_level,
        skillTest: r.skill_test,
        skillDraftId: r.skill_draft_id,
        skillEval: r.skill_eval,
      }
    : undefined;
}

/**
 * Whether the user may start or steer runs in the team (KOBE-13): account active and still a
 * member. `FOR SHARE` on the user row orders this against a concurrent deactivation.
 */
export async function principalActive(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const res = await tx.execute<{ deactivated_at: Date | null; role: string | null }>(sql`
    SELECT u.deactivated_at,
           (SELECT m.role FROM team_members m
             WHERE m.team_id = ${teamId} AND m.user_id = u.id) AS role
      FROM users u WHERE u.id = ${userId} FOR SHARE OF u`);
  const row = res.rows[0];
  return row !== undefined && row.deactivated_at === null && row.role !== null;
}

export async function entryExists(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  entryId: string,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM thread_entries
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND entry_id = ${entryId}`);
  return res.rows.length > 0;
}

/**
 * Stop pauses the queue (KOBE-26): stopping the active run while messages wait behind it leaves
 * them queued until the user resumes the queue or sends a new message. Thread row locked by the
 * caller.
 */
export async function setQueuePaused(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  paused: boolean,
): Promise<void> {
  await tx.execute(sql`
    UPDATE threads SET queue_paused_at = CASE WHEN ${paused} THEN now() END
     WHERE team_id = ${teamId} AND id = ${threadId}
       AND (queue_paused_at IS NULL) = ${paused}`);
}

/** Whether the thread's queue is paused by a Stop (see `setQueuePaused`). */
export async function isQueuePaused(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<boolean> {
  const res = await tx.execute<{ paused: boolean }>(sql`
    SELECT queue_paused_at IS NOT NULL AS paused
      FROM threads WHERE team_id = ${teamId} AND id = ${threadId}`);
  return res.rows[0]?.paused === true;
}

/**
 * A run of the thread that already ended but whose abort Pi has not confirmed yet (`stop_mode`
 * still set, KOBE-30 durable stop), requested less than `holdMs` ago. The sandbox agent refuses
 * a `run.start` on a thread whose Pi is still busy (`pi_rejected`), so the next start waits for
 * the abort — at most `holdMs` (the Stop grace), after which the queue moves anyway.
 */
export async function abortPending(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  holdMs: number,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND stop_mode = 'abort'
       AND status NOT IN ('queued', 'running', 'waiting_approval')
       AND stop_requested_at > now() - make_interval(secs => ${holdMs / 1000})
     LIMIT 1`);
  return res.rows.length > 0;
}

export async function queuedCount(tx: KaijuTx, teamId: string, threadId: string): Promise<number> {
  const res = await tx.execute<{ n: string | number }>(sql`
    SELECT count(*) AS n FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND status = 'queued'`);
  return Number(res.rows[0]?.n ?? 0);
}

const RELEASE_QUEUE = sql`, queue_paused_at = NULL`;

export async function touchThread(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  /** KOBE-1154: also release a queue paused by Stop (`setQueuePaused(false)`), same statement. */
  options: { readonly releaseQueue?: boolean } = {},
): Promise<void> {
  const release = options.releaseQueue === true ? RELEASE_QUEUE : sql``;
  await tx.execute(sql`
    UPDATE threads SET last_activity_at = now() ${release}
     WHERE team_id = ${teamId} AND id = ${threadId}`);
}

export interface NewRun {
  readonly teamId: string;
  readonly threadId: string;
  readonly trigger: RunTrigger;
  readonly approvalMode: ApprovalMode;
  readonly input: string;
  readonly parentEntryId: string | null;
  readonly retryOfRunId: string | null;
  readonly clientKey: string | null;
  /** The message's viewed file (KOBE-462); null for none. */
  readonly viewing?: StoredViewing | null;
}

/**
 * What `runs.viewing` holds: the file as read, or only its path when it could not be read (not
 * synced yet, storage error). A path-only row sends no `run.start.viewing` ({@link runViewing}
 * doesn't parse it) but still guards the file (KOBE-493).
 */
export type StoredViewing = RunViewingContext | { readonly path: string };

/** Inserts a queued run at the end of the thread's queue (thread lock held). */
export async function insertQueuedRun(tx: KaijuTx, run: NewRun): Promise<string> {
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO runs (team_id, thread_id, trigger, status, queue_pos, approval_mode, input,
                      parent_entry_id, retry_of_run_id, client_key, viewing)
    VALUES (${run.teamId}, ${run.threadId}, ${run.trigger}, 'queued',
            (SELECT coalesce(max(queue_pos), 0) + 1 FROM runs
              WHERE team_id = ${run.teamId} AND thread_id = ${run.threadId} AND status = 'queued'),
            ${run.approvalMode}, ${run.input}, ${run.parentEntryId}, ${run.retryOfRunId},
            ${run.clientKey},
            ${run.viewing == null ? null : JSON.stringify(run.viewing)}::jsonb)
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error("run insert returned no row");
  return id;
}

/**
 * What an ended run keeps of its viewed file (KOBE-462 review): the path and version for the
 * record, never the text, which would otherwise outlive the file and the run's compaction.
 */
export const VIEWING_RECORD_ONLY = sql`(viewing - 'content' - 'size' - 'truncated')`;

/** The path of the run's viewed file, also after the run ended (Retry reads it again). */
export async function runViewingPath(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<string | undefined> {
  const res = await tx.execute<{ path: string | null }>(sql`
    SELECT viewing ->> 'path' AS path FROM runs WHERE team_id = ${teamId} AND id = ${runId}`);
  return res.rows[0]?.path ?? undefined;
}

/**
 * The viewed-file path of the newest run of the thread that sent the prompt entry `entryId`
 * (regenerate, KOBE-467); undefined when none did or it viewed nothing.
 */
export async function promptViewingPath(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  entryId: string,
): Promise<string | undefined> {
  const res = await tx.execute<{ path: string | null }>(sql`
    SELECT viewing ->> 'path' AS path FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND user_entry_id = ${entryId}
     ORDER BY created_at DESC LIMIT 1`);
  return res.rows[0]?.path ?? undefined;
}

/**
 * The run's viewed file (KOBE-462, `runs.viewing`), checked again on the way out: a row that does
 * not parse sends no note.
 */
export async function runViewing(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<RunViewingContext | null> {
  const res = await tx.execute<{ viewing: unknown }>(sql`
    SELECT viewing FROM runs WHERE team_id = ${teamId} AND id = ${runId}`);
  const parsed = runViewingContextSchema.safeParse(res.rows[0]?.viewing);
  return parsed.success ? parsed.data : null;
}

// ------------------------------------------------------------------------------ transitions

export interface AppliedTransition {
  readonly runId: string;
  readonly threadId: string;
  readonly from: RunStatus;
  readonly to: RunStatus;
  readonly cause: RunTransitionCause;
}

/**
 * Moves a run along `RUN_TRANSITIONS` (the caller holds the thread lock and passes the locked
 * thread and run): run status (+ started/ended timestamps, queue position cleared), thread status
 * per `nextThreadStatus`, then the event (the append locks the run row and must come last).
 * A run that ends from an active state first expires its pending approvals (KOBE-37:
 * `approval.resolved` before the terminal event; audited). Returns the thread's new status.
 */
export async function applyTransition(
  tx: KaijuTx,
  thread: ThreadRow,
  run: RunRow,
  to: RunStatus,
  cause: RunTransitionCause,
  event: NewRunEvent | undefined,
  extra: {
    readonly parentEntryId?: string | null;
    readonly approvalMode?: ApprovalMode;
    /**
     * KOBE-1154: a run start's agent version (KOBE-420), thinking level (KOBE-260) and connectors
     * (KOBE-451), written in the same UPDATE, which also returns the run's viewed file.
     */
    readonly start?: RunStartColumns;
  } = {},
): Promise<{
  threadStatus: ThreadStatus;
  transition: AppliedTransition;
  /** With `extra.start`: the run's viewed file as `runViewing` reads it. */
  viewing?: RunViewingContext | null;
}> {
  if (!canTransition(run.status, to, cause)) {
    throw new RunError("invalid_transition", `A ${run.status} run can't become ${to}.`);
  }
  const terminal = isTerminalRunStatus(to);
  const active = isActiveRunStatus(to);
  const expired =
    terminal && isActiveRunStatus(run.status)
      ? await expireRunApprovalsInTx(tx, run.teamId, run.id, expiryCauseOf(cause))
      : [];
  // KOBE-1169: its pending agent question too, its `ask.resolved` before the terminal event.
  if (terminal && isActiveRunStatus(run.status)) {
    await cancelRunQuestionsInTx(tx, run.teamId, run.id);
  }
  const start = extra.start;
  const updated = await tx.execute<{ viewing: unknown }>(sql`
    UPDATE runs
       SET status = ${to},
           queue_pos = NULL,
           started_at = ${active ? sql`coalesce(started_at, now())` : sql`started_at`},
           ended_at = ${terminal ? sql`now()` : sql`NULL`},
           viewing = ${terminal ? VIEWING_RECORD_ONLY : sql`viewing`},
           parent_entry_id = ${extra.parentEntryId === undefined ? sql`parent_entry_id` : extra.parentEntryId},
           approval_mode = ${extra.approvalMode === undefined ? sql`approval_mode` : extra.approvalMode}
           ${start === undefined ? sql`` : startColumns(start)}
     WHERE team_id = ${run.teamId} AND id = ${run.id}
     ${start === undefined ? sql`` : sql`RETURNING viewing`}`);
  // The UPDATE found the run and holds its row lock: the event append need not take it again
  // (KOBE-1154). Not found: the append's own lock statement refuses it as before.
  const locked = updated.rowCount === 1 ? RUN_ROW_LOCKED : {};
  const threadStatus = nextThreadStatus(thread.status, {
    kind: "run_status",
    to,
    was_active: isActiveRunStatus(run.status),
  });
  if (threadStatus !== thread.status || active) {
    await tx.execute(sql`
      UPDATE threads SET status = ${threadStatus}, last_activity_at = now()
       WHERE team_id = ${run.teamId} AND id = ${thread.id}`);
  }
  // A message whose run ends before Pi's first turn_end stays in the conversation (KOBE-290).
  const kept =
    terminal && to !== "completed" && isActiveRunStatus(run.status)
      ? await keepPromptAtEndInTx(tx, run.teamId, run.id)
      : [];
  if (event) {
    // A scheduled run's denied calls are reported on its terminal event (Stop, start failures).
    const reported = terminal
      ? await reportSkippedActionsInTx(
          tx,
          { teamId: run.teamId, runId: run.id, threadId: thread.id },
          event,
          run.trigger === "schedule",
        )
      : event;
    await appendRunEventsInTx(tx, run.teamId, run.id, [...kept, reported], locked);
  } else if (kept.length > 0) {
    await appendRunEventsInTx(tx, run.teamId, run.id, kept, locked);
  }
  // A scheduled run's end notifies its owner in this transaction (D32, KOBE-179).
  if (terminal) {
    await notifyScheduledRunEndInTx(tx, {
      teamId: run.teamId,
      runId: run.id,
      threadId: thread.id,
      trigger: run.trigger,
      to,
    });
  }
  await auditExpiredApprovals(tx, run.teamId, expired);
  const transition = { runId: run.id, threadId: thread.id, from: run.status, to, cause };
  if (start === undefined) return { threadStatus, transition };
  const viewing = runViewingContextSchema.safeParse(updated.rows[0]?.viewing);
  return { threadStatus, transition, viewing: viewing.success ? viewing.data : null };
}

/** The columns a run start fixes (KOBE-420, KOBE-260, KOBE-451). */
export interface RunStartColumns {
  readonly agentVersion: number | null;
  /** Absent: left as it is. */
  readonly thinkingLevel?: ThinkingLevel;
  readonly mcpConnectorIds: readonly string[];
}

function startColumns(start: RunStartColumns) {
  return sql`, agent_version = ${start.agentVersion},
           ${start.thinkingLevel === undefined ? sql`` : sql`thinking_level = ${start.thinkingLevel},`}
           mcp_connector_ids = ${sql.param([...start.mcpConnectorIds])}::uuid[]`;
}

export async function setThreadStatus(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  status: ThreadStatus,
): Promise<void> {
  await tx.execute(sql`
    UPDATE threads SET status = ${status}, last_activity_at = now()
     WHERE team_id = ${teamId} AND id = ${threadId}`);
}

/**
 * Where a Retry branches (D14): the original's branch point, so the retry is a sibling of the
 * interrupted prompt. A run that started on an empty thread has none recorded (Pi continued from
 * its leaf), and reusing that would continue after the interrupted partial answer instead; its
 * branch point is the parent of its prompt entry (Pi 1.0 writes a settings entry at the root
 * first). Null when the prompt was never mirrored or sits at the root (`run.start` cannot branch
 * at the root): the retry then continues from the leaf.
 */
export async function retryBranchPoint(
  tx: KaijuTx,
  teamId: string,
  run: { readonly id: string; readonly threadId: string; readonly parentEntryId: string | null },
): Promise<string | null> {
  if (run.parentEntryId !== null) return run.parentEntryId;
  await bindUserEntry(tx, teamId, run.id);
  const res = await tx.execute<{ parent_id: string | null }>(sql`
    SELECT te.parent_id
      FROM runs r
      JOIN thread_entries te
        ON te.team_id = ${teamId} AND te.thread_id = ${run.threadId} AND te.entry_id = r.user_entry_id
     WHERE r.team_id = ${teamId} AND r.id = ${run.id} AND r.thread_id = ${run.threadId}`);
  return res.rows[0]?.parent_id ?? null;
}

/** The run a client-supplied idempotency key already created on this thread. */
export async function runByClientKey(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  clientKey: string,
): Promise<{ id: string; status: RunStatus } | undefined> {
  const res = await tx.execute<{ id: string; status: RunStatus }>(sql`
    SELECT id, status FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND client_key = ${clientKey}`);
  return res.rows[0];
}

/**
 * {@link runByClientKey} for a member's send, in one statement: also the run whose waiting agent
 * question the keyed send answered as a typed reply (KOBE-1169, AU-4; `replied`), which made no run.
 */
export async function sendByClientKey(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  clientKey: string,
): Promise<{ id: string; status: RunStatus; replied: boolean } | undefined> {
  const res = await tx.execute<{ id: string; status: RunStatus; replied: boolean }>(sql`
    SELECT id, status, false AS replied FROM runs
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND client_key = ${clientKey}
    UNION ALL
    SELECT r.id, r.status, true AS replied FROM agent_questions q
      JOIN runs r ON r.team_id = q.team_id AND r.id = q.run_id
     WHERE q.team_id = ${teamId} AND q.thread_id = ${threadId} AND q.reply_client_key = ${clientKey}
     LIMIT 1`);
  return res.rows[0];
}

/**
 * A repeated Retry (D14, at most one retry per run): the existing retry run while it is pending or
 * succeeded (idempotent); a clear refusal when it failed, was stopped or was itself interrupted
 * (the one Retry was used; retry the retry, or send the message again).
 */
export async function existingRetry(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<{ runId: string; queued: boolean }> {
  const res = await tx.execute<{ id: string; status: RunStatus }>(sql`
    SELECT id, status FROM runs WHERE team_id = ${teamId} AND retry_of_run_id = ${runId}`);
  const row = res.rows[0];
  if (!row) throw new RunError("run_not_found");
  if (["queued", "running", "waiting_approval", "completed"].includes(row.status)) {
    return { runId: row.id, queued: row.status === "queued" };
  }
  const next =
    row.status === "interrupted"
      ? `Retry the retry run (${row.id}) instead.`
      : "Send the message again.";
  throw new RunError(
    "invalid_transition",
    `This run was already retried once, and the retry ${row.status === "budget_stopped" ? "was budget-stopped" : row.status}. ${next}`,
  );
}

/** The interrupted run an `interrupted` thread is waiting on (Retry or Continue, D14). */
export async function latestInterruptedRow(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<RunRow | undefined> {
  const res = await tx.execute<RawRun>(sql`${RUN_SELECT}
     WHERE r.team_id = ${teamId} AND r.thread_id = ${threadId} AND r.status = 'interrupted'
       AND r.kind = 'message'
       AND EXISTS (SELECT 1 FROM threads t
                    WHERE t.team_id = r.team_id AND t.id = r.thread_id AND t.status = 'interrupted')
     ORDER BY r.ended_at DESC, r.created_at DESC LIMIT 1`);
  const row = res.rows[0];
  return row ? fromRaw(row) : undefined;
}

/** Records a stop the sandbox must still receive (cleared by `clearStop` once answered). */
export async function requestStop(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  mode: "abort" | "after_step",
): Promise<void> {
  await tx.execute(sql`
    UPDATE runs SET stop_mode = ${mode}, stop_requested_at = now()
     WHERE team_id = ${teamId} AND id = ${runId}`);
}

export async function clearStop(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  mode: "abort" | "after_step",
): Promise<void> {
  await tx.execute(sql`
    UPDATE runs SET stop_mode = NULL, stop_requested_at = NULL
     WHERE team_id = ${teamId} AND id = ${runId} AND stop_mode = ${mode}`);
}
