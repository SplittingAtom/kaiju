import { periodStarts, sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { reviewOfLiveSkill } from "../skills/deleted.js";
import type { TeamPermission } from "../authz/permissions.js";
import {
  settle,
  tally,
  type AttentionCategory,
  type AttentionQueue,
  type Tally,
  type TeamAttentionKind,
} from "./queues.js";

export interface TeamQueueDef {
  readonly kind: TeamAttentionKind;
  readonly category: AttentionCategory;
  /** The permission the queue's own page checks before a caller may act on it. */
  readonly permission: TeamPermission;
  readonly href: string | null;
  readonly count: (tx: KaijuTx, teamId: string, now: Date) => Promise<Tally>;
}

/**
 * The Workspace console's queues (KOBE-850). Every count runs inside `withTeam()` (RLS) and still
 * names `team_id`, so a Team admin only ever counts their own team's rows. Order is display order.
 */
export const TEAM_QUEUES: readonly TeamQueueDef[] = [
  {
    kind: "skill_reviews",
    category: "approval",
    permission: "team.skills.review",
    href: "/admin/team/skill-review",
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(scanned_at) AS oldest FROM team_skill_reviews
             WHERE team_id = ${teamId} AND status = 'pending' AND ${reviewOfLiveSkill}`,
      ),
  },
  {
    kind: "skill_promotions",
    category: "approval",
    permission: "team.skills.review",
    href: "/admin/team/skills",
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(created_at) AS oldest FROM skill_promotion_requests
             WHERE team_id = ${teamId} AND state = 'pending'`,
      ),
  },
  {
    kind: "memory_proposals",
    category: "approval",
    permission: "team.memory.curate",
    href: "/admin/team/memory?tab=proposals",
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(created_at) AS oldest FROM memory_proposals
             WHERE team_id = ${teamId} AND state = 'pending' AND expires_at > now()`,
      ),
  },
  {
    kind: "site_memory_confirmations",
    category: "approval",
    permission: "team.memory.site_proposals.confirm",
    href: "/admin/team/memory?tab=site",
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(created_at) AS oldest FROM site_memory_proposals
             WHERE from_team_id = ${teamId} AND state = 'awaiting_team' AND expires_at > now()`,
      ),
  },
  {
    kind: "egress_requests",
    category: "approval",
    permission: "team.egress.manage",
    href: "/admin/team/egress",
    // Site-scope requests are the site admins' to decide (KOBE-602), so not counted here.
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(created_at) AS oldest FROM egress_requests
             WHERE team_id = ${teamId} AND status = 'pending' AND scope = 'team'`,
      ),
  },
  {
    kind: "agent_roster_proposals",
    category: "approval",
    permission: "team.agents.manage",
    href: "/agents?tab=team",
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(assigned_at) AS oldest FROM team_agent_roster
             WHERE team_id = ${teamId} AND state = 'proposed'`,
      ),
  },
  {
    kind: "connectors_failing",
    category: "attention",
    permission: "team.connectors.manage",
    // No link: the team's connectors page doesn't show probe failures, and only site admins can
    // fix a connector (the card says so). Connectors this team enabled whose last periodic probe
    // failed (`refresh_skipped`).
    href: null,
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(c.refreshed_at) AS oldest
              FROM team_connectors tc JOIN connectors c ON c.id = tc.connector_id
             WHERE tc.team_id = ${teamId} AND c.deleted_at IS NULL AND c.status = 'active'
               AND c.refresh_skipped IS NOT NULL`,
      ),
  },
  {
    kind: "budgets_over_warning",
    category: "attention",
    permission: "team.budgets.manage",
    href: "/admin/team/budgets",
    // Team and member budgets past the 80 % warning in their current period (D30).
    count: (tx, teamId, now) => {
      const starts = periodStarts(now);
      return tally(
        tx,
        sql`SELECT count(DISTINCT (scope, user_id, unit, period))::int AS n,
                   min(created_at) AS oldest
              FROM budget_alerts
             WHERE team_id = ${teamId} AND scope IN ('team', 'user')
               AND ((period = 'month' AND period_start = ${starts.month}::date)
                 OR (period = 'day' AND period_start = ${starts.day}::date))`,
      );
    },
  },
  {
    kind: "schedules_paused",
    category: "attention",
    permission: "team.schedules.pause",
    href: "/admin/team/schedules",
    // Paused by the system (owner deactivated, agent gone), not by a person.
    count: (tx, teamId) =>
      tally(
        tx,
        sql`SELECT count(*)::int AS n, min(updated_at) AS oldest FROM schedules
             WHERE team_id = ${teamId} AND NOT active
               AND paused_by IN ('deactivation', 'agent_unavailable')`,
      ),
  },
];

/** Whether any Workspace queue is the caller's to act on (else the endpoint is a 403). */
export function anyTeamQueue(permissions: ReadonlySet<TeamPermission>): boolean {
  return TEAM_QUEUES.some((q) => permissions.has(q.permission));
}

/**
 * Counts the queues `permissions` allow, in one team transaction with a savepoint per queue: a
 * queue whose count fails comes back as an error and the others still count (review M2).
 */
export async function teamAttention(
  db: KaijuDb,
  teamId: string,
  permissions: ReadonlySet<TeamPermission>,
  onError: (kind: TeamAttentionKind, err: unknown) => void,
  now: Date = new Date(),
  queues: readonly TeamQueueDef[] = TEAM_QUEUES,
): Promise<AttentionQueue<TeamAttentionKind>[]> {
  const allowed = queues.filter((q) => permissions.has(q.permission));
  return withTeam(db, teamId, async (tx) => {
    const out: AttentionQueue<TeamAttentionKind>[] = [];
    for (const q of allowed) {
      out.push(await settle(q, () => tx.transaction((sp) => q.count(sp, teamId, now)), onError));
    }
    return out;
  });
}
