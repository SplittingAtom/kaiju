import { SYSTEM_ACTOR, sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { lockSkillInstall, lockTeamSkillNames } from "../../skills/default-target.js";
import { skillInstallAnswers } from "../../skills/skill-install-answers.js";

/**
 * One Workspace's step of the connector sync (KOBE-1019, MS-D; spec mcp-skills §5.2, MS-2), run
 * inside that Workspace's `withTeam` transaction. It acts on the state it finds, never on the
 * event that asked for it, so it is idempotent: a job resumed after a crash, or the inline step of
 * a connector toggle racing a job, may repeat a Workspace safely.
 *
 * A connector skill belongs in the Workspace while its connector is live (not removed) and on
 * here, it has an approved Catalog version and is not `gone` from its connector, and its Catalog
 * skill is not archived or deprecated. Such a skill is installed (origin `connector`, On by
 * default, Track latest, by Kaiju) unless the Workspace turned it off (sticky opt-out), blocked
 * it, or has its own unarchived skill of the same name (skipped and audited as a name conflict;
 * the Workspace's skill is never replaced). Every other `connector` install of the connector's
 * skills is removed, with the reason. A rejected change keeps the approved version serving
 * (MS-3), so its installs stay.
 */

/** Why the sync installs (audited): what changed for the Workspace. */
export type InstallCause = "approved" | "connector_on" | "skill_back" | "turned_on";

export type RemovalReason =
  | "connector_off"
  | "connector_removed"
  | "skill_gone"
  | "skill_rejected"
  | "skill_archived";

export interface ConnectorTeamStep {
  readonly installed: number;
  readonly removed: number;
  readonly optedOut: number;
  readonly nameConflicts: number;
}

export const NO_STEP: ConnectorTeamStep = {
  installed: 0,
  removed: 0,
  optedOut: 0,
  nameConflicts: 0,
};

type SkillFacts = {
  readonly skill_id: string;
  readonly name: string;
  readonly status: string;
  /** The connector skill's approved version (null: no approved pin, or the row is gone). */
  readonly version_id: string | null;
  readonly semver: string | null;
  readonly cs_state: string | null;
};

interface ConnectorFacts {
  readonly name: string;
  readonly live: boolean;
  readonly on: boolean;
}

/** The connector's Catalog skills with their approved pins (site-wide tables). */
async function connectorSkillFacts(
  tx: KaijuTx,
  connectorId: string,
  onlySkillId: string | undefined,
): Promise<SkillFacts[]> {
  const { rows } = await tx.execute<SkillFacts>(sql`
    SELECT s.id AS skill_id, s.name, s.status::text AS status,
           cs.approved_version_id AS version_id, cs.semver, cs.state AS cs_state
      FROM registry_skills s
      LEFT JOIN LATERAL (
        SELECT c.approved_version_id, v.semver, c.state
          FROM connector_skills c JOIN registry_versions v ON v.id = c.approved_version_id
         WHERE c.connector_id = s.connector_id AND v.skill_id = s.id
         LIMIT 1) cs ON true
     WHERE s.publisher::text = 'connector' AND s.connector_id = ${connectorId}
       ${onlySkillId === undefined ? sql`` : sql`AND s.id = ${onlySkillId}`}
     ORDER BY s.id`);
  return rows;
}

async function connectorFacts(
  tx: KaijuTx,
  teamId: string,
  connectorId: string,
): Promise<ConnectorFacts> {
  const { rows } = await tx.execute<{ name: string; live: boolean; on: boolean }>(sql`
    SELECT c.name, c.deleted_at IS NULL AS live,
           EXISTS (SELECT 1 FROM team_connectors t
                    WHERE t.team_id = ${teamId} AND t.connector_id = c.id) AS on
      FROM connectors c WHERE c.id = ${connectorId}`);
  const r = rows[0];
  return r ? { name: r.name, live: r.live, on: r.on } : { name: "", live: false, on: false };
}

/** Why a skill does not belong in the Workspace; null when it does. */
export function absenceReason(skill: SkillFacts, connector: ConnectorFacts): RemovalReason | null {
  if (!connector.live) return "connector_removed";
  if (!connector.on) return "connector_off";
  if (skill.status !== "active" && skill.status !== "unmaintained") return "skill_archived";
  if (skill.cs_state === null || skill.cs_state === "gone") return "skill_gone";
  if (skill.version_id === null) return "skill_rejected";
  return null;
}

interface Ctx {
  readonly tx: KaijuTx;
  readonly teamId: string;
  readonly connectorId: string;
  readonly connector: ConnectorFacts;
}

const base = (ctx: Ctx, skill: SkillFacts) => ({
  skillId: skill.skill_id,
  name: skill.name,
  connectorId: ctx.connectorId,
  connectorName: ctx.connector.name,
});

async function removeOne(ctx: Ctx, skill: SkillFacts, reason: RemovalReason): Promise<number> {
  const gone = await ctx.tx.execute(sql`
    DELETE FROM team_skill_installs
     WHERE team_id = ${ctx.teamId} AND skill_id = ${skill.skill_id} AND origin::text = 'connector'
    RETURNING 1`);
  if (gone.rows.length === 0) return 0;
  await recordAudit(ctx.tx, {
    action: "skill.connector.removed",
    actor: SYSTEM_ACTOR,
    teamId: ctx.teamId,
    target: { ...base(ctx, skill), connectorName: ctx.connector.name || null, reason },
  });
  return 1;
}

async function installOne(
  ctx: Ctx,
  skill: SkillFacts & { readonly version_id: string; readonly semver: string },
  cause: InstallCause,
): Promise<ConnectorTeamStep> {
  const { tx, teamId } = ctx;
  const existing = await tx.execute<{ origin: string; version_id: string }>(sql`
    SELECT origin::text AS origin, version_id FROM team_skill_installs
     WHERE team_id = ${teamId} AND skill_id = ${skill.skill_id}`);
  const current = existing.rows[0];
  if (current) {
    // Track latest: the version column follows the approved pin (re-approvals, MS-3).
    if (current.origin === "connector" && current.version_id !== skill.version_id)
      await tx.execute(sql`
        UPDATE team_skill_installs SET version_id = ${skill.version_id}, updated_at = now()
         WHERE team_id = ${teamId} AND skill_id = ${skill.skill_id}`);
    return NO_STEP;
  }
  const optout = await tx.execute(sql`
    SELECT 1 FROM team_skill_optouts WHERE team_id = ${teamId} AND skill_id = ${skill.skill_id}
    UNION ALL
    SELECT 1 FROM team_skill_blocks WHERE team_id = ${teamId} AND skill_id = ${skill.skill_id}`);
  if (optout.rows.length > 0) return { ...NO_STEP, optedOut: 1 };
  const clash = await tx.execute(sql`
    SELECT 1 FROM team_skills
     WHERE team_id = ${teamId} AND slug = ${skill.name} AND archived_at IS NULL`);
  if (clash.rows.length > 0) {
    await recordAudit(tx, {
      action: "skill.connector.name_conflict",
      actor: SYSTEM_ACTOR,
      teamId,
      target: base(ctx, skill),
    });
    return { ...NO_STEP, nameConflicts: 1 };
  }
  await tx.execute(sql`
    INSERT INTO team_skill_installs
      (team_id, skill_id, version_id, pin_mode, access, origin, installed_by, by_kobe)
    VALUES (${teamId}, ${skill.skill_id}, ${skill.version_id}, 'latest', 'default_on', 'connector',
      NULL, true)`);
  await skillInstallAnswers(tx, teamId, skill.skill_id);
  await recordAudit(tx, {
    action: "skill.connector.added",
    actor: SYSTEM_ACTOR,
    teamId,
    target: { ...base(ctx, skill), semver: skill.semver, reason: cause },
  });
  return { ...NO_STEP, installed: 1 };
}

const plus = (a: ConnectorTeamStep, b: ConnectorTeamStep): ConnectorTeamStep => ({
  installed: a.installed + b.installed,
  removed: a.removed + b.removed,
  optedOut: a.optedOut + b.optedOut,
  nameConflicts: a.nameConflicts + b.nameConflicts,
});

/**
 * Removes the Workspace's `connector` installs of skills no longer bound to any connector (their
 * connector was deleted outright: the Catalog row keeps no binding). Rare; part of every step.
 */
async function removeUnbound(tx: KaijuTx, teamId: string): Promise<number> {
  const { rows } = await tx.execute<{ skill_id: string; name: string }>(sql`
    DELETE FROM team_skill_installs i USING registry_skills s
     WHERE i.team_id = ${teamId} AND i.origin::text = 'connector' AND s.id = i.skill_id
       AND s.connector_id IS NULL
    RETURNING i.skill_id, s.name`);
  for (const r of rows)
    await recordAudit(tx, {
      action: "skill.connector.removed",
      actor: SYSTEM_ACTOR,
      teamId,
      target: {
        skillId: r.skill_id,
        name: r.name,
        connectorId: null,
        connectorName: null,
        reason: "connector_removed",
      },
    });
  return rows.length;
}

/**
 * Brings the Workspace's installs of one connector's skills (or of one of them, `skillId`) in step
 * with the connector's state. `cause` is what an install made here is audited with.
 */
export async function syncConnectorSkillsInTeam(
  tx: KaijuTx,
  teamId: string,
  connectorId: string,
  cause: InstallCause,
  skillId?: string,
): Promise<ConnectorTeamStep> {
  const skills = await connectorSkillFacts(tx, connectorId, skillId);
  // The lock order of every install path: each install lock (in id order), then the names lock;
  // the state is read only after them, so a concurrent toggle or job is seen.
  for (const s of skills) await lockSkillInstall(tx, teamId, s.skill_id);
  await lockTeamSkillNames(tx, teamId);
  const ctx: Ctx = {
    tx,
    teamId,
    connectorId,
    connector: await connectorFacts(tx, teamId, connectorId),
  };
  let step: ConnectorTeamStep = {
    ...NO_STEP,
    removed: skillId === undefined ? await removeUnbound(tx, teamId) : 0,
  };
  // Re-read under the locks: an approval or refresh that committed meanwhile is seen.
  for (const skill of await connectorSkillFacts(tx, connectorId, skillId)) {
    const why = absenceReason(skill, ctx.connector);
    if (why !== null) {
      step = plus(step, { ...NO_STEP, removed: await removeOne(ctx, skill, why) });
      continue;
    }
    const { version_id, semver } = skill;
    if (version_id === null || semver === null) continue;
    step = plus(step, await installOne(ctx, { ...skill, version_id, semver }, cause));
  }
  return step;
}

/**
 * How many of the connector's skills belong in a Workspace that turns it on (approved, not gone,
 * not archived): the Workspace admin's "Also adds N skills" before the toggle.
 */
export async function approvedSkillCounts(
  tx: KaijuTx,
  connectorIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (connectorIds.length === 0) return out;
  const { rows } = await tx.execute<{ connector_id: string; n: number }>(sql`
    SELECT s.connector_id, count(*)::integer AS n
      FROM registry_skills s
      JOIN connector_skills c ON c.connector_id = s.connector_id
      JOIN registry_versions v ON v.id = c.approved_version_id AND v.skill_id = s.id
     WHERE s.publisher::text = 'connector' AND s.status IN ('active', 'unmaintained')
       AND c.state <> 'gone'
       AND s.connector_id IN (${sql.join(
         connectorIds.map((id) => sql`${id}`),
         sql`, `,
       )})
     GROUP BY s.connector_id`);
  for (const r of rows) out.set(r.connector_id, r.n);
  return out;
}

/**
 * Whether a refresh's writes move an approved skill to `gone` or back from it: then its installs
 * leave every Workspace, or return (a job is queued in the refresh's transaction).
 */
export function driftMovesInstalls(
  stored: readonly { readonly uri: string; readonly state: string; readonly approved: boolean }[],
  writes: readonly { readonly uri: string; readonly state: string }[],
): boolean {
  const byUri = new Map(stored.map((s) => [s.uri, s]));
  return writes.some((w) => {
    const s = byUri.get(w.uri);
    return s !== undefined && s.approved && (s.state === "gone") !== (w.state === "gone");
  });
}
