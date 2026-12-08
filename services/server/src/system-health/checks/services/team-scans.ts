import { scanTeams, sql, VISIBLE_TEAM_STATES, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { toDate } from "../shared.js";

/**
 * The SH-3 reads of team tables (KOBE-930): one `scanTeams()` pass each (every Workspace in its
 * own transaction under RLS, the accepted exception of KOBE-697), each query on an index (EXPLAIN
 * in `services.db.test.ts`). Each returns Site totals only: never a Workspace's name or data.
 */

type Q = ReturnType<typeof sql>;

/** Due schedules of one Workspace: the oldest `next_due_at` (index `schedules_due_idx`). */
export const overdueScheduleQuery = (team: string): Q => sql`
  SELECT min(next_due_at) AS oldest FROM schedules
   WHERE team_id = ${team}::uuid AND active AND next_due_at IS NOT NULL`;

/** The oldest outstanding upload reservation of one Workspace's sync (primary key range). */
export const pendingSyncQuery = (team: string): Q => sql`
  SELECT min(pending_since) AS oldest FROM workspace_sync
   WHERE team_id = ${team}::uuid AND pending_since IS NOT NULL`;

/** Embedding calls and their failures since `since` (index `run_usage_team_at_idx`). */
export const embedCallsQuery = (team: string, since: string): Q => sql`
  SELECT count(*)::int AS calls, count(*) FILTER (WHERE status >= 400 OR aborted)::int AS failed
    FROM run_usage
   WHERE team_id = ${team}::uuid AND at >= ${since}::timestamptz AND kind = 'memory_embed'`;

/** Model calls per gateway provider since `since` (index `run_usage_team_at_idx`). */
export const providerCallsQuery = (team: string, since: string): Q => sql`
  SELECT split_part(model, '/', 1) AS provider, count(*)::int AS calls,
         count(*) FILTER (WHERE status >= 500 OR status = 429)::int AS errors
    FROM run_usage
   WHERE team_id = ${team}::uuid AND at >= ${since}::timestamptz
   GROUP BY 1`;

async function oldestOver(db: KaijuDb, caller: string, query: (team: string) => Q) {
  const rows = await scanTeams(db, caller, WORKING_TEAM_STATES, async (tx, team) => {
    const res = await tx.execute<{ oldest: Date | string | null }>(query(team.id));
    return toDate(res.rows[0]?.oldest);
  });
  const dates = rows.filter((d): d is Date => d !== null);
  return dates.length === 0 ? null : new Date(Math.min(...dates.map((d) => d.getTime())));
}

/** The oldest due, not yet started schedule over every working Workspace. */
export const oldestDueSchedule = (db: KaijuDb): Promise<Date | null> =>
  oldestOver(db, "system health: scheduler", overdueScheduleQuery);

/** The oldest pending workspace upload over every working Workspace. */
export const oldestPendingSync = (db: KaijuDb): Promise<Date | null> =>
  oldestOver(db, "system health: workspace sync", pendingSyncQuery);

export async function embedCalls(
  db: KaijuDb,
  since: Date,
): Promise<{ calls: number; failed: number }> {
  const rows = await scanTeams(
    db,
    "system health: embeddings",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const res = await tx.execute<{ calls: number; failed: number }>(
        embedCallsQuery(team.id, since.toISOString()),
      );
      return { calls: Number(res.rows[0]?.calls ?? 0), failed: Number(res.rows[0]?.failed ?? 0) };
    },
  );
  return rows.reduce((a, r) => ({ calls: a.calls + r.calls, failed: a.failed + r.failed }), {
    calls: 0,
    failed: 0,
  });
}

export interface ProviderCalls {
  /** The gateway provider id (`<provider>/<model>`'s first part), as the Models page names it. */
  readonly provider: string;
  readonly calls: number;
  readonly errors: number;
}

/**
 * The `model_providers` Details table (spec §4.4): the last hour's calls and provider errors per
 * gateway provider, over every Workspace, most errors first. Read on request by the page's API
 * (SH-4), not stored by the runner.
 */
export async function providerDetails(db: KaijuDb, now: Date): Promise<ProviderCalls[]> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const perTeam = await scanTeams(
    db,
    "system health: providers",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const res = await tx.execute<{ provider: string; calls: number; errors: number }>(
        providerCallsQuery(team.id, since),
      );
      return res.rows;
    },
  );
  const total = new Map<string, { calls: number; errors: number }>();
  for (const r of perTeam.flat()) {
    const t = total.get(r.provider) ?? { calls: 0, errors: 0 };
    total.set(r.provider, {
      calls: t.calls + Number(r.calls),
      errors: t.errors + Number(r.errors),
    });
  }
  return [...total.entries()]
    .map(([provider, t]) => ({ provider, ...t }))
    .sort(
      (a, b) => b.errors - a.errors || b.calls - a.calls || a.provider.localeCompare(b.provider),
    );
}
