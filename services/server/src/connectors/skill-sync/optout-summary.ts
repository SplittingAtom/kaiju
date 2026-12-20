import { sql, WORKING_TEAM_STATES, type KaijuDb, type KaijuTx } from "@kaiju/db";

/**
 * The connector skill opt-out summary (KOBE-1027; CLAUDE.md tenancy exception KOBE-1020/1027,
 * user-approved 2026-12-20; spec mcp-skills §9): which Workspaces turned off each connector
 * Catalog skill, as team id and Workspace name only, in the site-wide table
 * `connector_skill_optout_summary`. This module is the only code that names the table
 * (`packages/db/src/connector-skill-optout-summary.test.ts` fails on any other):
 *
 * - {@link refreshOptoutSummary} copies one Workspace's opt-outs of one connector's skills from
 *   `team_skill_optouts`, called inside that Workspace's own `withTeam()` transaction by the
 *   connector sync (`run.ts`, every Workspace it visits) and by Turn off / Turn on again
 *   (`workspace.ts`, in the opt-out's transaction). Team ids come only from `teams`; RLS lets it
 *   see only the Workspace in force. Idempotent: the Workspace's rows for the connector are
 *   replaced by what it finds.
 * - {@link dropOptoutSummaryOf} removes a Workspace's rows in its deletion's settlement.
 * - {@link optoutSummaryFor} is the Site admin read for the skill's Catalog page.
 */

/** One Workspace's opt-outs of `connectorId`'s skills, copied in its `withTeam()` transaction. */
export async function refreshOptoutSummary(
  tx: KaijuTx,
  teamId: string,
  connectorId: string,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM connector_skill_optout_summary
     WHERE team_id = ${teamId} AND connector_id = ${connectorId}`);
  await tx.execute(sql`
    INSERT INTO connector_skill_optout_summary (skill_id, team_id, connector_id, workspace_name)
    SELECT o.skill_id, t.id, s.connector_id, t.name
      FROM teams t
      JOIN team_skill_optouts o ON o.team_id = t.id
      JOIN registry_skills s ON s.id = o.skill_id
     WHERE t.id = ${teamId} AND s.publisher::text = 'connector' AND s.connector_id = ${connectorId}
    ON CONFLICT (skill_id, team_id) DO UPDATE
       SET workspace_name = EXCLUDED.workspace_name, connector_id = EXCLUDED.connector_id,
           updated_at = now()`);
}

/** A Workspace's rows, dropped by its deletion's settlement (team id from `teams` only). */
export async function dropOptoutSummaryOf(tx: KaijuTx, teamId: string): Promise<number> {
  const res = await tx.execute(sql`
    DELETE FROM connector_skill_optout_summary s USING teams t
     WHERE t.id = ${teamId} AND s.team_id = t.id`);
  return res.rowCount ?? 0;
}

export interface OptoutSummary {
  /** How many working Workspaces turned the skill off. */
  readonly count: number;
  /** Those Workspaces, by name. */
  readonly workspaces: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The Site admin's "Turned off in N Workspaces" for one connector Catalog skill; undefined when
 * `skillId` is not a skill of that connector. Workspaces being deleted are left out.
 */
export async function optoutSummaryFor(
  db: KaijuDb,
  connectorId: string,
  skillId: string,
): Promise<OptoutSummary | undefined> {
  const skill = await db.execute(sql`
    SELECT 1 FROM registry_skills
     WHERE id = ${skillId} AND connector_id = ${connectorId} AND publisher::text = 'connector'`);
  if (skill.rows.length === 0) return undefined;
  const { rows } = await db.execute<{ team_id: string; workspace_name: string }>(sql`
    SELECT s.team_id, s.workspace_name
      FROM connector_skill_optout_summary s
      JOIN teams ON teams.id = s.team_id
     WHERE s.connector_id = ${connectorId} AND s.skill_id = ${skillId}
       AND teams.state::text IN (${sql.join(
         WORKING_TEAM_STATES.map((st) => sql`${st}`),
         sql`, `,
       )})
     ORDER BY lower(s.workspace_name), s.team_id`);
  return {
    count: rows.length,
    workspaces: rows.map((r) => ({ id: r.team_id, name: r.workspace_name })),
  };
}
