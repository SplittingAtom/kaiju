import { scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { kaijuMetrics } from "@kaiju/telemetry";

/** How often the scheduler refreshes the site-wide gauges (one query per team each time). */
export const SITE_GAUGES_MS = 60_000;

export interface SiteCounts {
  readonly awakeSandboxes: number;
  readonly waitingApprovals: number;
}

/** Awake sandboxes and waiting approvals over every team (RLS kept: `scanTeams`). */
export async function readSiteCounts(db: KaijuDb): Promise<SiteCounts> {
  const perTeam = await scanTeams(
    db,
    "site metrics gauges",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const res = await tx.execute<{ awake: string; waiting: string }>(sql`
      SELECT
        (SELECT count(*) FROM sandboxes WHERE team_id = ${team.id} AND state = 'running') AS awake,
        (SELECT count(*) FROM approvals WHERE team_id = ${team.id} AND status = 'pending')
          AS waiting`);
      return {
        awakeSandboxes: Number(res.rows[0]?.awake ?? 0),
        waitingApprovals: Number(res.rows[0]?.waiting ?? 0),
      };
    },
  );
  return perTeam.reduce(
    (a, t) => ({
      awakeSandboxes: a.awakeSandboxes + t.awakeSandboxes,
      waitingApprovals: a.waitingApprovals + t.waitingApprovals,
    }),
    { awakeSandboxes: 0, waitingApprovals: 0 },
  );
}

/**
 * Sets `kaiju_sandboxes_awake` and `kaiju_approvals_waiting` (KOBE-854). Run by the scheduler
 * only, so the site-wide value is published once, not once per server replica.
 */
export async function refreshSiteGauges(read: () => Promise<SiteCounts>): Promise<SiteCounts> {
  const counts = await read();
  kaijuMetrics.sandboxesAwake.set({}, counts.awakeSandboxes);
  kaijuMetrics.approvalsWaiting.set({}, counts.waitingApprovals);
  return counts;
}
