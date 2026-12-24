import { randomUUID } from "node:crypto";
import { sql, type KaijuTx } from "@kaiju/db";
import type { ConnectorTaskFailure, ConnectorTaskState, ConnectorTaskView } from "@kaiju/protocol";
import { TASK_CLAIM_BATCH, TASK_LEASE_MS } from "./limits.js";

/**
 * Postgres access for parked connector tasks (KOBE-987). Every function runs inside the caller's
 * `withTeam()` transaction. The poller claims due rows with `FOR UPDATE SKIP LOCKED` and a lease
 * token; every later write names the token, so a replica whose lease ran out (another one claimed
 * the row since) changes nothing.
 */
export type CancelCause = "stopped" | "member" | "thread_deleted";

export interface ClaimedTask {
  readonly teamId: string;
  readonly id: string;
  readonly leaseToken: string;
  readonly threadId: string | null;
  readonly runId: string;
  readonly userId: string;
  readonly connectorId: string;
  readonly tool: string;
  readonly piName: string;
  readonly taskId: string;
  readonly state: ConnectorTaskState;
  readonly pollIntervalMs: number;
  readonly pollErrors: number;
  readonly expiresAt: Date;
  readonly cancelCause: CancelCause | null;
  /** The thread's owner (the resumed run's member); null once the thread is gone. */
  readonly ownerUserId: string | null;
  /** The status of the run whose call started the task (null when it is gone). */
  readonly runStatus: string | null;
  readonly connector: {
    readonly name: string;
    readonly url: string;
    readonly authKind: string;
    readonly deleted: boolean;
  };
}

interface ClaimRow extends Record<string, unknown> {
  id: string;
  thread_id: string | null;
  run_id: string;
  user_id: string;
  connector_id: string;
  tool: string;
  pi_name: string;
  task_id: string;
  state: ConnectorTaskState;
  poll_interval_ms: number;
  poll_errors: number;
  expires_at: Date | string;
  cancel_cause: CancelCause | null;
  owner_user_id: string | null;
  run_status: string | null;
  connector_name: string;
  connector_url: string;
  auth_kind: string;
  connector_deleted: boolean;
}

export interface TaskWork {
  /** The team has a task the poller may need to work on (open: working, input required, cancelling). */
  readonly open: boolean;
  /** The team has an ended task whose conversation is gone (`dropOrphans` removes it). */
  readonly orphans: boolean;
}

/**
 * Whether this team's tick has anything to do (KOBE-1049). Every replica ticks every Workspace
 * every tick (`TASK_TICK_MS`), and almost all of them have no task: this one cheap statement (plan
 * ~0.3 ms, the open check on the partial due index) replaces the orphan delete and the claim
 * (plan ~1.6 ms together) for such a Workspace.
 */
export async function taskWorkOf(tx: KaijuTx, teamId: string): Promise<TaskWork> {
  const res = await tx.execute<{ open: boolean; orphans: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM connector_tasks
                    WHERE team_id = ${teamId}
                      AND state IN ('working', 'input_required', 'cancelling')) AS open,
           EXISTS (SELECT 1 FROM connector_tasks
                    WHERE team_id = ${teamId} AND thread_id IS NULL
                      AND state NOT IN ('working', 'input_required', 'cancelling')) AS orphans`);
  const row = res.rows[0];
  return { open: row?.open === true, orphans: row?.orphans === true };
}

/**
 * Leases this team's tasks that need work now: due for a poll, past their expiry, to be
 * cancelled (Stop, the member, the run was stopped, the conversation deleted). A row leased by a
 * replica that died is free again once its lease ran out.
 */
export async function claimDue(tx: KaijuTx, teamId: string, now: Date): Promise<ClaimedTask[]> {
  const token = randomUUID();
  const until = new Date(now.getTime() + TASK_LEASE_MS);
  const res = await tx.execute<ClaimRow>(sql`
    WITH due AS (
      SELECT t.team_id, t.id
        FROM connector_tasks t
       WHERE t.team_id = ${teamId}
         AND t.state IN ('working', 'input_required', 'cancelling')
         AND (t.lease_until IS NULL OR t.lease_until < ${now})
         AND (t.next_poll_at <= ${now} OR t.expires_at <= ${now} OR t.state = 'cancelling'
              OR t.thread_id IS NULL
              OR EXISTS (SELECT 1 FROM runs r
                          WHERE r.team_id = t.team_id AND r.id = t.run_id
                            AND r.status = 'cancelled'))
       ORDER BY t.next_poll_at
       LIMIT ${TASK_CLAIM_BATCH}
       FOR UPDATE OF t SKIP LOCKED)
    UPDATE connector_tasks t
       SET lease_token = ${token}, lease_until = ${until}
      FROM due
     WHERE t.team_id = due.team_id AND t.id = due.id
    RETURNING t.id, t.thread_id, t.run_id, t.user_id, t.connector_id, t.tool, t.pi_name,
              t.task_id, t.state, t.poll_interval_ms, t.poll_errors, t.expires_at, t.cancel_cause,
              (SELECT th.owner_user_id FROM threads th
                WHERE th.team_id = t.team_id AND th.id = t.thread_id) AS owner_user_id,
              (SELECT r.status FROM runs r
                WHERE r.team_id = t.team_id AND r.id = t.run_id) AS run_status,
              (SELECT c.name FROM connectors c WHERE c.id = t.connector_id) AS connector_name,
              (SELECT c.url FROM connectors c WHERE c.id = t.connector_id) AS connector_url,
              (SELECT c.auth_kind FROM connectors c WHERE c.id = t.connector_id) AS auth_kind,
              (SELECT c.deleted_at IS NOT NULL FROM connectors c
                WHERE c.id = t.connector_id) AS connector_deleted`);
  return res.rows.map((r) => ({
    teamId,
    id: r.id,
    leaseToken: token,
    threadId: r.thread_id,
    runId: r.run_id,
    userId: r.user_id,
    connectorId: r.connector_id,
    tool: r.tool,
    piName: r.pi_name,
    taskId: r.task_id,
    state: r.state,
    pollIntervalMs: Number(r.poll_interval_ms),
    pollErrors: Number(r.poll_errors),
    expiresAt: new Date(r.expires_at),
    cancelCause: r.cancel_cause,
    ownerUserId: r.owner_user_id,
    runStatus: r.run_status,
    connector: {
      name: r.connector_name,
      url: r.connector_url,
      authKind: r.auth_kind,
      deleted: r.connector_deleted === true,
    },
  }));
}

/** Still open: the connector's latest state and the next poll; the lease is released. */
export async function reschedule(
  tx: KaijuTx,
  task: ClaimedTask,
  next: {
    readonly state: "working" | "input_required" | "cancelling";
    readonly statusMessage?: string | null | undefined;
    readonly pollIntervalMs?: number;
    readonly pollErrors: number;
    readonly nextPollAt: Date;
  },
  now: Date,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE connector_tasks
       SET state = ${next.state},
           status_message = ${next.statusMessage === undefined ? sql`status_message` : next.statusMessage},
           poll_interval_ms = ${next.pollIntervalMs ?? task.pollIntervalMs},
           poll_errors = ${next.pollErrors},
           next_poll_at = ${next.nextPollAt},
           lease_token = NULL, lease_until = NULL, updated_at = ${now}
     WHERE team_id = ${task.teamId} AND id = ${task.id} AND lease_token = ${task.leaseToken}`);
  return (res.rowCount ?? 0) > 0;
}

/** Ended: its last state (and why), the run that continued the conversation if any. */
export async function finish(
  tx: KaijuTx,
  task: ClaimedTask,
  end: {
    readonly state: "completed" | "failed" | "cancelled" | "expired";
    readonly failure?: ConnectorTaskFailure;
    readonly statusMessage?: string | null | undefined;
    readonly resumedRunId?: string;
  },
  now: Date,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE connector_tasks
       SET state = ${end.state},
           failure = ${end.failure ?? null},
           status_message = ${end.statusMessage === undefined ? sql`status_message` : end.statusMessage},
           resumed_run_id = ${end.resumedRunId ?? null},
           lease_token = NULL, lease_until = NULL, updated_at = ${now}, ended_at = ${now}
     WHERE team_id = ${task.teamId} AND id = ${task.id} AND lease_token = ${task.leaseToken}`);
  return (res.rowCount ?? 0) > 0;
}

/** A task of a deleted conversation, once cancelled: nothing shows it any more. */
export async function drop(tx: KaijuTx, task: ClaimedTask): Promise<void> {
  await tx.execute(sql`
    DELETE FROM connector_tasks
     WHERE team_id = ${task.teamId} AND id = ${task.id} AND lease_token = ${task.leaseToken}`);
}

/** Ended tasks of deleted conversations (nothing to cancel any more). */
export async function dropOrphans(tx: KaijuTx, teamId: string): Promise<void> {
  await tx.execute(sql`
    DELETE FROM connector_tasks
     WHERE team_id = ${teamId} AND thread_id IS NULL
       AND state NOT IN ('working', 'input_required', 'cancelling')`);
}

/**
 * Asks for the task's cancellation (the poller sends `tasks/cancel` at its next tick). Only an
 * open task of this thread; true when one was marked.
 */
export async function requestCancel(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  id: string,
  cause: CancelCause,
  now: Date,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE connector_tasks
       SET state = 'cancelling', cancel_cause = ${cause}, next_poll_at = ${now},
           updated_at = ${now}
     WHERE team_id = ${teamId} AND thread_id = ${threadId} AND id = ${id}
       AND state IN ('working', 'input_required')`);
  return (res.rowCount ?? 0) > 0;
}

interface ViewRow extends Record<string, unknown> {
  id: string;
  run_id: string;
  tool_call_id: string | null;
  connector_id: string;
  connector_name: string | null;
  pi_name: string;
  state: ConnectorTaskState;
  status_message: string | null;
  failure: ConnectorTaskFailure | null;
  resumed_run_id: string | null;
  created_at: Date | string;
  expires_at: Date | string;
  ended_at: Date | string | null;
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** The thread's tasks, oldest first (newest 200). */
export async function threadTasks(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<ConnectorTaskView[]> {
  const res = await tx.execute<ViewRow>(sql`
    SELECT * FROM (
      SELECT t.id, t.run_id, t.tool_call_id, t.connector_id, c.name AS connector_name, t.pi_name,
             t.state, t.status_message, t.failure, t.resumed_run_id, t.created_at, t.expires_at,
             t.ended_at
        FROM connector_tasks t
        LEFT JOIN connectors c ON c.id = t.connector_id
       WHERE t.team_id = ${teamId} AND t.thread_id = ${threadId}
       ORDER BY t.created_at DESC
       LIMIT 200) newest
    ORDER BY created_at`);
  return res.rows.map((r) => ({
    id: r.id,
    run_id: r.run_id,
    tool_call_id: r.tool_call_id,
    connector_id: r.connector_id,
    connector_name: r.connector_name ?? "",
    tool: r.pi_name,
    state: r.state,
    status_message: r.status_message,
    failure: r.failure,
    resumed_run_id: r.resumed_run_id,
    created_at: iso(r.created_at),
    expires_at: iso(r.expires_at),
    ended_at: r.ended_at === null ? null : iso(r.ended_at),
  }));
}
