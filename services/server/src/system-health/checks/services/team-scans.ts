import { scanTeams, sql, VISIBLE_TEAM_STATES, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { ProviderCallCounts } from "../../checks.js";
import { toDate } from "../shared.js";

/**
 * The SH-3 reads of team tables (KOBE-930): `scanTeams()` passes (one transaction visiting every
 * Workspace under RLS, the accepted exception of KOBE-697), each query on an index (EXPLAIN in
 * `sh3.db.test.ts`). Each returns Site totals only: never a Workspace's name or data.
 *
 * Team tables are behind RLS for the app role, so there is no Site-level query over them; the fast
 * checks (scheduler, embeddings, model providers) share one pass per runner pass instead, one
 * query per Workspace (`readTeamActivity`, KOBE-949).
 */

type Q = ReturnType<typeof sql>;

/** The oldest outstanding upload reservation of one Workspace's sync (primary key range). */
export const pendingSyncQuery = (team: string): Q => sql`
  SELECT min(pending_since) AS oldest FROM workspace_sync
   WHERE team_id = ${team}::uuid AND pending_since IS NOT NULL`;

/** Model calls per gateway provider since `since` (index `run_usage_team_at_idx`). */
export const providerCallsQuery = (team: string, since: string): Q => sql`
  SELECT split_part(model, '/', 1) AS provider, count(*)::int AS calls,
         count(*) FILTER (WHERE status >= 500 OR status = 429)::int AS errors
    FROM run_usage
   WHERE team_id = ${team}::uuid AND at >= ${since}::timestamptz
   GROUP BY 1`;

/**
 * The fast cycle's read of one Workspace (KOBE-949): its last hour's model calls (SH-1's provider
 * error share) and embedding calls and, for a working Workspace, its oldest due schedule, in one
 * statement (`schedules_due_idx`, `run_usage_team_at_idx`).
 */
export const teamActivityQuery = (team: string, since: string, working: boolean): Q => sql`
  SELECT ${
    working
      ? sql`(SELECT min(next_due_at) FROM schedules
               WHERE team_id = ${team}::uuid AND active AND next_due_at IS NOT NULL)`
      : sql`NULL::timestamptz`
  } AS oldest,
         count(*)::int AS calls,
         count(*) FILTER (WHERE status >= 500 OR status = 429)::int AS errors,
         count(*) FILTER (WHERE kind = 'memory_embed')::int AS embed_calls,
         count(*) FILTER (WHERE kind = 'memory_embed' AND (status >= 400 OR aborted))::int
           AS embed_failed
    FROM run_usage
   WHERE team_id = ${team}::uuid AND at >= ${since}::timestamptz`;

export interface TeamActivity {
  /** The oldest due, not yet started schedule over every working Workspace. */
  readonly oldestDueSchedule: Date | null;
  /** The last hour's embedding calls and failures over every visible Workspace. */
  readonly embedCalls: { readonly calls: number; readonly failed: number };
  /** The last hour's model calls and provider errors (5xx, 429) over every visible Workspace. */
  readonly providerCalls: ProviderCallCounts;
}

type ActivityRow = {
  oldest: Date | string | null;
  calls: number;
  errors: number;
  embed_calls: number;
  embed_failed: number;
};

/** One `scanTeams()` pass for the fast checks' team-table facts (KOBE-949). */
export async function readTeamActivity(db: KaijuDb, now: Date): Promise<TeamActivity> {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const rows = await scanTeams(
    db,
    "system health: activity",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const working = WORKING_TEAM_STATES.includes(team.state);
      const res = await tx.execute<ActivityRow>(teamActivityQuery(team.id, since, working));
      const r = res.rows[0];
      return {
        oldest: toDate(r?.oldest),
        calls: Number(r?.calls ?? 0),
        errors: Number(r?.errors ?? 0),
        embedCalls: Number(r?.embed_calls ?? 0),
        embedFailed: Number(r?.embed_failed ?? 0),
      };
    },
  );
  const due = rows.flatMap((r) => (r.oldest === null ? [] : [r.oldest.getTime()]));
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + pick(r), 0);
  return {
    oldestDueSchedule: due.length === 0 ? null : new Date(Math.min(...due)),
    embedCalls: { calls: sum((r) => r.embedCalls), failed: sum((r) => r.embedFailed) },
    providerCalls: { calls: sum((r) => r.calls), errors: sum((r) => r.errors) },
  };
}

const passActivity = new WeakMap<object, Promise<TeamActivity>>();

/**
 * The pass's shared `readTeamActivity` (KOBE-949): checks run by one `runSystemChecks()` call get
 * the same context object, so the scheduler, embeddings and model providers checks (the runner's
 * `providerCalls`) read once per pass between them.
 */
export function teamActivityOf(ctx: { readonly db: KaijuDb; readonly now: Date }) {
  let p = passActivity.get(ctx);
  if (p === undefined) {
    p = readTeamActivity(ctx.db, ctx.now);
    passActivity.set(ctx, p);
  }
  return p;
}

async function oldestOver(db: KaijuDb, caller: string, query: (team: string) => Q) {
  const rows = await scanTeams(db, caller, WORKING_TEAM_STATES, async (tx, team) => {
    const res = await tx.execute<{ oldest: Date | string | null }>(query(team.id));
    return toDate(res.rows[0]?.oldest);
  });
  const dates = rows.filter((d): d is Date => d !== null);
  return dates.length === 0 ? null : new Date(Math.min(...dates.map((d) => d.getTime())));
}

/** The oldest pending workspace upload over every working Workspace. */
export const oldestPendingSync = (db: KaijuDb): Promise<Date | null> =>
  oldestOver(db, "system health: workspace sync", pendingSyncQuery);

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
