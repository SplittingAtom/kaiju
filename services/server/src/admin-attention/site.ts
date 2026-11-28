import { periodStarts, scanTeams, sql, type KaijuDb } from "@kaiju/db";
import type { SiteGrant } from "@kaiju/protocol";
import {
  siteMemoryAllows,
  siteRoleAllows,
  skillReviewAllows,
  type SiteRole,
} from "../authz/permissions.js";
import {
  EMPTY_TALLY,
  addTallies,
  tally,
  type AttentionCategory,
  type AttentionQueue,
  type SiteAttentionKind,
  type Tally,
} from "./queues.js";
import { readTeamReconcile } from "./reconcile-state.js";

export interface SiteWho {
  readonly siteRole: SiteRole;
  readonly grants: readonly SiteGrant[];
}

interface SiteQueueDef {
  readonly kind: SiteAttentionKind;
  readonly category: AttentionCategory;
  /** The same check the queue's own page makes. */
  readonly allows: (who: SiteWho) => boolean;
  readonly href: string;
  readonly count: (db: KaijuDb, now: Date) => Promise<Tally>;
}

const role = (p: Parameters<typeof siteRoleAllows>[1]) => (who: SiteWho) =>
  siteRoleAllows(who.siteRole, p);

/**
 * The Site console's queues (KOBE-850). Site tables are counted directly; team tables (site-scope
 * egress requests) through `scanTeams()`, one team at a time under RLS. Order is display order.
 */
export const SITE_QUEUES: readonly SiteQueueDef[] = [
  {
    kind: "registry_reviews",
    category: "approval",
    allows: (who) => skillReviewAllows(who, "queue.read"),
    href: "/admin/site/skill-review",
    // The Registry queue's default "open" filter: submitted and in review.
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(submitted_at) AS oldest FROM registry_versions
             WHERE state IN ('submitted', 'in_review')`,
      ),
  },
  {
    kind: "site_memory_proposals",
    category: "approval",
    allows: (who) => siteMemoryAllows(who, "site.memory.site_proposals.decide"),
    href: "/admin/site/memory?tab=proposals",
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(coalesce(team_confirmed_at, created_at)) AS oldest
              FROM site_memory_proposals
             WHERE state = 'awaiting_site' AND team_confirmed_by IS NOT NULL
               AND expires_at > now()`,
      ),
  },
  {
    kind: "egress_requests",
    category: "approval",
    allows: role("site.egress.manage"),
    href: "/admin/site/egress",
    // Site-scope requests (outside the ceiling or internal, KOBE-602) live in each team's table.
    count: async (db) =>
      addTallies(
        await scanTeams(db, "admin attention: site egress requests", (tx, team) =>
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
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(requested_at) AS oldest FROM break_glass_grants
             WHERE status = 'pending'`,
      ),
  },
  {
    kind: "portable_break_glass_requests",
    category: "approval",
    allows: role("site.break_glass.approve"),
    href: "/admin/site/portable-break-glass",
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(requested_at) AS oldest FROM site_break_glass_grants
             WHERE status = 'pending'`,
      ),
  },
  {
    kind: "legal_hold_requests",
    category: "approval",
    allows: role("site.legal_hold.manage"),
    href: "/admin/site/legal-hold",
    // Holds waiting for a second admin, and releases asked for but not yet approved (D18).
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(at) AS oldest FROM (
              SELECT CASE WHEN status = 'pending' THEN requested_at ELSE release_requested_at END AS at
                FROM legal_holds
               WHERE status = 'pending' OR (status = 'active' AND release_requested_at IS NOT NULL)
              UNION ALL
              SELECT CASE WHEN status = 'pending' THEN requested_at ELSE release_requested_at END
                FROM site_legal_holds
               WHERE status = 'pending' OR (status = 'active' AND release_requested_at IS NOT NULL)
            ) holds`,
      ),
  },
  {
    kind: "agent_roster_proposals",
    category: "approval",
    // Site roster decisions are the site admins' (agents-roster AR6).
    allows: role("site.gallery.manage"),
    href: "/agents?tab=site",
    count: (db) =>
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
    count: (db) =>
      tally(
        db,
        sql`SELECT count(*)::int AS n, min(r.updated_at) AS oldest
              FROM connector_ui_resources r JOIN connectors c ON c.id = r.connector_id
             WHERE r.status = 'drifted' AND c.deleted_at IS NULL`,
      ),
  },
  {
    kind: "connectors_failing",
    category: "attention",
    allows: role("site.connectors.manage"),
    href: "/admin/site/connectors",
    count: (db) =>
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
    count: (db, now) => {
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
    href: "/admin/site/teams",
    // The last reconcile's failed namespaces (count only), as of when it ran.
    count: async (db) => {
      const last = await readTeamReconcile(db);
      return last === null || last.failed === 0
        ? EMPTY_TALLY
        : { count: last.failed, oldestAt: last.at };
    },
  },
  // KOBE-788..799: Workspace deletion requests go here once they exist (kind
  // "workspace_deletion_requests", href "/admin/site/teams"; who may decide is a Site setting).
];

/** Whether any Site queue is the caller's to act on (else the endpoint is a 403). */
export function anySiteQueue(who: SiteWho): boolean {
  return SITE_QUEUES.some((q) => q.allows(who));
}

export async function siteAttention(
  db: KaijuDb,
  who: SiteWho,
  now: Date = new Date(),
): Promise<AttentionQueue<SiteAttentionKind>[]> {
  const out: AttentionQueue<SiteAttentionKind>[] = [];
  for (const q of SITE_QUEUES.filter((d) => d.allows(who))) {
    const t = await q.count(db, now);
    out.push({ kind: q.kind, category: q.category, href: q.href, ...t });
  }
  return out;
}
