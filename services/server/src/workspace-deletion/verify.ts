import {
  SYSTEM_ACTOR,
  TEAM_TABLES,
  bumpModelsConfig,
  sql,
  teamColumnsToClear,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import type { BifrostAdmin } from "../models/bifrost-admin.js";
import { gatewayTeamName, virtualKeyName } from "../models/desired.js";
import type { BlobStore } from "../retention/blobs.js";
import { auditTimeout } from "../retention/locks.js";
import {
  LABEL_TEAM_ID,
  LABEL_TEAM_NAMESPACE,
  type TeamNamespacePrefix,
} from "../sandbox/constants.js";
import type { KubeClient } from "../sandbox/kube.js";
import { teamNamespaceName } from "../sandbox/manifests.js";
import { lockDeletingTeam, type LaterStepContext, type LaterStepHandler } from "./deletion-job.js";
import { inRoot, referenced, teamRoots } from "./object-storage.js";
import { StepError, afterSuccess, type DeletionProgress } from "./progress.js";
import {
  afterVerifyFailure,
  buildSummary,
  keepsMatch,
  tombstoneSlug,
  type VerifyCheck,
} from "./tombstone.js";

/**
 * Step 15 of a Workspace's deletion (KOBE-796, spec delete-workspace §5.11, §5.14, D17), the
 * `verify` hook of the deletion job: nothing is left, then the `teams` row becomes the tombstone.
 *
 * Checks, in this order; the first that fails is named:
 * - `objects`: the Workspace's three folders (`teams/<id>/`, `skills/teams/<id>/`,
 *   `skills/drafts/<id>/`) hold nothing but what the object storage step keeps on purpose and
 *   reports (review g165 L3): keys a site-wide row still references (personal or catalog skill
 *   versions; checked again here) and keys of an odd shape (folder markers, `//`, `..`).
 * - `namespace`: the Workspace's namespace is gone (one labelled for another team is not its own).
 * - `gateway`: Bifrost has no team and no virtual key of the Workspace (when the site has models
 *   configured); a failure also nudges the model sync.
 * - In one team transaction under the deletion's lock: every team table (`table:<name>`, from the
 *   tenancy registry the deletion plan covers) has no row of the team, and the site-wide rows the
 *   settlement owns are settled (`site:<table>`): SSO access mappings, session pointers, open
 *   break-glass grants, open Site memory proposals, pending Registry submissions.
 *
 * Clean: in that same transaction the row becomes the tombstone through the `teams` guard
 * (`deleting` → `deleted`, which stamps `deleted_at`): the slug is released as
 * `deleted-<20 hex>`, `settings` cleared, `deletion_summary` written (counts, bytes, spend and
 * tokens by month, first and last activity), audited `step_completed` and
 * `governance.workspace.deleted`. A failure stays in `deleting` with the check named in the
 * progress (`verification`, and the job's last error, both in `GET …/deletion`) and sends the job
 * back to the step that owns it, at most three times in a row; then it stays here and the job's
 * failures add up to the halt (§5.16).
 */
export const VERIFY_MAX_KEYS = 1000;
const PAGE = 100;

export interface VerifyDeps {
  readonly db: KaijuDb;
  /** Undefined on a site without object storage: nothing can have been stored. */
  readonly blobs: BlobStore | undefined;
  /** Undefined when sandboxes are not configured: no team namespace can exist. */
  readonly teamNamespaces?:
    { readonly kube: Pick<KubeClient, "get">; readonly prefix: TeamNamespacePrefix } | undefined;
  /** Undefined when the site has no models settings: no gateway state can exist. */
  readonly gateway?: Pick<BifrostAdmin, "listTeams" | "listVirtualKeys"> | undefined;
  readonly log: Pick<Logger, "info" | "warn">;
}

/**
 * Every listed key of the three folders is one the object storage step keeps on purpose and
 * recorded (`progress.objects`): odd-shaped keys it reported, and keys a blob column still
 * references (checked again here), no more than its exact count ({@link keepsMatch}).
 */
async function objectsLeft(
  d: VerifyDeps,
  teamId: string,
  recorded: DeletionProgress["objects"],
): Promise<boolean> {
  const store = d.blobs;
  if (!store) return false;
  const keys: string[] = [];
  const odd: string[] = [];
  for (const root of teamRoots(store.prefix, teamId)) {
    let cursor: string | undefined;
    do {
      const page = await store.objects.list(root, {
        limit: PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const o of page.objects) {
        if (!o.key.startsWith(root)) continue;
        // Odd shapes are never deleted and are reported as kept (KOBE-794 review L1).
        (inRoot(root, o.key) ? keys : odd).push(o.key);
      }
      // More than the step ever keeps on purpose would be a leftover anyway.
      if (keys.length + odd.length > VERIFY_MAX_KEYS) return true;
      cursor = page.next;
    } while (cursor !== undefined);
  }
  if (keys.length === 0) return !keepsMatch({ odd, referenced: [], recorded });
  const kept = await withTeam(d.db, teamId, async (tx) => {
    await tx.execute(sql.raw(`SET TRANSACTION READ ONLY`));
    const out = new Set<string>();
    for (let i = 0; i < keys.length; i += PAGE) {
      for (const k of await referenced(tx, teamId, keys.slice(i, i + PAGE))) out.add(k);
    }
    return out;
  });
  if (keys.some((k) => !kept.has(k))) return true;
  return !keepsMatch({ odd, referenced: keys, recorded });
}

async function namespaceLeft(d: VerifyDeps, team: { id: string; slug: string }) {
  if (!d.teamNamespaces) return false;
  const { kube, prefix } = d.teamNamespaces;
  const name = teamNamespaceName(team, { teamNamespacePrefix: prefix });
  const ns = await kube.get({ apiVersion: "v1", kind: "Namespace", name });
  // One of that name labelled for another team (or none) was never this Workspace's (KOBE-795).
  return (
    ns !== undefined &&
    ns !== null &&
    ns.metadata.labels?.[LABEL_TEAM_NAMESPACE] === "true" &&
    ns.metadata.labels[LABEL_TEAM_ID] === team.id
  );
}

async function gatewayLeft(d: VerifyDeps, teamId: string): Promise<boolean> {
  if (!d.gateway) return false;
  const team = gatewayTeamName(teamId);
  const keyPrefix = virtualKeyName(teamId, "");
  const [teams, keys] = await Promise.all([d.gateway.listTeams(), d.gateway.listVirtualKeys()]);
  return teams.some((t) => t.name === team) || keys.some((k) => k.name.startsWith(keyPrefix));
}

/** The site-wide rows the settlement owns, still naming the Workspace (as it settles them). */
const SITE_CHECKS: readonly {
  readonly check: VerifyCheck;
  readonly exists: (t: string) => ReturnType<typeof sql>;
}[] = [
  {
    check: "site:sso_access_mappings",
    exists: (t) => sql`SELECT 1 FROM sso_access_mappings WHERE team_id = ${t}`,
  },
  {
    check: "site:session_active_teams",
    exists: (t) => sql`SELECT 1 FROM session_active_teams WHERE team_id = ${t}`,
  },
  {
    check: "site:user_last_teams",
    exists: (t) => sql`SELECT 1 FROM user_last_teams WHERE team_id = ${t}`,
  },
  {
    // Open grants the settlement could revoke: one whose subject is the only active site admin
    // is left to lapse (it reads nothing; review g167 H1) and does not count.
    check: "site:break_glass_grants",
    exists: (t) => sql`SELECT 1 FROM break_glass_grants g WHERE g.team_id = ${t}
      AND ((g.status = 'pending' AND g.request_expires_at > now())
        OR (g.status = 'approved' AND g.expires_at > now()))
      AND EXISTS (SELECT 1 FROM site_roles r JOIN users u ON u.id = r.user_id
                   WHERE u.deactivated_at IS NULL AND r.user_id IS DISTINCT FROM g.user_id)`,
  },
  {
    check: "site:site_memory_proposals",
    exists: (t) => sql`SELECT 1 FROM site_memory_proposals WHERE from_team_id = ${t}
      AND state IN ('awaiting_team', 'awaiting_site', 'changes_requested')`,
  },
  {
    check: "site:registry_versions",
    exists: (t) => sql`SELECT 1 FROM registry_versions
      WHERE publisher = 'maintainer' AND state IN ('submitted', 'in_review', 'changes_requested')
        AND source->>'scope' = 'team' AND source->>'teamId' = ${t}`,
  },
];

/** The deletion plan's `clear` columns (KOBE-1096), still naming the Workspace. */
const CLEARED_COLUMN_CHECKS = teamColumnsToClear().map((c) => ({
  check: `site:${c.table}.${c.column}` as VerifyCheck,
  exists: (t: string) =>
    sql`SELECT 1 FROM ${sql.identifier(c.table)} WHERE ${sql.identifier(c.column)} = ${t}`,
}));

/** The first table or site-wide check that still finds something, or undefined. */
async function rowsLeft(tx: KaijuTx, teamId: string): Promise<VerifyCheck | undefined> {
  const checks: { check: VerifyCheck; exists: ReturnType<typeof sql> }[] = [
    ...TEAM_TABLES.map((t) => ({
      check: `table:${t}` as VerifyCheck,
      exists: sql`SELECT 1 FROM ${sql.identifier(t)} WHERE team_id = ${teamId}`,
    })),
    ...[...SITE_CHECKS, ...CLEARED_COLUMN_CHECKS].map((c) => ({
      check: c.check,
      exists: c.exists(teamId),
    })),
  ];
  // One round trip: the names of the checks that found a row, in order.
  const res = await tx.execute<{ found: string[] | null }>(sql`
    SELECT array_remove(ARRAY[${sql.join(
      checks.map((c) => sql`CASE WHEN EXISTS (${c.exists}) THEN ${c.check} END`),
      sql`, `,
    )}]::text[], NULL) AS found`);
  const found = res.rows[0]?.found ?? [];
  return found[0] as VerifyCheck | undefined;
}

type Outcome = "stale" | "deleted" | VerifyCheck;

/** The last checks and the tombstone, in one team transaction under the deletion's lock. */
function tombstone(d: VerifyDeps, teamId: string): Promise<Outcome> {
  return withTeam(d.db, teamId, async (tx): Promise<Outcome> => {
    const p = await lockDeletingTeam(tx, teamId);
    if (p.unit !== "step:verify" || p.halted) return "stale";
    const left = await rowsLeft(tx, teamId);
    if (left) return left;
    const summary = buildSummary(p);
    if (p.snapshotUnreadable) {
      // Review g167 L3: never silent. The summary carries the flag too.
      d.log.warn(
        { team_id: teamId },
        "workspace deletion: the snapshot could not be read; the tombstone lacks counts, bytes and spend",
      );
    }
    const final = { ...afterSuccess(p), waiting: null, verification: null };
    await auditTimeout(tx);
    await recordAudit(tx, {
      action: "governance.workspace_deletion.step_completed",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { step: "verify", rows: 0 },
    });
    await recordAudit(tx, {
      action: "governance.workspace.deleted",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { rows: summary.rowsTotal, objects: summary.objects.deleted },
    });
    // The guard allows deleting → deleted only, stamps deleted_at and allows the slug change.
    const res = await tx.execute(sql`
      UPDATE teams
         SET state = 'deleted', slug = ${tombstoneSlug(teamId)}, settings = '{}'::jsonb,
             deletion_summary = ${JSON.stringify(summary)}::jsonb,
             deletion_progress = ${JSON.stringify(final)}::jsonb
       WHERE id = ${teamId} AND state = 'deleting'`);
    if ((res.rowCount ?? 0) !== 1) throw new StepError("tombstone: the workspace left deleting");
    return "deleted";
  });
}

/** Records the failed check (and sends the job back), then fails the step with its name. */
async function fail(
  d: VerifyDeps,
  teamId: string,
  ctx: Pick<LaterStepContext, "update" | "now">,
  check: VerifyCheck,
): Promise<never> {
  await ctx.update((p) =>
    p.unit === "step:verify" && !p.halted ? afterVerifyFailure(p, check, ctx.now()) : undefined,
  );
  if (check === "gateway") {
    // The model sync drops the Workspace from Bifrost; a bumped version asks it for a pass now.
    await d.db.transaction((tx) => bumpModelsConfig(tx));
  }
  d.log.warn({ team_id: teamId, check }, "workspace deletion verification found something left");
  throw new StepError(`nothing-left check failed: ${check}`);
}

/** The deletion job's `verify` hook (see the module comment). */
export function verifyStep(d: VerifyDeps): LaterStepHandler {
  return async (teamId, ctx) => {
    const res = await d.db.execute<{ slug: string }>(
      sql`SELECT slug FROM teams WHERE id = ${teamId} AND state = 'deleting'`,
    );
    const slug = res.rows[0]?.slug;
    if (slug === undefined) return { done: false };
    if (await objectsLeft(d, teamId, ctx.progress.objects)) {
      return fail(d, teamId, ctx, "objects");
    }
    if (await namespaceLeft(d, { id: teamId, slug })) return fail(d, teamId, ctx, "namespace");
    if (await gatewayLeft(d, teamId)) return fail(d, teamId, ctx, "gateway");
    const outcome = await tombstone(d, teamId);
    if (outcome === "stale") return { done: false };
    if (outcome !== "deleted") return fail(d, teamId, ctx, outcome);
    d.log.info({ team_id: teamId }, "workspace deleted: nothing left, tombstone written");
    return { done: true };
  };
}
