import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import {
  inArray,
  readWorkspaceDeletionRule,
  sql,
  users,
  type KaijuDb,
  type WorkspaceDeletionRule,
} from "@kaiju/db";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { logger } from "../logger.js";
import { teamSlugSchema } from "../teams/schemas.js";
import { applyApprovalEffects, applyCancelEffects } from "../workspace-deletion/effects.js";
import {
  mailCancelNotices,
  mailDeletionAdmins,
  noticeMembers,
} from "../workspace-deletion/notify.js";
import { progressView } from "../workspace-deletion/progress.js";
import { deletionSummaryOf } from "../workspace-deletion/summary.js";
import {
  approveDeletion,
  cancelDeletion,
  confirmDeletion,
  denyDeletion,
  readDeletion,
  requestDeletion,
  withdrawDeletion,
  type DeletionErrorCode,
  type DeletionResult,
  type DeletionRow,
} from "../workspace-deletion/store.js";

type Ctx = Context<{ Variables: AuthVariables }>;

const log = logger.child({ component: "workspace-deletion" });

/** Like legal-hold reasons: stored on the request (§5.3), at most 2000 characters. */
const reason = z.string().trim().min(10, "Explain why in at least 10 characters.").max(2000);
/** The Workspace's slug, typed again as the confirmation (§5.3). */
export const deletionRequestSchema = z.strictObject({ reason, slug: teamSlugSchema });
export const deletionApproveSchema = z.strictObject({ slug: teamSlugSchema });
export const deletionCancelSchema = z.strictObject({ reason });
const teamIdSchema = z.uuid().transform((v) => v.toLowerCase());

const ERRORS = {
  team_not_found: [404, "No team with that id."],
  slug_mismatch: [400, "Type the workspace's slug exactly to confirm."],
  already_requested: [409, "A deletion of this workspace has already been requested."],
  not_requested: [409, "Nobody has asked to delete this workspace."],
  not_pending: [409, "This workspace is not in the state this step needs."],
  cannot_deny_own: [403, "Withdraw your own request instead of denying it."],
  not_requester: [403, "Only the admin who asked for the deletion can withdraw the request."],
  not_allowed: [403, "The site's approval rule does not let you do this."],
  refused: [409, "This workspace cannot be deleted now."],
  legal_hold: [409, "A legal hold covers this workspace."],
  busy: [409, "Another change held this workspace; try again."],
} as const satisfies Record<DeletionErrorCode, readonly [number, string]>;

function fail(c: Ctx, result: Extract<DeletionResult, { ok: false }>) {
  const [status, fallback] = ERRORS[result.error];
  return c.json({ code: result.error, message: result.message ?? fallback }, status);
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

async function namesOf(db: KaijuDb, ids: readonly (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * What stands in the way of a request or approval right now, from the guard's own helpers (the
 * guard checks them again on the write): the Registry team, the last active Workspace, a legal
 * hold (Workspace, member in it, or Site-wide). During the grace period only a hold matters (it
 * keeps the Workspace pending and needs a new confirmation after its release, §5.6).
 */
async function blockersOf(db: KaijuDb, row: DeletionRow): Promise<string[]> {
  if (row.state === "deleting") {
    // A halted deletion resumes only once no hold covers it (the guard refuses `/confirm` then).
    const held = await db.execute<{ held: boolean }>(
      sql`SELECT public.workspace_hold_blocks(${row.id}::uuid) AS held`,
    );
    return held.rows[0]?.held ? ["legal_hold"] : [];
  }
  if (row.state !== "active" && row.state !== "pending_deletion") return [];
  const res = await db.execute<{ last: boolean; held: boolean }>(sql`
    SELECT NOT EXISTS (
             -- team-walker-ok: counts the other active Workspaces (the guard's last-Workspace rule).
             SELECT 1 FROM teams o
              WHERE o.id <> ${row.id} AND NOT o.registry AND o.state = 'active') AS last,
           public.workspace_hold_blocks(${row.id}::uuid) AS held`);
  const r = res.rows[0];
  if (row.state === "pending_deletion") return r?.held ? ["legal_hold"] : [];
  return [
    ...(row.registry ? ["registry_team"] : []),
    ...(r?.last ? ["last_workspace"] : []),
    ...(r?.held ? ["legal_hold"] : []),
  ];
}

interface ViewerFacts {
  /** The rule lets the viewer request, approve, deny or confirm (the guard's own helper). */
  readonly mayAct: boolean;
  /** Another active Site admin or owner exists, so the viewer cannot approve their own request. */
  readonly otherAdmin: boolean;
  /** The grace period in force (30 days unless a test site shortened it), in seconds. */
  readonly graceSeconds: number;
  /** When the grace period would end if the deletion were approved now. */
  readonly endsIfApprovedNow: Date;
  /** A hold was released since the approval (or the last confirmation): confirm again (§5.6). */
  readonly confirmationNeeded: boolean;
  /** The requester still passes the stored rule (the guard refuses the approval otherwise). */
  readonly requesterMayAct: boolean;
}

async function viewerFacts(
  db: KaijuDb,
  row: DeletionRow,
  rule: WorkspaceDeletionRule,
  viewerId: string,
): Promise<ViewerFacts> {
  const since = row.deletionConfirmedAt ?? row.deletionApprovedAt;
  const res = await db.execute<{
    may_act: boolean;
    other_admin: boolean;
    grace_seconds: string | number;
    ends: Date | string;
    released: boolean;
    requester_may_act: boolean;
  }>(sql`
    SELECT public.workspace_deletion_may_act(${rule}, ${viewerId}::uuid) AS may_act,
           EXISTS (SELECT 1 FROM site_roles r JOIN users u ON u.id = r.user_id
                    WHERE r.user_id <> ${viewerId}::uuid AND u.deactivated_at IS NULL) AS other_admin,
           extract(epoch FROM public.workspace_deletion_grace()) AS grace_seconds,
           now() + public.workspace_deletion_grace() AS ends,
           ${since === null ? sql`false` : sql`public.workspace_hold_released_since(${row.id}::uuid, ${since.toISOString()}::timestamptz)`} AS released,
           public.workspace_deletion_may_act(${rule}, ${row.deletionRequestedBy}::uuid) AS requester_may_act`);
  const r = res.rows[0];
  return {
    mayAct: r?.may_act === true,
    otherAdmin: r?.other_admin === true,
    graceSeconds: Number(r?.grace_seconds ?? 0),
    endsIfApprovedNow: new Date(r?.ends ?? Date.now()),
    confirmationNeeded: row.state === "pending_deletion" && r?.released === true,
    requesterMayAct: r?.requester_may_act === true,
  };
}

/**
 * The deletion as Site admins see it. `actions` are what the viewer may try (a courtesy that
 * mirrors the guard; the guard decides): request, approve, deny and confirm only for the people
 * the approval rule allows (the stored rule once requested), approve not for the requester while
 * another Site admin could approve, withdraw for the requester, cancel for any Site admin.
 * `summary` (counts, people left with no Workspace) is recomputed on every read while the
 * Workspace is active or pending, so the approver sees the same summary, up to date (§5.3).
 */
async function deletionJson(db: KaijuDb, row: DeletionRow, viewerId: string) {
  const names = await namesOf(db, [
    row.deletionRequestedBy,
    row.deletionApprovedBy,
    row.deletionConfirmedBy,
  ]);
  const person = (id: string | null) => (id ? { id, name: names.get(id) ?? null } : null);
  const requested = row.state === "active" && row.deletionRequestedBy !== null;
  const own = row.deletionRequestedBy === viewerId;
  const rule = row.deletionRule ?? (await readWorkspaceDeletionRule(db));
  const facts = await viewerFacts(db, row, rule, viewerId);
  const visible = row.state === "active" || row.state === "pending_deletion";
  const blockers = await blockersOf(db, row);
  const clear = blockers.length === 0;
  const progress =
    row.state === "deleting" ? progressView(row.deletionProgress, row.deletionStartedAt) : null;
  return {
    teamId: row.id,
    slug: row.slug,
    name: row.name,
    state: row.state,
    rule,
    blockers,
    summary: visible ? await deletionSummaryOf(db, row.id) : null,
    grace: {
      days: Math.round(facts.graceSeconds / 86_400),
      seconds: facts.graceSeconds,
      // The end date the dialog shows: if approved now, or the stored one once approved.
      endsAt: iso(row.deleteAfter) ?? facts.endsIfApprovedNow.toISOString(),
    },
    request: requested
      ? {
          requestedBy: person(row.deletionRequestedBy),
          requestedAt: iso(row.deletionRequestedAt),
          reason: row.deletionReason,
          requesterMayAct: facts.requesterMayAct,
        }
      : null,
    approval:
      row.state !== "active" && row.deletionApprovedBy !== null
        ? {
            requestedBy: person(row.deletionRequestedBy),
            requestedAt: iso(row.deletionRequestedAt),
            reason: row.deletionReason,
            approvedBy: person(row.deletionApprovedBy),
            approvedAt: iso(row.deletionApprovedAt),
            selfApproved: row.deletionSelfApproved,
            deleteAfter: iso(row.deleteAfter),
            confirmedBy: person(row.deletionConfirmedBy),
            confirmedAt: iso(row.deletionConfirmedAt),
            confirmationNeeded: facts.confirmationNeeded,
          }
        : null,
    // The deletion job's progress (KOBE-793): step, counts, a halt and the last error's message.
    progress,
    // The tombstone (KOBE-796, §5.14): when the Workspace was deleted and the totals it keeps.
    tombstone:
      row.state === "deleted"
        ? { deletedAt: iso(row.deletedAt), summary: row.deletionSummary ?? null }
        : null,
    actions: {
      // Never what the guard would refuse (review g163 M1, L1, L2): a blocker (a hold placed after
      // the request, the last Workspace), a requester the rule no longer allows, an active hold.
      request: row.state === "active" && !requested && facts.mayAct && clear,
      approve:
        requested &&
        clear &&
        facts.mayAct &&
        facts.requesterMayAct &&
        (!own || rule === "owner_only" || !facts.otherAdmin),
      deny: requested && !own && facts.mayAct,
      withdraw: requested && own,
      cancel: row.state === "pending_deletion",
      // Pending with a released hold to confirm, or a halted deletion to resume (KOBE-793).
      confirm: (facts.confirmationNeeded || progress?.halted != null) && facts.mayAct && clear,
    },
  };
}

/**
 * A Workspace's deletion (KOBE-790, spec delete-workspace §5.3-§5.6, §5.15), under
 * `/v1/site/teams/:teamId/deletion`. Request, approve, deny, withdraw and confirm need
 * `site.teams.delete` (Site admins and the owner); cancel needs `site.teams.delete_cancel` (any
 * Site admin, alone). The approval rule itself (two Site admins, or the Site owner only) is
 * enforced by the `teams` guard trigger, so a request the rule does not allow is refused there
 * (403 `not_allowed`). No endpoint or option deactivates an account (§5.5, Q5).
 */
export function siteTeamDeletionRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  const canDelete = requireSitePermission("site.teams.delete");
  const canCancel = requireSitePermission("site.teams.delete_cancel");
  // Built per call, not at construction: thread reads must not touch `deps.runs` or the
  // hibernator just because the app was built (threads.list.db.test "Postgres alone").
  const effectsDeps = () => ({
    db,
    runs: deps.runs,
    hibernator: deps.teamHibernator,
    log,
  });

  const teamOf = (c: Ctx) => param(c, "teamId", teamIdSchema);
  const viewer = (c: Ctx) => c.get("user").id;
  const answer = async (c: Ctx, team: DeletionRow, extra: object = {}, status: 200 | 201 = 200) =>
    c.json({ deletion: await deletionJson(db, team, viewer(c)), ...extra }, status);

  app.get("/", canDelete, async (c) => {
    const teamId = teamOf(c);
    if (!teamId.success) return invalidRequest(c);
    const row = await readDeletion(db, teamId.data);
    if (!row) return fail(c, { ok: false, error: "team_not_found" });
    return answer(c, row);
  });

  app.post("/", canDelete, async (c) => {
    const teamId = teamOf(c);
    const body = await parseBody(c, deletionRequestSchema);
    if (!teamId.success || !body) {
      return invalidRequest(c, "Give a reason (10-2000 characters) and the workspace's slug.");
    }
    const by = viewer(c);
    const result = await requestDeletion(db, { teamId: teamId.data, by, ...body });
    if (!result.ok) return fail(c, result);
    mailDeletionAdmins(
      deps,
      result.team,
      {
        kind: "requested",
        by,
        reason: body.reason,
        ownerOnly: result.team.deletionRule === "owner_only",
      },
      { log },
    );
    return answer(c, result.team, {}, 201);
  });

  app.post("/approve", canDelete, async (c) => {
    const teamId = teamOf(c);
    const body = await parseBody(c, deletionApproveSchema);
    if (!teamId.success || !body) return invalidRequest(c, "Type the workspace's slug to confirm.");
    const by = viewer(c);
    const result = await approveDeletion(db, { teamId: teamId.data, by, slug: body.slug });
    if (!result.ok) return fail(c, result);
    const team = result.team;
    // The state is pending_deletion and committed: stop what runs, in §5.4's order.
    const effects = await applyApprovalEffects(effectsDeps(), team.id, by);
    const deleteAfter = team.deleteAfter ?? new Date();
    mailDeletionAdmins(deps, team, { kind: "approved", by, deleteAfter }, { log });
    deps.background.run(
      "workspace deletion notices failed",
      async () => {
        // Every member gets the bell notice; admins get the admins' email instead of theirs.
        await noticeMembers(
          { db, mailer: deps.mailer, publicUrl: deps.publicUrl, log },
          { team, notice: "scheduled", approverId: by, deleteAfter },
        );
      },
      { team_id: team.id },
    );
    return answer(c, team, { effects });
  });

  const decide =
    (
      action: (
        db: KaijuDb,
        input: { readonly teamId: string; readonly by: string },
      ) => Promise<DeletionResult>,
    ) =>
    async (c: Ctx) => {
      const teamId = teamOf(c);
      if (!teamId.success) return invalidRequest(c);
      const result = await action(db, { teamId: teamId.data, by: viewer(c) });
      return result.ok ? answer(c, result.team) : fail(c, result);
    };
  app.post("/deny", canDelete, decide(denyDeletion));
  app.post("/withdraw", canDelete, decide(withdrawDeletion));
  app.post("/confirm", canDelete, decide(confirmDeletion));

  app.post("/cancel", canCancel, async (c) => {
    const teamId = teamOf(c);
    const body = await parseBody(c, deletionCancelSchema);
    if (!teamId.success || !body) return invalidRequest(c, "Give a reason (10-2000 characters).");
    const by = viewer(c);
    const result = await cancelDeletion(db, { teamId: teamId.data, by, reason: body.reason });
    if (!result.ok) return fail(c, result);
    const cancelledId = result.team.id;
    // Every member hears of the cancel (KOBE-862), in the bell and by email; the admins get the
    // admins' email below instead of the member one. No mail relay: no notice, as at approval.
    const notice = deps.mailer.disabled
      ? undefined
      : {
          by,
          mail: (emails: readonly string[]) => {
            deps.background.run(
              "workspace deletion cancel notices failed",
              () =>
                mailCancelNotices(
                  { db, mailer: deps.mailer, publicUrl: deps.publicUrl, log },
                  cancelledId,
                  emails,
                  { skipAdmins: true },
                ),
              { team_id: cancelledId },
            );
            return Promise.resolve();
          },
        };
    const effects = await applyCancelEffects(effectsDeps(), cancelledId, notice);
    mailDeletionAdmins(deps, result.team, { kind: "cancelled", by, reason: body.reason }, { log });
    return answer(c, result.team, { effects });
  });

  return app;
}
