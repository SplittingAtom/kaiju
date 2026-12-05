import {
  GALLERY_METRICS_WINDOW_DAYS,
  type GalleryAgentMetrics,
  type GalleryMetricsResponse,
} from "@kaiju/protocol";
import { scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb, type KaijuTx } from "@kaiju/db";

/**
 * Site-wide usage of gallery agents (KOBE-891) for the Agents page's Site tab: per gallery agent,
 * totals over every Workspace for the last {@link GALLERY_METRICS_WINDOW_DAYS} days. One
 * `scanTeams()` pass (the accepted way to visit every team under RLS) with one indexed query per
 * Workspace; the per-Workspace rows are summed here and never leave this module, so the answer
 * carries counts and timestamps only: no Workspace names or ids, no thread or message content.
 */

const DAY_MS = 86_400_000;
/** How long a computed answer is served before the next scan. */
export const GALLERY_METRICS_TTL_MS = 60_000;

type TeamRow = {
  agent_id: string;
  runs: string;
  last_run_at: Date | string | null;
  tokens: string;
  active: string;
  paused: string;
};

/**
 * One Workspace's usage of the given gallery agents, inside the scan's transaction (the team is
 * set; every query also states `team_id`). Only agents with any usage come back.
 */
async function teamUsage(
  tx: KaijuTx,
  teamId: string,
  agentIds: readonly string[],
  since: Date,
): Promise<TeamRow[]> {
  const ids = sql.join(
    agentIds.map((id) => sql`(${id}::uuid)`),
    sql`, `,
  );
  const result = await tx.execute<TeamRow>(sql`
    WITH g(id) AS (VALUES ${ids}),
    r AS (
      SELECT t.site_agent_id AS agent_id, count(r.id) AS runs, max(r.created_at) AS last_run_at
        FROM threads t
        JOIN runs r ON r.team_id = ${teamId} AND r.thread_id = t.id
       WHERE t.team_id = ${teamId} AND t.site_agent_id IN (SELECT id FROM g)
         AND NOT t.is_test AND NOT t.skill_eval AND r.created_at >= ${since.toISOString()}
       GROUP BY t.site_agent_id),
    u AS (
      SELECT ru.agent_id, sum(ru.input_tokens + ru.output_tokens) AS tokens
        FROM run_usage ru
       WHERE ru.team_id = ${teamId} AND ru.agent_id IN (SELECT id FROM g)
         AND ru.at >= ${since.toISOString()}
         -- As the run count: a builder test pane's or skill eval's tokens are not usage.
         AND NOT EXISTS (SELECT 1 FROM threads t
                          WHERE t.team_id = ${teamId} AND t.id = ru.thread_id
                            AND (t.is_test OR t.skill_eval))
       GROUP BY ru.agent_id),
    s AS (
      SELECT s.agent_id, count(*) FILTER (WHERE s.active) AS active,
             count(*) FILTER (WHERE NOT s.active) AS paused
        FROM schedules s
       WHERE s.team_id = ${teamId} AND s.agent_id IN (SELECT id FROM g)
       GROUP BY s.agent_id)
    SELECT g.id AS agent_id, coalesce(r.runs, 0) AS runs, r.last_run_at,
           coalesce(u.tokens, 0) AS tokens, coalesce(s.active, 0) AS active,
           coalesce(s.paused, 0) AS paused
      FROM g
      LEFT JOIN r ON r.agent_id = g.id
      LEFT JOIN u ON u.agent_id = g.id
      LEFT JOIN s ON s.agent_id = g.id
     WHERE r.agent_id IS NOT NULL OR u.agent_id IS NOT NULL OR s.agent_id IS NOT NULL`);
  return result.rows;
}

const idleMetrics = (agentId: string): GalleryAgentMetrics => ({
  agentId,
  runs: 0,
  lastRunAt: null,
  tokens: 0,
  workspaces: 0,
  schedules: { active: 0, paused: 0 },
});

const later = (a: string | null, b: string | null): string | null =>
  a === null ? b : b === null ? a : a > b ? a : b;

/** Adds one Workspace's row to an agent's totals (returns a new object). */
export function addTeamRow(total: GalleryAgentMetrics, row: TeamRow): GalleryAgentMetrics {
  const runs = Number(row.runs);
  const tokens = Number(row.tokens);
  const active = Number(row.active);
  const paused = Number(row.paused);
  const lastRunAt = row.last_run_at === null ? null : new Date(row.last_run_at).toISOString();
  const using = runs > 0 || tokens > 0 || active > 0;
  return {
    agentId: total.agentId,
    runs: total.runs + runs,
    lastRunAt: later(total.lastRunAt, lastRunAt),
    tokens: total.tokens + tokens,
    workspaces: total.workspaces + (using ? 1 : 0),
    schedules: {
      active: total.schedules.active + active,
      paused: total.schedules.paused + paused,
    },
  };
}

export interface GalleryMetricsOptions {
  readonly now?: () => Date;
}

/** Computes the totals now (no cache): one scan of the visible Workspaces. */
export async function galleryMetrics(
  db: KaijuDb,
  options: GalleryMetricsOptions = {},
): Promise<GalleryMetricsResponse> {
  const now = (options.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - GALLERY_METRICS_WINDOW_DAYS * DAY_MS);
  const gallery = await db.execute<{ id: string }>(
    sql`SELECT id FROM site_agents WHERE scope = 'gallery' ORDER BY slug, id`,
  );
  const agentIds = gallery.rows.map((r) => r.id);
  const perTeam =
    agentIds.length === 0
      ? []
      : await scanTeams(db, "galleryMetrics", VISIBLE_TEAM_STATES, (tx, team) =>
          teamUsage(tx, team.id, agentIds, since),
        );
  const totals = new Map(agentIds.map((id) => [id, idleMetrics(id)] as const));
  for (const rows of perTeam) {
    for (const row of rows) {
      const total = totals.get(row.agent_id);
      if (total) totals.set(row.agent_id, addTeamRow(total, row));
    }
  }
  return {
    windowDays: GALLERY_METRICS_WINDOW_DAYS,
    since: since.toISOString(),
    generatedAt: now.toISOString(),
    agents: [...totals.values()],
  };
}

/**
 * Serves one answer for `ttlMs` and shares an in-flight computation between callers, so the scan
 * runs at most once a minute however often site admins load the tab. A failed load is not kept.
 */
export function briefCache<T>(
  load: () => Promise<T>,
  options: { readonly ttlMs?: number; readonly now?: () => number } = {},
): () => Promise<T> {
  const ttlMs = options.ttlMs ?? GALLERY_METRICS_TTL_MS;
  const clock = options.now ?? Date.now;
  let entry: { readonly at: number; readonly value: Promise<T> } | null = null;
  return () => {
    const at = clock();
    if (entry !== null && at - entry.at < ttlMs) return entry.value;
    const value = load();
    const mine = { at, value };
    entry = mine;
    value.catch(() => {
      if (entry === mine) entry = null;
    });
    return value;
  };
}
