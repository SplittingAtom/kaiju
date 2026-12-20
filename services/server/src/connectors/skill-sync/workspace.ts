import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { lockSkillInstall } from "../../skills/default-target.js";
import { refreshOptoutSummary } from "./optout-summary.js";
import { syncConnectorSkillsInTeam } from "./team.js";

/**
 * A Workspace admin's view of its connector skills, and the only two things they may do with one
 * (KOBE-1019, MS-2; spec mcp-skills §5.2 point 3, §9): **Turn off in this Workspace** (the
 * sticky opt-out, with an optional reason, removing the install) and **Turn on again** (clearing
 * it and installing). Access and version are the connector sync's: never theirs to change.
 */

/**
 * - `on`: installed here (members see it On by default and may turn it off for themselves);
 * - `off`: the Workspace turned it off (kept across connector off/on and re-approvals);
 * - `name_conflict`: one of the Workspace's own skills has its name, so the sync skipped it;
 * - `connector_off`: its connector is not on here (shown only for a Workspace's opt-outs);
 * - `pending`: the connector is on and the skill approved, but the sync has not reached here yet.
 */
export type ConnectorSkillHere = "on" | "off" | "name_conflict" | "connector_off" | "pending";

export interface WorkspaceConnectorSkill {
  readonly skillId: string;
  /** The Kaiju name (`<connector>-<skill>`, MS-6). */
  readonly name: string;
  /** The skill's own name on its connector (shown as "Connector · skill"). */
  readonly skillName: string | null;
  readonly connector: { readonly id: string; readonly name: string };
  /** The approved version every Workspace runs (Track latest). */
  readonly semver: string | null;
  readonly state: ConnectorSkillHere;
  readonly optOut: { readonly reason: string | null; readonly at: string } | null;
}

type Row = {
  skill_id: string;
  name: string;
  skill_name: string | null;
  connector_id: string;
  connector_name: string;
  semver: string | null;
  installed: boolean;
  optout_reason: string | null;
  optout_at: Date | string | null;
  connector_on: boolean;
  approved: boolean;
  clash: boolean;
};

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : String(v));

function stateOf(r: Row): ConnectorSkillHere {
  if (r.installed) return "on";
  if (r.optout_at !== null) return "off";
  if (!r.connector_on) return "connector_off";
  return r.clash ? "name_conflict" : "pending";
}

/**
 * The connector skills a Workspace admin sees: every approved skill of a connector that is on
 * here, every connector install, and every opt-out (also of a connector now off here).
 */
export async function workspaceConnectorSkills(
  tx: KaijuTx,
  teamId: string,
): Promise<WorkspaceConnectorSkill[]> {
  const { rows } = await tx.execute<Row>(sql`
    WITH base AS (
      SELECT s.id, s.name, s.connector_id, s.status::text AS status,
             cs.name AS skill_name, cs.semver, cs.state AS cs_state
        FROM registry_skills s
        LEFT JOIN LATERAL (
          SELECT c.name, v.semver, c.state FROM connector_skills c
            JOIN registry_versions v ON v.id = c.approved_version_id
           WHERE c.connector_id = s.connector_id AND v.skill_id = s.id LIMIT 1) cs ON true
       WHERE s.publisher::text = 'connector' AND s.connector_id IS NOT NULL
    )
    SELECT b.id AS skill_id, b.name, b.skill_name, b.connector_id, k.name AS connector_name,
           b.semver,
           EXISTS (SELECT 1 FROM team_skill_installs i
                    WHERE i.team_id = ${teamId} AND i.skill_id = b.id) AS installed,
           o.reason AS optout_reason, o.at AS optout_at,
           EXISTS (SELECT 1 FROM team_connectors t
                    WHERE t.team_id = ${teamId} AND t.connector_id = b.connector_id) AS connector_on,
           (b.semver IS NOT NULL AND b.cs_state <> 'gone'
             AND b.status IN ('active', 'unmaintained')) AS approved,
           EXISTS (SELECT 1 FROM team_skills ts WHERE ts.team_id = ${teamId}
                    AND ts.slug = b.name AND ts.archived_at IS NULL) AS clash
      FROM base b
      JOIN connectors k ON k.id = b.connector_id AND k.deleted_at IS NULL
      LEFT JOIN team_skill_optouts o ON o.team_id = ${teamId} AND o.skill_id = b.id
     ORDER BY k.name, b.name`);
  return rows
    .filter((r) => r.installed || r.optout_at !== null || (r.connector_on && r.approved))
    .map((r) => ({
      skillId: r.skill_id,
      name: r.name,
      skillName: r.skill_name,
      connector: { id: r.connector_id, name: r.connector_name },
      semver: r.semver,
      state: stateOf(r),
      optOut: r.optout_at === null ? null : { reason: r.optout_reason, at: iso(r.optout_at) },
    }));
}

export function listWorkspaceConnectorSkills(
  db: KaijuDb,
  teamId: string,
): Promise<WorkspaceConnectorSkill[]> {
  return withTeam(db, teamId, (tx) => workspaceConnectorSkills(tx, teamId));
}

type SkillRef = {
  readonly name: string;
  readonly connectorId: string;
  readonly connectorName: string;
};

/** A connector-published Catalog skill still bound to its connector. */
async function connectorSkill(tx: KaijuTx, skillId: string): Promise<SkillRef | undefined> {
  const { rows } = await tx.execute<{ name: string; connector_id: string; cname: string }>(sql`
    SELECT s.name, s.connector_id, c.name AS cname
      FROM registry_skills s JOIN connectors c ON c.id = s.connector_id
     WHERE s.id = ${skillId} AND s.publisher::text = 'connector'`);
  const r = rows[0];
  return r ? { name: r.name, connectorId: r.connector_id, connectorName: r.cname } : undefined;
}

export type TurnResult =
  | { readonly ok: true; readonly state: ConnectorSkillHere }
  | { readonly ok: false; readonly code: "not_found" };

async function stateHere(tx: KaijuTx, teamId: string, skillId: string) {
  const all = await workspaceConnectorSkills(tx, teamId);
  return all.find((s) => s.skillId === skillId)?.state ?? "connector_off";
}

/**
 * **Turn off in this Workspace**: the sticky opt-out (with the admin's optional reason) and the
 * install removed, audited once (a repeat changes nothing). The Site admin's opt-out summary is
 * refreshed in the same transaction (KOBE-1027).
 */
export async function turnOffConnectorSkill(
  db: KaijuDb,
  input: {
    readonly teamId: string;
    readonly skillId: string;
    readonly userId: string;
    readonly reason?: string | undefined;
  },
): Promise<TurnResult> {
  const { teamId, skillId } = input;
  return withTeam(db, teamId, async (tx) => {
    const skill = await connectorSkill(tx, skillId);
    if (!skill) return { ok: false, code: "not_found" };
    await lockSkillInstall(tx, teamId, skillId);
    const inserted = await tx.execute(sql`
      INSERT INTO team_skill_optouts (team_id, skill_id, opted_out_by, reason)
      VALUES (${teamId}, ${skillId}, ${input.userId}, ${input.reason ?? null})
      ON CONFLICT (team_id, skill_id) DO NOTHING
      RETURNING 1`);
    await tx.execute(sql`
      DELETE FROM team_skill_installs
       WHERE team_id = ${teamId} AND skill_id = ${skillId} AND origin::text = 'connector'`);
    await refreshOptoutSummary(tx, teamId, skill.connectorId);
    if (inserted.rows.length > 0)
      await recordAudit(tx, {
        action: "skill.connector.opted_out",
        teamId,
        target: {
          skillId,
          name: skill.name,
          connectorId: skill.connectorId,
          connectorName: skill.connectorName,
          reasonGiven: input.reason !== undefined,
        },
      });
    return { ok: true, state: "off" };
  });
}

/**
 * **Turn on again**: clears the opt-out (audited) and installs the skill where it belongs (its
 * connector on here, approved, no name conflict). `not_found` when the Workspace had not turned it
 * off.
 */
export async function turnOnConnectorSkill(
  db: KaijuDb,
  input: { readonly teamId: string; readonly skillId: string },
): Promise<TurnResult> {
  const { teamId, skillId } = input;
  return withTeam(db, teamId, async (tx) => {
    const skill = await connectorSkill(tx, skillId);
    if (!skill) return { ok: false, code: "not_found" };
    await lockSkillInstall(tx, teamId, skillId);
    const cleared = await tx.execute(sql`
      DELETE FROM team_skill_optouts WHERE team_id = ${teamId} AND skill_id = ${skillId}
      RETURNING 1`);
    if (cleared.rows.length === 0) return { ok: false, code: "not_found" };
    await refreshOptoutSummary(tx, teamId, skill.connectorId);
    await recordAudit(tx, {
      action: "skill.connector.opted_in",
      teamId,
      target: {
        skillId,
        name: skill.name,
        connectorId: skill.connectorId,
        connectorName: skill.connectorName,
      },
    });
    await syncConnectorSkillsInTeam(tx, teamId, skill.connectorId, "turned_on", skillId);
    return { ok: true, state: await stateHere(tx, teamId, skillId) };
  });
}
