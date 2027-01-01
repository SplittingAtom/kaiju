import { periodStarts, scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { SiteGrant } from "@kaiju/protocol";
import {
  siteMemoryAllows,
  siteRoleAllows,
  skillReviewAllows,
  type SiteRole,
} from "../authz/permissions.js";
import type { TtlCache } from "./cache.js";
import {
  EMPTY_TALLY,
  addTallies,
  settle,
  tally,
  type AttentionCategory,
  type AttentionQueue,
  type SiteAttentionKind,
  type Tally,
} from "./queues.js";
import { RESOURCE_TEMPLATE_WAITING } from "../connectors/resource-store.js";
import { readLatestHealth } from "../system-health/latest.js";
import { isCurrent, readTeamReconcile } from "./reconcile-state.js";

type SQL = ReturnType<typeof sql>;

/** What the queue checks read: the site role and grants. */
export interface SiteRoleWho {
  readonly siteRole: SiteRole;
  readonly grants: readonly SiteGrant[];
}

export interface SiteWho extends SiteRoleWho {
  readonly userId: string;
}

interface SiteCountContext {
  readonly db: KaijuDb;
  readonly now: Date;
  readonly userId: string;
}

export interface SiteQueueDef {
  readonly kind: SiteAttentionKind;
  readonly category: AttentionCategory;
  /** The same check the queue's own page makes. */
  readonly allows: (who: SiteRoleWho) => boolean;
  readonly href: string | null;
  readonly count: (ctx: SiteCountContext) => Promise<Tally>;
  /**
   * The count is the same for every caller, so it may come from the shared cache (review L3: the
   * site egress count visits every team).
   */
  readonly shared?: boolean;
}

const role = (p: Parameters<typeof siteRoleAllows>[1]) => (who: SiteRoleWho) =>
  siteRoleAllows(who.siteRole, p);

/**
 * True when the caller may approve a request they made themselves: no other active site admin
 * exists besides `subject` (the person the request is about, who may never approve it). The
 * same rule as `isSoleSiteAdmin` (D10), `mayApproveOwn` (D18), `mayApproveAlone` (portable
 * break-glass) and the Registry's single-admin exception (SK22). `subject` is a table-qualified
 * column (an unqualified `user_id` would bind to `site_roles`), or NULL.
 */
const approvesAlone = (me: string, subject: SQL) => sql`NOT EXISTS (
  SELECT 1 FROM site_roles r JOIN users u ON u.id = r.user_id
   WHERE u.deactivated_at IS NULL AND r.user_id <> ${me} AND r.user_id IS DISTINCT FROM ${subject})`;

/** Someone else's request, or the caller's own when they may approve it alone (two-person rule). */
const notOwnUnlessAlone = (me: string, requester: SQL, subject: SQL) =>
  sql`(${requester} IS DISTINCT FROM ${me} OR ${approvesAlone(me, subject)})`;

const NO_SUBJECT = sql`NULL::uuid`;

/**
 * The Site console's queues (KOBE-850). Each counts only what the caller can act on: never their
 * own two-person requests or submissions (unless they are the only admin, as the approve paths
 * allow), never a request about themselves, never one claimed by another reviewer (review M1).
 * Site tables are counted directly; team tables (site-scope egress requests) through
 * `scanTeams()`, one team at a time under RLS. Order is display order.
 */
export const SITE_QUEUES: readonly SiteQueueDef[] = [
  {
    kind: "registry_reviews",
    category: "approval",
    allows: (who) => skillReviewAllows(who, "queue.read"),
    href: "/admin/site/skill-review",
    // The Registry queue's default "open" filter: submitted, or in review unclaimed or by the
    // caller; never the caller's own submission (SK22, single-admin Site excepted).
    count: ({ db, userId }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(submitted_at) AS oldest FROM registry_versions
             WHERE (state = 'submitted'
                    OR (state = 'in_review' AND (claimed_by IS NULL OR claimed_by = ${userId})))
               AND ${notOwnUnlessAlone(userId, sql`registry_versions.submitted_by`, NO_SUBJECT)}`,
      ),
  },
  {
    kind: "skill_repo_approvals",
    category: "approval",
    allows: role("site.skills.catalog.manage"),
    href: "/admin/site/skill-repos",
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(e.updated_at) AS oldest
              FROM skill_repo_entries e JOIN skill_repos r ON r.id = e.repo_id
             WHERE r.kind = 'topic' AND r.enabled AND r.active_at IS NOT NULL
               AND e.state IN ('new', 'newer')`,
      ),
  },
  {
    kind: "site_memory_proposals",
    category: "approval",
    allows: (who) => siteMemoryAllows(who, "site.memory.site_proposals.decide"),
    href: "/admin/site/memory?tab=proposals",
    // Never one's own, never one the caller confirmed for their workspace (KOBE-666).
    count: ({ db, userId }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(coalesce(team_confirmed_at, created_at)) AS oldest
              FROM site_memory_proposals
             WHERE state = 'awaiting_site' AND team_confirmed_by IS NOT NULL
               AND expires_at > now()
               AND proposer_id <> ${userId} AND team_confirmed_by <> ${userId}`,
      ),
  },
  {
    kind: "egress_requests",
    category: "approval",
    allows: role("site.egress.manage"),
    href: "/admin/site/egress",
    shared: true,
    // Site-scope requests (outside the ceiling or internal, KOBE-602) live in each team's table.
    count: async ({ db }) =>
      addTallies(
        await scanTeams(
          db,
          "admin attention: site egress requests",
          VISIBLE_TEAM_STATES,
          (tx, team) =>
            tally(
              tx,
              sql`SELECT count(*)::int AS n, min(created_at) AS oldest FROM egress_requests
                 WHERE team_id = ${team.id} AND status = 'pending' AND scope = 'site'`,
            ),
        ),
      ),
  },
  {
    kind: "break_glass_requests",
    category: "approval",
    allows: role("site.break_glass.approve"),
    href: "/admin/site/break-glass",
    // Unlapsed; not about the caller; another admin's, or the caller's own if alone (D10).
    count: ({ db, userId }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(requested_at) AS oldest FROM break_glass_grants
             WHERE status = 'pending' AND request_expires_at > now()
               AND user_id IS DISTINCT FROM ${userId}
               AND ${notOwnUnlessAlone(userId, sql`break_glass_grants.admin_id`, NO_SUBJECT)}`,
      ),
  },
  {
    kind: "portable_break_glass_requests",
    category: "approval",
    allows: role("site.break_glass.approve"),
    href: "/admin/site/portable-break-glass",
    count: ({ db, userId }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(requested_at) AS oldest FROM site_break_glass_grants
             WHERE status = 'pending' AND request_expires_at > now()
               AND subject_user_id <> ${userId}
               AND ${notOwnUnlessAlone(
                 userId,
                 sql`site_break_glass_grants.admin_id`,
                 sql`site_break_glass_grants.subject_user_id`,
               )}`,
      ),
  },
  {
    kind: "legal_hold_requests",
    category: "approval",
    allows: role("site.legal_hold.manage"),
    href: "/admin/site/legal-hold",
    // Holds waiting for a second admin, and releases asked for but not yet approved (D18); a hold
    // is invisible to the person held.
    count: ({ db, userId }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(at) AS oldest FROM (
              SELECT CASE WHEN status = 'pending' THEN requested_at ELSE release_requested_at END AS at
                FROM legal_holds
               WHERE user_id IS DISTINCT FROM ${userId}
                 AND ((status = 'pending'
                       AND ${notOwnUnlessAlone(userId, sql`legal_holds.placed_by`, sql`legal_holds.user_id`)})
                   OR (status = 'active' AND release_requested_at IS NOT NULL
                       AND ${notOwnUnlessAlone(userId, sql`legal_holds.release_requested_by`, sql`legal_holds.user_id`)}))
              UNION ALL
              SELECT CASE WHEN status = 'pending' THEN requested_at ELSE release_requested_at END
                FROM site_legal_holds
               WHERE (status = 'pending'
                      AND ${notOwnUnlessAlone(userId, sql`site_legal_holds.placed_by`, NO_SUBJECT)})
                  OR (status = 'active' AND release_requested_at IS NOT NULL
                      AND ${notOwnUnlessAlone(userId, sql`site_legal_holds.release_requested_by`, NO_SUBJECT)})
            ) holds`,
      ),
  },
  {
    kind: "agent_roster_proposals",
    category: "approval",
    // Site roster decisions are the site admins' (agents-roster AR6).
    allows: role("site.gallery.manage"),
    href: "/agents?tab=site",
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(assigned_at) AS oldest FROM site_agent_roster
             WHERE state = 'proposed'`,
      ),
  },
  {
    kind: "connector_templates_drifted",
    category: "approval",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    // MCP Apps templates changed upstream: never rendered until a site admin approves (D27).
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(r.updated_at) AS oldest
              FROM connector_ui_resources r JOIN connectors c ON c.id = r.connector_id
             WHERE r.status = 'drifted' AND c.deleted_at IS NULL`,
      ),
  },
  {
    kind: "connector_skills_review",
    category: "approval",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    // New connector skills and changes of approved ones (KOBE-1018): never in the Catalog (a
    // change: the approved version keeps serving) until a Site admin approves them.
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(s.updated_at) AS oldest
              FROM connector_skills s JOIN connectors c ON c.id = s.connector_id
             WHERE c.deleted_at IS NULL
               AND (s.state = 'proposed' OR (s.state = 'drifted' AND s.proposed ? 'manifest_hash'))`,
      ),
  },
  {
    kind: "connector_prompts_review",
    category: "approval",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    // Connector prompts new or changed upstream (KOBE-988, KOBE-1026): offered nowhere until a
    // Site admin approves them in the connector's Review panel.
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(p.updated_at) AS oldest
              FROM connector_prompts p JOIN connectors c ON c.id = p.connector_id
             WHERE c.deleted_at IS NULL AND p.state IN ('proposed', 'drifted')`,
      ),
  },
  {
    kind: "connector_resource_templates_review",
    category: "approval",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    // Connector resource templates new or changed upstream (KOBE-1119, KOBE-1122): agents never
    // see them until a Site admin approves them in the connector's Review panel.
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(rt.updated_at) AS oldest
              FROM connector_resource_templates rt JOIN connectors c ON c.id = rt.connector_id
             WHERE c.deleted_at IS NULL AND ${RESOURCE_TEMPLATE_WAITING}`,
      ),
  },
  {
    kind: "connectors_failing",
    category: "attention",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    count: ({ db }) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(refreshed_at) AS oldest FROM connectors
             WHERE deleted_at IS NULL AND status = 'active' AND refresh_skipped IS NOT NULL`,
      ),
  },
  {
    kind: "budget_over_warning",
    category: "attention",
    allows: role("site.budgets.manage"),
    href: "/admin/site/usage",
    count: ({ db, now }) => {
      const starts = periodStarts(now);
      return tally(
        db,
        sql`SELECT count(DISTINCT (unit, period))::int AS n, min(created_at) AS oldest
              FROM budget_alerts
             WHERE scope = 'site'
               AND ((period = 'month' AND period_start = ${starts.month}::date)
                 OR (period = 'day' AND period_start = ${starts.day}::date))`,
      );
    },
  },
  {
    kind: "team_reconcile_failed",
    category: "attention",
    allows: role("site.teams.manage"),
    // No link: no page shows reconcile results (namespace names are in the server log; the card
    // says so). `oldestAt` is when the failures began; a stale record is ignored (review L2).
    href: null,
    count: async ({ db, now }) => {
      const last = await readTeamReconcile(db);
      if (last === null || last.failed === 0 || !isCurrent(last, now)) return EMPTY_TALLY;
      return { count: last.failed, oldestAt: last.firstFailedAt ?? last.at };
    },
  },
  {
    kind: "system_health_problems",
    category: "attention",
    allows: role("site.health.view"),
    href: "/admin/site/health",
    // KOBE-931 (system-health §7, D5: in-app only): the checks whose latest result is red, from
    // the runner's record (a stale result reads unknown, never red); the age is how long the
    // oldest has been red.
    count: async ({ db, now }) => {
      const red = (await readLatestHealth(db, now)).filter((r) => r.status === "red");
      return addTallies(red.map((r) => ({ count: 1, oldestAt: r.changedAt.toISOString() })));
    },
  },
  // No card for Workspace deletion requests (KOBE-1149, Chris at the final gate): Site admins
  // handle them in Teams (Show: Deletion requested or pending), told by email.
];

/** Whether any Site queue is the caller's to act on (else the endpoint is a 403). */
export function anySiteQueue(who: SiteRoleWho): boolean {
  return SITE_QUEUES.some((q) => q.allows(who));
}

export interface SiteAttentionOptions {
  readonly onError: (kind: SiteAttentionKind, err: unknown) => void;
  /** Counts that are the same for every caller (`shared` queues), keyed by kind. */
  readonly shared?: TtlCache<Tally>;
  readonly now?: Date;
  readonly queues?: readonly SiteQueueDef[];
}

/** Counts each permitted queue on its own: one failing queue never hides the others (review M2). */
export async function siteAttention(
  db: KaijuDb,
  who: SiteWho,
  options: SiteAttentionOptions,
): Promise<AttentionQueue<SiteAttentionKind>[]> {
  const ctx: SiteCountContext = { db, now: options.now ?? new Date(), userId: who.userId };
  const out: AttentionQueue<SiteAttentionKind>[] = [];
  for (const q of (options.queues ?? SITE_QUEUES).filter((d) => d.allows(who))) {
    const shared = q.shared === true ? options.shared : undefined;
    const count =
      shared === undefined ? () => q.count(ctx) : () => shared.get(q.kind, () => q.count(ctx));
    out.push(await settle(q, count, options.onError));
  }
  return out;
}
