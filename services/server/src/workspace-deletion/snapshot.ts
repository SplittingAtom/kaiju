import { sql, type KaijuTx } from "@kaiju/db";
import { storageUsed } from "../uploads/quota.js";
import type { DeletionSnapshot } from "./progress.js";

const iso = (v: Date | string | null): string | null =>
  v === null ? null : new Date(v).toISOString();

/**
 * What the Workspace holds as its deletion begins (KOBE-796, spec delete-workspace §5.14, Q7), read
 * in the freeze check's team transaction before any row goes: counts per area, bytes in storage
 * (as the storage quota counts them), spend and tokens by month (`model_spend_daily`, which keeps
 * every day, unlike `run_usage`), and the first and last activity (threads, projects, spend days).
 * Numbers and dates only. RLS confines every read to the team; `team_id` is bound anyway.
 */
export async function takeSnapshot(
  tx: KaijuTx,
  teamId: string,
  now: Date,
): Promise<DeletionSnapshot> {
  const counts = await tx.execute<Record<keyof DeletionSnapshot["counts"], number>>(sql`
    SELECT (SELECT count(*) FROM team_members WHERE team_id = ${teamId})::int AS members,
           (SELECT count(*) FROM threads WHERE team_id = ${teamId})::int AS threads,
           (SELECT count(*) FROM projects WHERE team_id = ${teamId})::int AS projects,
           (SELECT count(*) FROM files WHERE team_id = ${teamId})::int AS files,
           (SELECT count(*) FROM team_agents WHERE team_id = ${teamId})::int AS agents,
           (SELECT count(*) FROM team_skills WHERE team_id = ${teamId})::int AS skills,
           (SELECT count(*) FROM schedules WHERE team_id = ${teamId})::int AS schedules,
           (SELECT count(*) FROM team_connectors WHERE team_id = ${teamId})::int AS connectors`);
  const spend = await tx.execute<{ month: string; cost_usd: string; tokens: string }>(sql`
    SELECT to_char(day::date, 'YYYY-MM') AS month, sum(cost_usd)::text AS cost_usd,
           sum(tokens)::text AS tokens
      FROM model_spend_daily WHERE team_id = ${teamId}
     GROUP BY 1 ORDER BY 1`);
  const activity = await tx.execute<{ first: Date | string | null; last: Date | string | null }>(
    sql`
    SELECT least((SELECT min(created_at) FROM threads WHERE team_id = ${teamId}),
                 (SELECT min(created_at) FROM projects WHERE team_id = ${teamId}),
                 (SELECT min(day)::timestamptz FROM model_spend_daily WHERE team_id = ${teamId}))
             AS first,
           greatest((SELECT max(last_activity_at) FROM threads WHERE team_id = ${teamId}),
                    (SELECT max(created_at) FROM projects WHERE team_id = ${teamId}),
                    (SELECT max(day)::timestamptz FROM model_spend_daily WHERE team_id = ${teamId}))
             AS last`,
  );
  const c = counts.rows[0];
  if (!c) throw new Error("snapshot: the counts query returned no row");
  return {
    takenAt: now.toISOString(),
    counts: {
      members: c.members,
      threads: c.threads,
      projects: c.projects,
      files: c.files,
      agents: c.agents,
      skills: c.skills,
      schedules: c.schedules,
      connectors: c.connectors,
    },
    bytes: await storageUsed(tx, teamId),
    spendByMonth: spend.rows.map((r) => ({
      month: r.month,
      costUsd: Number(r.cost_usd),
      tokens: Number(r.tokens),
    })),
    firstActivityAt: iso(activity.rows[0]?.first ?? null),
    lastActivityAt: iso(activity.rows[0]?.last ?? null),
  };
}
