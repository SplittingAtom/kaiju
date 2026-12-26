import {
  SYSTEM_ACTOR,
  and,
  breakGlassGrants,
  eq,
  notifyEgressChanged,
  sql,
  teamColumnsToClear,
  withTeam,
  type KaijuDb,
  type KaijuTx,
  type TeamRole,
} from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import {
  activeTeamAdmins,
  enqueueNotifications,
  type QueuedCounts,
} from "../break-glass/outbox.js";
import { activeSiteAdmins, type GrantRow } from "../break-glass/store.js";
import { dropOptoutSummaryOf } from "../connectors/skill-sync/optout-summary.js";
import { auditTimeout } from "../retention/locks.js";
import { inRegistryTx } from "../skills/registry/registry-tx.js";
import { cancelOpenReruns } from "../skills/registry/rerun.js";
import { lockDeletingTeam, writeProgress, type LaterStepHandler } from "./deletion-job.js";
import {
  afterSuccess,
  initialSettlement,
  parseProgress,
  type DeletionProgress,
  type SettlementProgress,
} from "./progress.js";

/**
 * Step 14 of a Workspace's deletion (KOBE-796, spec delete-workspace §5.10, Q6; review g164 L5),
 * the `settlement` hook of the deletion job: the site-wide rows that name the Workspace.
 *
 * 1. **Site memory proposals** still open (`awaiting_team`, `awaiting_site`,
 *    `changes_requested`) are withdrawn by the system (`memory.site_proposal.withdrawn`, `by:
 *    workspace_deletion`); decided ones (approved, merged, rejected, expired) and earlier
 *    withdrawals are kept. Every row stays and points at the tombstone (the RESTRICT key holds,
 *    D3). The Workspace's reminders went with its rows; relayed ones are dropped at send.
 * 2. **Registry submissions** of the Workspace's team skills still pending (submitted, in
 *    review, changes requested) are retracted (`registry.retracted`, `reason:
 *    workspace_deletion`) with their open re-runs cancelled, in the Registry team's transaction as
 *    a reviewer's decision is; the review history names the deletion's approver with a note.
 *    Approved catalog versions stay; reviewers see the source as "deleted workspace <name>".
 * 3. **Access**, in one transaction: break-glass grants still open (pending, or approved and in
 *    their window) are revoked through the guard's existing rule, as the deletion's approver or
 *    another active site admin who is not the grant's subject ({@link pickRevoker}; audited
 *    `governance.break_glass.revoked {reason: workspace_deletion}` as the system, rows kept); a
 *    grant nobody may revoke is left to lapse (it reads nothing; counted, logged), SSO
 *    access mappings naming the Workspace are deleted (`identity.sso.mapping.deleted`), session
 *    pointers are cleared (a session then starts in another of the person's Workspaces, or in
 *    none), the plan's `clear` columns are set to NULL (a draft held by one of its runs is
 *    released, KOBE-1096), its connector skill opt-out summary rows are deleted (KOBE-1027), the egress proxies
 *    get the team hint, and the step's `step_completed` row is written.
 *
 * Each batch runs under the deletion's lock ({@link lockDeletingTeam}: legal-hold lock shared,
 * `teams` row FOR UPDATE, hold check; a hold halts the deletion) and writes the step's record in
 * the same transaction, so it resumes where it stopped. Nothing here deletes Workspace content.
 */
export const SETTLEMENT_BATCH = 200;
const STEP = "settlement";
const OPEN_PROPOSAL = sql`('awaiting_team', 'awaiting_site', 'changes_requested')`;
const DECIDED_PROPOSAL = sql`('approved', 'merged', 'rejected', 'expired')`;
const PENDING_SUBMISSION = sql`('submitted', 'in_review', 'changes_requested')`;

export interface SettlementDeps {
  readonly db: KaijuDb;
  readonly log: Pick<Logger, "info" | "warn">;
}

/** The step's record, or undefined when another leader moved on or the deletion halted. */
function current(p: DeletionProgress): SettlementProgress | undefined {
  if (p.unit !== `step:${STEP}` || p.halted) return undefined;
  return p.settlement ?? initialSettlement();
}

function withSettlement(p: DeletionProgress, s: SettlementProgress, rows = 0): DeletionProgress {
  return {
    ...afterSuccess(p),
    waiting: null,
    settlement: s,
    rows: { ...p.rows, [STEP]: (p.rows[STEP] ?? 0) + rows },
  };
}

/** One batch of open Site memory proposals withdrawn; the kept ones counted at the end. */
async function proposalsBatch(tx: KaijuTx, teamId: string, s: SettlementProgress) {
  const res = await tx.execute<{ id: string; proposer_id: string; state: string }>(sql`
    WITH due AS (
      SELECT id, state FROM site_memory_proposals
       WHERE from_team_id = ${teamId} AND state IN ${OPEN_PROPOSAL}
       ORDER BY id LIMIT ${SETTLEMENT_BATCH} FOR UPDATE)
    UPDATE site_memory_proposals p SET state = 'withdrawn', updated_at = now()
      FROM due WHERE p.id = due.id
    RETURNING p.id, p.proposer_id, due.state`);
  if (res.rows.length > 0) await auditTimeout(tx);
  for (const r of res.rows) {
    await recordAudit(tx, {
      action: "memory.site_proposal.withdrawn",
      actor: SYSTEM_ACTOR,
      teamId,
      target: {
        proposalId: r.id,
        proposerId: r.proposer_id,
        by: "workspace_deletion",
        fromState: r.state as "awaiting_team" | "awaiting_site" | "changes_requested",
      },
    });
  }
  const withdrawn = s.proposalsWithdrawn + res.rows.length;
  if (res.rows.length >= SETTLEMENT_BATCH) {
    return { s: { ...s, proposalsWithdrawn: withdrawn }, rows: res.rows.length };
  }
  const kept = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM site_memory_proposals
     WHERE from_team_id = ${teamId} AND state IN ${DECIDED_PROPOSAL}`);
  return {
    s: {
      ...s,
      phase: "submissions" as const,
      proposalsWithdrawn: withdrawn,
      proposalsKept: kept.rows[0]?.n ?? 0,
    },
    rows: res.rows.length,
  };
}

/** One batch of the Workspace's pending Registry submissions retracted. */
async function submissionsBatch(
  tx: KaijuTx,
  registryTeamId: string | null,
  teamId: string,
  s: SettlementProgress,
) {
  const approver = await tx.execute<{ by: string | null }>(
    sql`SELECT deletion_approved_by AS by FROM teams WHERE id = ${teamId}`,
  );
  const actor = approver.rows[0]?.by;
  const res = await tx.execute<{ id: string }>(sql`
    WITH pending AS (
      SELECT id FROM registry_versions
       WHERE publisher = 'maintainer' AND state IN ${PENDING_SUBMISSION}
         AND source->>'scope' = 'team' AND source->>'teamId' = ${teamId}
       ORDER BY id LIMIT ${SETTLEMENT_BATCH} FOR UPDATE)
    UPDATE registry_versions v
       SET state = 'retracted', claimed_by = NULL, claimed_at = NULL, updated_at = now()
      FROM pending WHERE v.id = pending.id
    RETURNING v.id`);
  if (res.rows.length > 0 && !actor) {
    // Cannot happen (a Workspace reaches `deleting` only approved); the history needs a person.
    throw new Error("settlement: the deletion has no approver to name in the review history");
  }
  for (const r of res.rows) {
    await tx.execute(sql`
      INSERT INTO registry_review_events (version_id, actor_id, action, note)
      VALUES (${r.id}, ${actor ?? null}, 'retracted',
              'Withdrawn by Kaiju: the workspace that submitted it was deleted.')`);
    if (registryTeamId) await cancelOpenReruns(tx, registryTeamId, r.id);
  }
  if (res.rows.length > 0) await auditTimeout(tx);
  for (const r of res.rows) {
    await recordAudit(tx, {
      action: "registry.retracted",
      actor: SYSTEM_ACTOR,
      target: { registryVersionId: r.id, reason: "workspace_deletion" },
    });
  }
  const withdrawn = s.submissionsWithdrawn + res.rows.length;
  const more = res.rows.length >= SETTLEMENT_BATCH;
  return {
    s: { ...s, phase: more ? s.phase : ("access" as const), submissionsWithdrawn: withdrawn },
    rows: res.rows.length,
  };
}

/**
 * Who the deletion revokes a break-glass grant as (review g167 H1): no new rule in the grants
 * guard, so the existing one applies, which lets any active site admin but the grant's subject
 * revoke. The deletion's approver when they still qualify, else the first other active site admin
 * (by id, so overlapping leaders agree); null when the only active site admin is the subject.
 */
export function pickRevoker(input: {
  readonly approver: string | null;
  readonly subject: string | null;
  readonly admins: readonly string[];
}): string | null {
  const eligible = input.admins.filter((a) => a !== input.subject);
  if (input.approver !== null && eligible.includes(input.approver)) return input.approver;
  return [...eligible].sort()[0] ?? null;
}

/** Break-glass, SSO mappings, session pointers and the proxies' hint, in one transaction. */
async function accessBatch(tx: KaijuTx, teamId: string, s: SettlementProgress) {
  // Open as `effectiveStatus` reads it: a lapsed request or an ended window is the sweep's to expire.
  const open = await tx
    .select()
    .from(breakGlassGrants)
    .where(
      and(
        eq(breakGlassGrants.teamId, teamId),
        sql`((${breakGlassGrants.status} = 'pending' AND ${breakGlassGrants.requestExpiresAt} > now())
          OR (${breakGlassGrants.status} = 'approved' AND ${breakGlassGrants.expiresAt} > now()))`,
      ),
    )
    .orderBy(breakGlassGrants.id)
    .for("update");
  const approver = await tx.execute<{ by: string | null }>(
    sql`SELECT deletion_approved_by AS by FROM teams WHERE id = ${teamId}`,
  );
  const admins = (await activeSiteAdmins(tx)).map((a) => a.id);
  // Revoking an active grant tells the team's admins; reading them sets the team context, which a
  // transaction allows once (KOBE-1049: a second active grant failed the batch on every retry).
  const teamAdmins = open.some((g) => g.status === "approved")
    ? await activeTeamAdmins(tx, teamId)
    : undefined;
  const revoked: { g: GrantRow; by: string; wasActive: boolean; n: QueuedCounts }[] = [];
  let left = 0;
  for (const g of open) {
    const by = pickRevoker({ approver: approver.rows[0]?.by ?? null, subject: g.userId, admins });
    if (by === null) {
      // It reads nothing (every row is gone) and lapses within 24 h through the sweep.
      left += 1;
      continue;
    }
    const [row] = await tx
      .update(breakGlassGrants)
      .set({ status: "revoked", decidedBy: by })
      .where(eq(breakGlassGrants.id, g.id))
      .returning();
    if (!row) throw new Error("settlement: break-glass revocation returned no row");
    // `approved` rows were picked inside their window: access was live until now.
    const wasActive = g.status === "approved";
    revoked.push({
      g: row,
      by,
      wasActive,
      n: await enqueueNotifications(tx, row, "revoked", {
        actorId: by,
        wasActive,
        ...(teamAdmins ? { teamAdmins } : {}),
      }),
    });
  }
  const mappings = await tx.execute<{ id: string; provider_id: string; role: string }>(sql`
    DELETE FROM sso_access_mappings WHERE team_id = ${teamId} RETURNING id, provider_id, role`);
  const sessions = await tx.execute(
    sql`DELETE FROM session_active_teams WHERE team_id = ${teamId}`,
  );
  const last = await tx.execute(sql`DELETE FROM user_last_teams WHERE team_id = ${teamId}`);
  // Site-wide columns naming the Workspace that the deletion plan clears (KOBE-1096): today a
  // personal or gallery draft's hold by a run of this Workspace, which is gone.
  const cleared = await clearTeamColumns(tx, teamId);
  // The Workspace's line in the Site admin's connector skill opt-out summary (KOBE-1027).
  const optouts = await dropOptoutSummaryOf(tx, teamId);
  const pointers = (sessions.rowCount ?? 0) + (last.rowCount ?? 0) + cleared;
  // The egress proxies drop what they cached for the team (the mcp-proxy asks the server).
  await notifyEgressChanged(tx, teamId);
  const next: SettlementProgress = {
    ...s,
    phase: "done",
    grantsRevoked: s.grantsRevoked + revoked.length,
    grantsLeftToLapse: left,
    mappingsDeleted: s.mappingsDeleted + mappings.rows.length,
    pointersCleared: s.pointersCleared + pointers,
  };
  const rows = revoked.length + mappings.rows.length + pointers + optouts;
  await auditTimeout(tx);
  for (const { g, wasActive, n } of revoked) {
    await recordAudit(tx, {
      action: "governance.break_glass.revoked",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { grantId: g.id, wasActive, reason: "workspace_deletion", ...n },
    });
  }
  for (const m of mappings.rows) {
    await recordAudit(tx, {
      action: "identity.sso.mapping.deleted",
      actor: SYSTEM_ACTOR,
      target: {
        providerId: m.provider_id,
        mappingId: m.id,
        teamId,
        role: m.role as TeamRole,
      },
    });
  }
  return { s: next, rows, left };
}

/** Sets every `clear` column of the deletion plan naming `teamId` to NULL; the rows changed. */
export async function clearTeamColumns(tx: KaijuTx, teamId: string): Promise<number> {
  let n = 0;
  for (const c of teamColumnsToClear()) {
    const set = [c.column, ...c.alsoClears].map((col) => sql`${sql.identifier(col)} = NULL`);
    const res = await tx.execute(
      sql`UPDATE ${sql.identifier(c.table)} SET ${sql.join(set, sql`, `)}
           WHERE ${sql.identifier(c.column)} = ${teamId}`,
    );
    n += res.rowCount ?? 0;
  }
  return n;
}

/** Runs the batch for the record's phase under the deletion's lock; undefined when stale. */
async function step(d: SettlementDeps, teamId: string): Promise<SettlementProgress | undefined> {
  const run = async (
    tx: KaijuTx,
    work: (
      s: SettlementProgress,
    ) => Promise<{ readonly s: SettlementProgress; readonly rows: number }>,
  ) => {
    const p = await lockDeletingTeam(tx, teamId);
    const s = current(p);
    if (!s) return undefined;
    const out = await work(s);
    const progress = withSettlement(p, out.s, out.rows);
    if (out.s.phase === "done") {
      await auditTimeout(tx);
      await recordAudit(tx, {
        action: "governance.workspace_deletion.step_completed",
        actor: SYSTEM_ACTOR,
        teamId,
        target: { step: STEP, rows: progress.rows[STEP] ?? 0 },
      });
    }
    await writeProgress(tx, teamId, progress);
    return out.s;
  };
  const peek = await d.db.execute<{ deletion_progress: unknown }>(
    sql`SELECT deletion_progress FROM teams WHERE id = ${teamId} AND state = 'deleting'`,
  );
  if (!peek.rows[0]) return undefined;
  const s = current(parseProgress(peek.rows[0].deletion_progress));
  if (!s) return undefined;
  if (s.phase === "done") return s;
  if (s.phase === "submissions") {
    // Registry rows are site-wide; the re-runs they cancel are the Registry team's rows.
    return inRegistryTx(d.db, (tx, registryTeamId) =>
      run(tx, (cur) => submissionsBatch(tx, registryTeamId, teamId, cur)),
    );
  }
  if (s.phase === "access") {
    // Site-wide tables only; the break-glass outbox reads team admins in its own team context,
    // as a revocation by a site admin does.
    return d.db.transaction((tx) => run(tx, (cur) => accessBatch(tx, teamId, cur)));
  }
  return withTeam(d.db, teamId, (tx) => run(tx, (cur) => proposalsBatch(tx, teamId, cur)));
}

/**
 * The deletion job's `settlement` hook: batches until the step is done, `stop()` says so, or
 * another leader moved on. Errors (a hold: `HoldFound`) reach the job, which halts or retries.
 */
export function settlementStep(d: SettlementDeps): LaterStepHandler {
  return async (teamId, ctx) => {
    for (;;) {
      if (ctx.stop()) return { done: false };
      const s = await step(d, teamId);
      if (!s) return { done: false };
      if (s.phase === "done") {
        d.log.info(
          {
            team_id: teamId,
            step: STEP,
            proposals_withdrawn: s.proposalsWithdrawn,
            submissions_withdrawn: s.submissionsWithdrawn,
            grants_revoked: s.grantsRevoked,
            grants_left_to_lapse: s.grantsLeftToLapse,
            mappings_deleted: s.mappingsDeleted,
            pointers_cleared: s.pointersCleared,
          },
          "workspace deletion settled",
        );
        if (s.grantsLeftToLapse > 0) {
          d.log.warn(
            { team_id: teamId, grants: s.grantsLeftToLapse },
            "workspace deletion: break-glass grants left to lapse (no site admin but their subject)",
          );
        }
        return { done: true };
      }
    }
  };
}
