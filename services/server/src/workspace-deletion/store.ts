import {
  bumpModelsConfig,
  eq,
  pgCodeOf,
  sql,
  teams,
  type KaijuDb,
  type KaijuTx,
  type TeamState,
  type WorkspaceDeletionRule,
  withTeam,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * The request, decision and cancel steps of a Workspace deletion (KOBE-790, spec delete-workspace
 * §5.2-§5.6). The `teams_deletion_guard` trigger (KOBE-788) is the boundary: it checks the
 * approval rule (who may request, approve and confirm, the second admin, self-approval on a
 * single-admin Site), the blockers (Registry team, last Workspace, legal holds) and every
 * transition, and stamps the times. This module only locks the row, checks what the trigger
 * leaves to the caller (the slug typed as confirmation, who may deny or withdraw), writes the
 * change and its audit event in one transaction, and turns the trigger's refusals into answers.
 * Nothing here deactivates an account (§5.5, Q5): members are untouched until the deletion job.
 */

export type DeletionErrorCode =
  | "team_not_found"
  | "slug_mismatch"
  | "already_requested"
  | "not_requested"
  | "not_pending"
  | "cannot_deny_own"
  | "not_requester"
  /** The guard refused the actor under the approval rule (42501). */
  | "not_allowed"
  /** A blocker or a transition the guard refuses (55000): Registry, last Workspace, grace... */
  | "refused"
  /** A legal hold covers the Workspace (KH001). */
  | "legal_hold"
  /** Another deletion decision held the rows; try again (deadlock or lock timeout). */
  | "busy";

export interface DeletionRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state: TeamState;
  readonly registry: boolean;
  readonly deletionRequestedBy: string | null;
  readonly deletionRequestedAt: Date | null;
  readonly deletionReason: string | null;
  readonly deletionRule: WorkspaceDeletionRule | null;
  readonly deletionApprovedBy: string | null;
  readonly deletionApprovedAt: Date | null;
  readonly deletionSelfApproved: boolean;
  readonly deleteAfter: Date | null;
  readonly deletionConfirmedBy: string | null;
  readonly deletionConfirmedAt: Date | null;
  /** When the deletion job began, and its progress (KOBE-793). */
  readonly deletionStartedAt: Date | null;
  readonly deletionProgress: Record<string, unknown> | null;
  /** The tombstone (KOBE-796): when it was written and what it keeps (§5.14). */
  readonly deletedAt: Date | null;
  readonly deletionSummary: Record<string, unknown> | null;
}

export type DeletionResult =
  | {
      readonly ok: true;
      readonly team: DeletionRow;
      readonly previous: DeletionRow;
      /** A cancel (KOBE-862): the members it wrote a notice for, by address, to email. */
      readonly noticed?: readonly string[];
    }
  | { readonly ok: false; readonly error: DeletionErrorCode; readonly message?: string };

const COLUMNS = {
  id: teams.id,
  slug: teams.slug,
  name: teams.name,
  state: teams.state,
  registry: teams.registry,
  deletionRequestedBy: teams.deletionRequestedBy,
  deletionRequestedAt: teams.deletionRequestedAt,
  deletionReason: teams.deletionReason,
  deletionRule: teams.deletionRule,
  deletionApprovedBy: teams.deletionApprovedBy,
  deletionApprovedAt: teams.deletionApprovedAt,
  deletionSelfApproved: teams.deletionSelfApproved,
  deleteAfter: teams.deleteAfter,
  deletionConfirmedBy: teams.deletionConfirmedBy,
  deletionConfirmedAt: teams.deletionConfirmedAt,
  deletionStartedAt: teams.deletionStartedAt,
  deletionProgress: teams.deletionProgress,
  deletedAt: teams.deletedAt,
  deletionSummary: teams.deletionSummary,
};

/** Every request and approval field cleared: a denial, a withdrawal (request fields only), a cancel. */
const CLEARED_REQUEST = {
  deletionRequestedBy: null,
  deletionRequestedAt: null,
  deletionReason: null,
  deletionRule: null,
} as const;
const CLEARED_ALL = {
  ...CLEARED_REQUEST,
  state: "active" as const,
  deletionApprovedBy: null,
  deletionApprovedAt: null,
  deletionSelfApproved: false,
  deleteAfter: null,
  deletionConfirmedBy: null,
  deletionConfirmedAt: null,
};

/** Row lock wait; approvals also wait for purges in flight (the shared legal-hold lock). */
const LOCK_TIMEOUT = "30s";
/** Deadlocks and serialization failures are retried this many times, then answered `busy`. */
const RETRIES = 2;

export async function readDeletion(
  db: KaijuDb | KaijuTx,
  teamId: string,
): Promise<DeletionRow | undefined> {
  const [row] = await db.select(COLUMNS).from(teams).where(eq(teams.id, teamId));
  return row;
}

/** The message of the first Postgres error in `err`'s cause chain (the trigger's own words). */
function pgMessageOf(err: unknown): string | undefined {
  for (let e: unknown = err, depth = 0; e && depth < 5; depth += 1) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && typeof message === "string") {
      return message;
    }
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

const REFUSALS: Readonly<Record<string, DeletionErrorCode>> = {
  "42501": "not_allowed",
  "55000": "refused",
  KH001: "legal_hold",
  "55P03": "busy",
};
const RETRYABLE = new Set(["40P01", "40001"]);

type Change = (tx: KaijuTx, current: DeletionRow) => Promise<DeletionResult>;

/**
 * Runs `change` on the locked `teams` row in one transaction. `serialise`: request and approval
 * take the guard's own advisory lock (`kaiju.workspace_deletion`) before the row, so two
 * approvals queue instead of deadlocking on each other's rows in the last-Workspace check
 * (KOBE-788 review M1, KOBE-790 L5); a deadlock that still happens (with another writer) is
 * retried, then answered `busy` (409).
 */
async function changeTeam(
  db: KaijuDb,
  teamId: string,
  serialise: boolean,
  change: Change,
  /** Runs in the Workspace's own `withTeam` transaction, to write its team rows too. */
  inTeam = false,
): Promise<DeletionResult> {
  const transaction = (fn: (tx: KaijuTx) => Promise<DeletionResult>) =>
    inTeam ? withTeam(db, teamId, fn) : db.transaction(fn);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await transaction(async (tx): Promise<DeletionResult> => {
        await tx.execute(sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`);
        if (serialise) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended('kaiju.workspace_deletion', 0))`,
          );
        }
        const [current] = await tx
          .select(COLUMNS)
          .from(teams)
          .where(eq(teams.id, teamId))
          .for("update");
        if (!current) return { ok: false, error: "team_not_found" };
        return change(tx, current);
      });
    } catch (err) {
      const code = pgCodeOf(err);
      if (code && RETRYABLE.has(code)) {
        if (attempt < RETRIES) continue;
        return {
          ok: false,
          error: "busy",
          message: "Another change held this workspace; try again.",
        };
      }
      const refusal = code ? REFUSALS[code] : undefined;
      if (!refusal) throw err;
      const message = pgMessageOf(err);
      return { ok: false, error: refusal, ...(message ? { message } : {}) };
    }
  }
}

async function write(tx: KaijuTx, teamId: string, set: Record<string, unknown>) {
  const [row] = await tx.update(teams).set(set).where(eq(teams.id, teamId)).returning(COLUMNS);
  if (!row) throw new Error("teams update returned no row");
  return row;
}

/** The request's reason, kept in the audit event of the step that clears it (review L4). */
const requestReasonOf = (row: DeletionRow) =>
  row.deletionReason === null ? {} : { requestReason: row.deletionReason };

/** The rule allows `by` to act on this request (the guard's own helper, read-only). */
async function mayAct(tx: KaijuTx, rule: WorkspaceDeletionRule, by: string): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT public.workspace_deletion_may_act(${rule}, ${by}::uuid) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

export interface RequestInput {
  readonly teamId: string;
  readonly by: string;
  readonly slug: string;
  readonly reason: string;
}

/** Asks to delete an active Workspace (§5.3). The guard checks the rule and the blockers. */
export function requestDeletion(db: KaijuDb, input: RequestInput): Promise<DeletionResult> {
  return changeTeam(db, input.teamId, true, async (tx, current) => {
    if (current.state !== "active") return { ok: false, error: "not_pending" };
    if (current.deletionRequestedBy !== null) return { ok: false, error: "already_requested" };
    if (current.slug !== input.slug) return { ok: false, error: "slug_mismatch" };
    const team = await write(tx, input.teamId, {
      deletionRequestedBy: input.by,
      deletionReason: input.reason,
    });
    await recordAudit(tx, {
      action: "governance.workspace_deletion.requested",
      teamId: team.id,
      // The reason stays in the audit log for good (review L4): deny, withdraw and cancel clear it
      // from the row, as the guard requires.
      target: { rule: team.deletionRule ?? "two_admins", requestReason: input.reason },
    });
    return { ok: true, team, previous: current };
  });
}

/**
 * Approves a request: the Workspace becomes `pending_deletion` and the grace period runs to
 * `delete_after` (set by the guard). The model sync is told in the same transaction, so on commit
 * it drops the Workspace's gateway team and keys. The other side effects run after the commit
 * (`effects.ts`): the state is set first, so nothing new starts while they run (review L1).
 */
export function approveDeletion(
  db: KaijuDb,
  input: { readonly teamId: string; readonly by: string; readonly slug: string },
): Promise<DeletionResult> {
  return changeTeam(db, input.teamId, true, async (tx, current) => {
    if (current.state !== "active") return { ok: false, error: "not_pending" };
    if (current.deletionRequestedBy === null) return { ok: false, error: "not_requested" };
    if (current.slug !== input.slug) return { ok: false, error: "slug_mismatch" };
    const team = await write(tx, input.teamId, {
      state: "pending_deletion",
      deletionApprovedBy: input.by,
    });
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "governance.workspace_deletion.approved",
      teamId: team.id,
      target: {
        rule: team.deletionRule ?? "two_admins",
        selfApproved: team.deletionSelfApproved,
        deleteAfter: (team.deleteAfter ?? new Date()).toISOString(),
      },
    });
    return { ok: true, team, previous: current };
  });
}

/**
 * Turns a request down: someone the stored rule allows (a site admin under `two_admins`, the
 * owner under `owner_only`), never the requester, who withdraws instead.
 */
export function denyDeletion(
  db: KaijuDb,
  input: { readonly teamId: string; readonly by: string },
): Promise<DeletionResult> {
  return changeTeam(db, input.teamId, false, async (tx, current) => {
    if (current.state !== "active" || current.deletionRequestedBy === null) {
      return { ok: false, error: "not_requested" };
    }
    if (current.deletionRequestedBy === input.by) return { ok: false, error: "cannot_deny_own" };
    const rule = current.deletionRule ?? "two_admins";
    if (!(await mayAct(tx, rule, input.by))) {
      return {
        ok: false,
        error: "not_allowed",
        message:
          rule === "owner_only"
            ? "Only the Site owner can decide this workspace deletion."
            : "Only a site admin can decide this workspace deletion.",
      };
    }
    const team = await write(tx, input.teamId, CLEARED_REQUEST);
    await recordAudit(tx, {
      action: "governance.workspace_deletion.denied",
      teamId: team.id,
      target: { rule, ...requestReasonOf(current) },
    });
    return { ok: true, team, previous: current };
  });
}

/** The requester takes their request back. */
export function withdrawDeletion(
  db: KaijuDb,
  input: { readonly teamId: string; readonly by: string },
): Promise<DeletionResult> {
  return changeTeam(db, input.teamId, false, async (tx, current) => {
    if (current.state !== "active" || current.deletionRequestedBy === null) {
      return { ok: false, error: "not_requested" };
    }
    if (current.deletionRequestedBy !== input.by) return { ok: false, error: "not_requester" };
    const team = await write(tx, input.teamId, CLEARED_REQUEST);
    await recordAudit(tx, {
      action: "governance.workspace_deletion.withdrawn",
      teamId: team.id,
      target: { rule: current.deletionRule ?? "two_admins", ...requestReasonOf(current) },
    });
    return { ok: true, team, previous: current };
  });
}

/**
 * Cancels an approved deletion during the grace period (§5.4): any site admin, alone (the route
 * checks `site.teams.delete_cancel`; the guard lets the safe direction through). The Workspace is
 * active again with every deletion field cleared; the model sync is told, so it re-creates the
 * gateway team and keys on commit. Schedules resume after the commit (`effects.ts`).
 */
export function cancelDeletion(
  db: KaijuDb,
  input: { readonly teamId: string; readonly by: string; readonly reason: string },
): Promise<DeletionResult> {
  return changeTeam(
    db,
    input.teamId,
    false,
    async (tx, current) => {
      if (current.state !== "pending_deletion") return { ok: false, error: "not_pending" };
      const team = await write(tx, input.teamId, CLEARED_ALL);
      await bumpModelsConfig(tx);
      await recordAudit(tx, {
        action: "governance.workspace_deletion.cancelled",
        teamId: team.id,
        target: {
          rule: current.deletionRule ?? "two_admins",
          cancelReason: input.reason,
          ...requestReasonOf(current),
        },
      });
      const noticed = await noticeCancel(tx, input.teamId, input.by);
      return { ok: true, team, previous: current, noticed };
    },
    true,
  );
}

/**
 * Tells every active member of the cancel (KOBE-862, §5.4), in the cancel's own transaction: the
 * move out of `pending_deletion` happens once per approval, so the notice does too, whether or
 * not the approval's notices were written yet. Names the Site admin who cancelled. Returns the
 * addresses written, for the email.
 */
async function noticeCancel(tx: KaijuTx, teamId: string, by: string): Promise<string[]> {
  const res = await tx.execute<{ email: string }>(sql`
    WITH written AS (
      INSERT INTO notifications (team_id, user_id, kind, actor_user_id)
      SELECT tm.team_id, tm.user_id, 'team.deletion_cancelled', ${by}::uuid
        FROM team_members tm JOIN users u ON u.id = tm.user_id AND u.deactivated_at IS NULL
       WHERE tm.team_id = ${teamId}
      RETURNING user_id)
    SELECT u.email FROM written w JOIN users u ON u.id = w.user_id ORDER BY u.email`);
  return res.rows.map((r) => r.email);
}

/**
 * The renewed confirmation after a legal hold was released (§5.6, Q11): a person the stored rule
 * allows confirms again, so the deletion may go on at `delete_after` (the grace period does not
 * restart). The guard checks the actor and refuses while a hold still covers the Workspace.
 */
export function confirmDeletion(
  db: KaijuDb,
  input: { readonly teamId: string; readonly by: string },
): Promise<DeletionResult> {
  return changeTeam(db, input.teamId, false, async (tx, current) => {
    if (current.state !== "pending_deletion" && current.state !== "deleting") {
      return { ok: false, error: "not_pending" };
    }
    // `deletion_confirmed_at` is stamped by the guard; sending a new value makes a repeated
    // confirmation by the same person a change too.
    const team = await write(tx, input.teamId, {
      deletionConfirmedBy: input.by,
      deletionConfirmedAt: new Date(),
    });
    await recordAudit(tx, {
      action: "governance.workspace_deletion.resumed",
      teamId: team.id,
      target: { confirmed: true },
    });
    return { ok: true, team, previous: current };
  });
}
