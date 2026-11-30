import type { ScheduleRecurrence } from "@kaiju/protocol";
import {
  SYSTEM_ACTOR,
  and,
  eq,
  schedules,
  sql,
  teamStateOf,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import { syncAgentSchedules } from "../agents/roster-schedules.js";
import { auditExpiredApprovals, expireRunApprovalsInTx } from "../approvals/run-end.js";
import { recordAudit } from "../audit/record.js";
import { withAppendTx } from "../event-stream/append.js";
import type { ServerRunOrchestrator } from "../runs/orchestrator.js";
import { principalActive } from "../runs/store.js";
import { nextDueAt } from "../schedules/store.js";
import type { TeamHibernator } from "./hibernate.js";

/**
 * What an approved Workspace deletion stops, and what a cancel gives back (KOBE-790, spec
 * delete-workspace §5.4). Both run after the `teams` row changed and committed, as the system.
 *
 * At approval the state is `pending_deletion` first (review L1 of KOBE-789): every request that
 * reads the state from then on is refused, so nothing new starts while these run. In order:
 * in-flight runs are cancelled through the existing cancel path; active schedules are paused with
 * `paused_by = workspace_deletion`; sandboxes are hibernated (pods stop, claims and volumes
 * stay); run tokens revoked; open invitations revoked; open approvals and egress requests
 * expire. Then runs are swept once more, for a run a request started in the window between its
 * state check and the approval's commit. The model sync was told in the approval's transaction.
 * Every step is idempotent and checks that the Workspace is still pending (a cancel may have
 * come first), so the deletion notices job repeats them on every pass as a backstop.
 *
 * Nothing here touches accounts or memberships (§5.5): members keep reading during the grace.
 */

export const APPROVAL_STEPS = [
  "runs",
  "schedules",
  "sandboxes",
  "run_tokens",
  "invitations",
  "approvals",
  "egress_requests",
  "runs_again",
] as const;
export type ApprovalStep = (typeof APPROVAL_STEPS)[number];

export interface DeletionEffectsDeps {
  readonly db: KaijuDb;
  readonly runs: Pick<ServerRunOrchestrator, "cancelTeamRuns">;
  readonly hibernator: Pick<TeamHibernator, "hibernateTeam">;
  readonly log: Pick<Logger, "error" | "info">;
}

export interface ApprovalEffects {
  /** What each step did (a count), in order; a step left out failed or was not reached. */
  readonly done: Partial<Record<ApprovalStep, number>>;
  readonly failed: readonly ApprovalStep[];
  /** Sandboxes still running after the hibernation step (busy or failed; retried later). */
  readonly sandboxesLeft: number;
  /** The Workspace left `pending_deletion` while the steps ran (a cancel): the rest was skipped. */
  readonly stopped: boolean;
}

/** Applies §5.4's stops to a Workspace pending deletion; `approverId` decides open egress requests. */
export async function applyApprovalEffects(
  d: DeletionEffectsDeps,
  teamId: string,
  approverId: string,
): Promise<ApprovalEffects> {
  const done: Partial<Record<ApprovalStep, number>> = {};
  const failed: ApprovalStep[] = [];
  let sandboxesLeft = 0;
  const steps: Record<ApprovalStep, () => Promise<number>> = {
    runs: async () => (await d.runs.cancelTeamRuns(teamId, "workspace_deletion")).length,
    schedules: () => pauseSchedules(d.db, teamId),
    sandboxes: async () => {
      const r = await d.hibernator.hibernateTeam(teamId);
      sandboxesLeft = r.left;
      return r.hibernated;
    },
    run_tokens: () => revokeRunTokens(d.db, teamId),
    invitations: () => revokeInvitations(d.db, teamId),
    approvals: () => expireApprovals(d.db, teamId),
    egress_requests: () => closeEgressRequests(d.db, teamId, approverId),
    runs_again: async () => (await d.runs.cancelTeamRuns(teamId, "workspace_deletion")).length,
  };
  for (const step of APPROVAL_STEPS) {
    if ((await teamStateOf(d.db, teamId)) !== "pending_deletion") {
      return { done, failed, sandboxesLeft, stopped: true };
    }
    try {
      done[step] = await steps[step]();
    } catch (err) {
      failed.push(step);
      d.log.error({ err, team_id: teamId, step }, "workspace deletion: a step at approval failed");
    }
  }
  return { done, failed, sandboxesLeft, stopped: false };
}

/**
 * In a step's own transaction (review L1): share-locks the `teams` row and says whether the
 * Workspace is still pending deletion, so a cancel that commits meanwhile either waits for the
 * step or makes it a no-op (never a schedule paused in an active Workspace).
 */
const stillPending = async (tx: KaijuTx, teamId: string): Promise<boolean> =>
  (await teamStateOf(tx, teamId, { lock: true })) === "pending_deletion";

/** Active schedules pause with `paused_by = workspace_deletion` (a cancel resumes exactly these). */
async function pauseSchedules(db: KaijuDb, teamId: string): Promise<number> {
  return withTeam(db, teamId, async (tx) => {
    if (!(await stillPending(tx, teamId))) return 0;
    const paused = await tx
      .update(schedules)
      .set({
        active: false,
        pausedBy: "workspace_deletion",
        nextDueAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(schedules.teamId, teamId), eq(schedules.active, true)))
      .returning({ id: schedules.id });
    for (const { id } of paused) {
      await recordAudit(tx, {
        action: "schedule.deactivated",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { scheduleId: id, by: "workspace_deletion" },
      });
    }
    return paused.length;
  });
}

/** Live model-gateway tokens of any run (cancelled runs' tokens went with them; this is the rest). */
async function revokeRunTokens(db: KaijuDb, teamId: string): Promise<number> {
  return withTeam(db, teamId, async (tx) => {
    if (!(await stillPending(tx, teamId))) return 0;
    const res = await tx.execute(sql`
      UPDATE run_tokens SET revoked_at = now()
       WHERE team_id = ${teamId} AND revoked_at IS NULL`);
    return res.rowCount ?? 0;
  });
}

/** Open invitations are revoked (deleted, as a team admin's revoke), audited as the system. */
async function revokeInvitations(db: KaijuDb, teamId: string): Promise<number> {
  return withTeam(db, teamId, async (tx) => {
    if (!(await stillPending(tx, teamId))) return 0;
    const res = await tx.execute<{ id: string }>(sql`
      DELETE FROM team_invitations WHERE team_id = ${teamId} RETURNING id`);
    for (const { id } of res.rows) {
      await recordAudit(tx, {
        action: "identity.team_invitation.revoked",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { invitationId: id },
      });
    }
    return res.rows.length;
  });
}

/** Approvals still pending (their run's cancel expires them; this catches any left). */
async function expireApprovals(db: KaijuDb, teamId: string): Promise<number> {
  const runIds = await withTeam(db, teamId, async (tx) => {
    const res = await tx.execute<{ run_id: string }>(sql`
      SELECT DISTINCT run_id FROM approvals
       WHERE team_id = ${teamId} AND status = 'pending' AND run_id IS NOT NULL
       ORDER BY run_id`);
    return res.rows.map((r) => r.run_id);
  });
  let expired = 0;
  for (const runId of runIds) {
    expired += await withAppendTx(db, teamId, async (tx) => {
      if (!(await stillPending(tx, teamId))) return 0;
      const rows = await expireRunApprovalsInTx(tx, teamId, runId, "run_cancelled");
      await auditExpiredApprovals(tx, teamId, rows);
      return rows.length;
    });
  }
  return expired;
}

/**
 * Open egress requests close as denied (the request table has no other end state, and its check
 * needs a `decided_by`: the approving admin, who did not decide them; nothing is enabled for a
 * Workspace that is going away). Each is audited as the system's `egress.request.decided` with
 * `cause = workspace_deletion` (review L3). No requester notice.
 */
async function closeEgressRequests(
  db: KaijuDb,
  teamId: string,
  approverId: string,
): Promise<number> {
  return withTeam(db, teamId, async (tx) => {
    if (!(await stillPending(tx, teamId))) return 0;
    const res = await tx.execute<{ id: string; pattern: string }>(sql`
      UPDATE egress_requests SET status = 'denied', decided_by = ${approverId}, decided_at = now()
       WHERE team_id = ${teamId} AND status = 'pending'
       RETURNING id, pattern`);
    for (const r of res.rows) {
      await recordAudit(tx, {
        action: "egress.request.decided",
        actor: SYSTEM_ACTOR,
        teamId,
        target: {
          requestId: r.id,
          pattern: r.pattern,
          decision: "denied",
          requests: 1,
          enabled: false,
          cause: "workspace_deletion",
        },
      });
    }
    return res.rows.length;
  });
}

export interface CancelEffects {
  readonly schedulesResumed: number;
  readonly noticesRemoved: number;
  /** Members told of the cancel in the bell (KOBE-862); 0 when the approval told nobody. */
  readonly membersNoticed: number;
  readonly failed: readonly ("schedules" | "notices")[];
}

/** How the members hear of a cancel (KOBE-862); without it no cancel notice is written. */
export interface CancelNotice {
  /** Who cancelled (the route knows); the pass reads it from the cancel's audit event. */
  readonly by?: string;
  /** Emails the members whose notice was just written, after it committed. */
  readonly mail: (emails: readonly string[]) => Promise<void>;
}

/**
 * After a cancel committed (§5.4): schedules paused by the deletion resume (with their next
 * occurrence), then the agent schedules are synced again (a lent agent that left during the grace
 * period pauses its schedules here now; the walker skipped the Workspace then). The deletion
 * notices are removed and, in the same transaction, every active member gets the cancel's notice
 * (KOBE-862): the approval's notices are the claim, so a repeated clean-up (the pass) writes
 * nothing twice, and a deletion whose approval told nobody (no mail relay) tells nobody of its
 * cancel either. Sandboxes wake on next use; the model sync re-creates the virtual keys (told in
 * the cancel's transaction). Invitations and expired approvals stay revoked and expired.
 */
export async function applyCancelEffects(
  d: Pick<DeletionEffectsDeps, "db" | "log">,
  teamId: string,
  notice?: CancelNotice,
): Promise<CancelEffects> {
  const failed: ("schedules" | "notices")[] = [];
  let schedulesResumed = 0;
  let noticesRemoved = 0;
  let noticed: readonly string[] = [];
  if ((await teamStateOf(d.db, teamId)) !== "active") {
    return { schedulesResumed, noticesRemoved, membersNoticed: 0, failed };
  }
  try {
    schedulesResumed = await resumeSchedules(d.db, teamId);
  } catch (err) {
    failed.push("schedules");
    d.log.error({ err, team_id: teamId }, "workspace deletion cancel: schedules not resumed");
  }
  try {
    ({ removed: noticesRemoved, noticed } = await replaceNotices(d.db, teamId, notice));
  } catch (err) {
    failed.push("notices");
    d.log.error({ err, team_id: teamId }, "workspace deletion cancel: notices not removed");
  }
  if (notice && noticed.length > 0) {
    // The notices committed; a failed email is logged, never undone (as at the approval).
    try {
      await notice.mail(noticed);
    } catch (err) {
      d.log.error({ err, team_id: teamId }, "workspace deletion cancel: notice emails not sent");
    }
  }
  return { schedulesResumed, noticesRemoved, membersNoticed: noticed.length, failed };
}

/** Removes the deletion notices; when there were any, notices every active member of the cancel. */
function replaceNotices(
  db: KaijuDb,
  teamId: string,
  notice: CancelNotice | undefined,
): Promise<{ removed: number; noticed: string[] }> {
  return withTeam(db, teamId, async (tx) => {
    if ((await teamStateOf(tx, teamId, { lock: true })) !== "active") {
      return { removed: 0, noticed: [] };
    }
    const res = await tx.execute<{ actor: string }>(sql`
      DELETE FROM notifications WHERE team_id = ${teamId} AND kind LIKE 'team.deletion.%'
      RETURNING actor_user_id AS actor`);
    const removed = res.rows.length;
    if (!notice || removed === 0) return { removed, noticed: [] };
    const actor = notice.by ?? (await cancellerOf(tx, teamId)) ?? res.rows[0]?.actor;
    const written = await tx.execute<{ email: string }>(sql`
      WITH written AS (
        INSERT INTO notifications (team_id, user_id, kind, actor_user_id)
        SELECT tm.team_id, tm.user_id, 'team.deletion_cancelled', ${actor}::uuid
          FROM team_members tm JOIN users u ON u.id = tm.user_id AND u.deactivated_at IS NULL
         WHERE tm.team_id = ${teamId}
        RETURNING user_id)
      SELECT u.email FROM written w JOIN users u ON u.id = w.user_id ORDER BY u.email`);
    return { removed, noticed: written.rows.map((r) => r.email) };
  });
}

/** The Site admin of the Workspace's latest cancel, from its audit event. */
async function cancellerOf(tx: KaijuTx, teamId: string): Promise<string | undefined> {
  const res = await tx.execute<{ actor: string }>(sql`
    SELECT actor_id AS actor FROM audit_log
     WHERE team_id = ${teamId} AND action = 'governance.workspace_deletion.cancelled'
       AND actor_kind = 'user'
     ORDER BY seq DESC LIMIT 1`);
  return res.rows[0]?.actor;
}

async function resumeSchedules(db: KaijuDb, teamId: string): Promise<number> {
  return withTeam(db, teamId, async (tx) => {
    // Share-locks the row: a new approval waits until the resume committed.
    if ((await teamStateOf(tx, teamId, { lock: true })) !== "active") return 0;
    const rows = await tx
      .select({
        id: schedules.id,
        userId: schedules.userId,
        recurrence: schedules.recurrence,
        tz: schedules.tz,
      })
      .from(schedules)
      .where(and(eq(schedules.teamId, teamId), eq(schedules.pausedBy, "workspace_deletion")))
      .for("update");
    let resumed = 0;
    for (const row of rows) {
      // Review L2: an owner deactivated or gone from the Workspace meanwhile never gets a schedule
      // back (KOBE-180/567); it stays paused as theirs (`deactivation`), as their own others are.
      if (!(await principalActive(tx, teamId, row.userId))) {
        await tx
          .update(schedules)
          .set({ pausedBy: "deactivation", updatedAt: new Date() })
          .where(and(eq(schedules.teamId, teamId), eq(schedules.id, row.id)));
        continue;
      }
      const due = nextDueAt(row.recurrence as ScheduleRecurrence, row.tz);
      // No next occurrence (a recurrence no longer valid): it stays paused, as the owner's own.
      await tx
        .update(schedules)
        .set({
          active: due !== null,
          pausedBy: null,
          nextDueAt: due,
          updatedAt: new Date(),
        })
        .where(and(eq(schedules.teamId, teamId), eq(schedules.id, row.id)));
      if (due === null) continue;
      resumed += 1;
      await recordAudit(tx, {
        action: "schedule.activated",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { scheduleId: row.id, by: "workspace_deletion" },
      });
    }
    await syncAgentSchedules(tx, teamId);
    return resumed;
  });
}
