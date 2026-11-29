import { isActiveRunStatus, isTerminalRunStatus } from "@kaiju/protocol";
import { SYSTEM_ACTOR, sql, teamStateOf, withTeam, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { withAppendTx } from "../event-stream/append.js";
import type { StopTarget } from "./dispatch.js";
import { cancelledEvent } from "./lifecycle.js";
import {
  applyTransition,
  lockRunRow,
  lockThreadRow,
  requestStop,
  type AppliedTransition,
} from "./store.js";

/** Why the system cancels a user's scheduled runs (audit `run.cancelled.reason`). */
export type ScheduledCancelReason = "owner_deactivated" | "member_removed";
/** Why the system cancels every run of a team (KOBE-790: its Workspace's deletion was approved). */
export type TeamCancelReason = "workspace_deletion";

export interface CancelScheduledContext {
  readonly db: KaijuDb;
  /** Retries on a busy thread row (lock timeout), like the orchestrator's own entry points. */
  readonly withRetry: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly emit: (teamId: string, transitions: readonly AppliedTransition[]) => void;
  /** Sends Pi the abort and then advances the thread's queue (in the background). */
  readonly stopThenAdvance: (target: StopTarget) => void;
  readonly log: Pick<Logger, "error">;
}

/**
 * Cancels the in-flight scheduled runs (`trigger = schedule`; queued, running or waiting for an
 * approval) of `userId` in one team (KOBE-180, D7/D32): the owner was deactivated or left the team,
 * so nothing they scheduled may keep working. Interactive runs are left to the sandbox teardown.
 * Each run ends like a Stop (`cancelled`, abort requested durably so the sweep re-sends it), with
 * the cause `system_cancelled` (KOBE-252), and is audited as the system. A run that cannot be
 * cancelled (e.g. its thread stays locked) is logged and skipped so the others still stop; the
 * function throws at the end if any failed (the caller reports the step incomplete; the
 * scheduler's owner sweep finishes it, KOBE-252). Returns the cancelled run ids.
 */
export async function cancelScheduledRuns(
  ctx: CancelScheduledContext,
  teamId: string,
  userId: string,
  reason: ScheduledCancelReason,
): Promise<readonly string[]> {
  return cancelSystemRuns(ctx, teamId, { userId }, reason);
}

/** States in which a deletion cancels a team's runs (an active one is left alone). */
const DELETION_CANCEL_STATES: readonly string[] = ["pending_deletion", "deleting"];

/**
 * Cancels every in-flight run of the team (queued, running or waiting for an approval; any
 * trigger, any owner): KOBE-790, the Workspace's deletion was approved (spec delete-workspace
 * §5.4), or KOBE-793, the deletion job's freeze check in `deleting`. The same path as
 * {@link cancelScheduledRuns}: each run ends like a Stop with the cause `system_cancelled` (its
 * pending approvals expire, its run tokens are revoked by the runs trigger), audited as the system
 * with the reason.
 */
export async function cancelTeamRuns(
  ctx: CancelScheduledContext,
  teamId: string,
  reason: TeamCancelReason,
): Promise<readonly string[]> {
  return cancelSystemRuns(ctx, teamId, {}, reason);
}

async function cancelSystemRuns(
  ctx: CancelScheduledContext,
  teamId: string,
  only: { readonly userId?: string },
  reason: ScheduledCancelReason | TeamCancelReason,
): Promise<readonly string[]> {
  const scheduledOf = only.userId;
  const candidates = await withTeam(ctx.db, teamId, async (tx) => {
    const res = await tx.execute<{ id: string; thread_id: string; owner_user_id: string }>(sql`
      SELECT r.id, r.thread_id, t.owner_user_id
        FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${teamId} AND t.team_id = ${teamId}
         ${scheduledOf === undefined ? sql`` : sql`AND t.owner_user_id = ${scheduledOf} AND r.trigger = 'schedule'`}
         AND r.status IN ('queued', 'running', 'waiting_approval')
       ORDER BY r.status <> 'queued'`);
    return res.rows;
  });
  const cancelled: string[] = [];
  let failures = 0;
  for (const c of candidates) {
    const outcome = await ctx
      .withRetry(() =>
        withAppendTx(ctx.db, teamId, async (tx) => {
          // A deletion's cancel may commit meanwhile (KOBE-790 review L1): under the share lock,
          // a run of a Workspace that is active again is left alone.
          // KOBE-793: the deletion job's freeze check cancels what slipped through in `deleting`.
          if (
            reason === "workspace_deletion" &&
            !DELETION_CANCEL_STATES.includes((await teamStateOf(tx, teamId, { lock: true })) ?? "")
          ) {
            return undefined;
          }
          const thread = await lockThreadRow(tx, teamId, c.thread_id);
          const run = await lockRunRow(tx, teamId, c.id);
          if (!thread || !run || isTerminalRunStatus(run.status)) return undefined;
          const wasActive = isActiveRunStatus(run.status);
          const applied = await applyTransition(
            tx,
            thread,
            run,
            "cancelled",
            "system_cancelled",
            cancelledEvent(thread),
          );
          if (wasActive) await requestStop(tx, teamId, run.id, "abort");
          await recordAudit(tx, {
            action: "run.cancelled",
            actor: SYSTEM_ACTOR,
            teamId,
            target: { runId: run.id, threadId: thread.id, wasActive, reason },
          });
          return { transition: applied.transition, wasActive };
        }),
      )
      .catch((err: unknown) => {
        failures += 1;
        ctx.log.error({ err, team_id: teamId, run_id: c.id }, "cancelling a scheduled run failed");
        return undefined;
      });
    if (!outcome) continue;
    cancelled.push(c.id);
    if (outcome.transition) ctx.emit(teamId, [outcome.transition]);
    if (outcome.wasActive) {
      ctx.stopThenAdvance({
        teamId,
        ownerUserId: c.owner_user_id,
        runId: c.id,
        threadId: c.thread_id,
      });
    }
  }
  if (failures > 0) {
    throw new Error(`${failures} of ${candidates.length} runs could not be cancelled`);
  }
  return cancelled;
}
