import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { SkillAccess } from "./access.js";
import { recordAudit } from "../audit/record.js";
import { lockTeamSkillNames } from "./default-target.js";
import { RESTORE_DAYS } from "./deleted.js";
import {
  addFreedDefault,
  installedNamed,
  lockForFreeing,
  type DefaultSkillInstalled,
} from "./team-skill-lifecycle.js";

/**
 * Delete (retire) a Workspace skill (KOBE-992), Workspace admins only, audited. Distinct from
 * Archive (KOBE-996), which keeps the name and the members' choices for an Unarchive:
 *
 * - Delete marks the skill deleted (and archived, if it isn't yet), drops the members' turn-on and
 *   turn-off choices and its On by default / Required access, and takes it out of every list and
 *   every run, agents that froze one of its versions included. Its name is free at once (DS-1):
 *   a new skill may take it, and a Default-tagged Catalog skill of that name installs here, as
 *   after Archive. Refused while a promotion of it is open (the team's confirmation queue or the
 *   Site Registry's review). Its versions are never touched: they stay for history and audit.
 * - Restore, within 30 days (DS-2, as Trash), brings it back archived; Unarchive then puts it back
 *   in use. Refused while another skill holds the name (a live team skill or an installed Catalog
 *   skill). After 30 days it is retired for good: nothing can restore it.
 *
 * Locks as Archive (team-skill-lifecycle.ts): the Default set, the Catalog install of the name,
 * then the team's skill names.
 */

export type DeleteCode = "not_found" | "promotion_open";
export type RestoreCode = "not_found" | "restore_expired" | "name_taken" | "name_clash";

export type DeleteResult =
  | { readonly ok: true; readonly defaultSkillInstalled: DefaultSkillInstalled | null }
  | { readonly ok: false; readonly code: DeleteCode };

export type RestoreResult =
  { readonly ok: true } | { readonly ok: false; readonly code: RestoreCode };

interface Who {
  readonly teamId: string;
  readonly skillId: string;
}

/** What the confirmation names: the skill, its versions and who uses it. */
export interface DeletePreview {
  readonly slug: string;
  readonly archived: boolean;
  readonly access: SkillAccess;
  /** Every saved version's semver, newest first (they are kept). */
  readonly versions: readonly string[];
  /** Members who turned it on, and who turned it off (choices Delete drops). */
  readonly membersOn: number;
  readonly membersOff: number;
  /** A promotion of it is open: Delete is refused until it is decided or withdrawn. */
  readonly promotionOpen: boolean;
}

export interface DeletedSkill {
  readonly id: string;
  readonly slug: string;
  readonly description: string;
  readonly latestSemver: string | null;
  readonly deletedAt: string;
  readonly restoreUntil: string;
  /** Another skill holds the name now: Restore is refused until it is renamed or removed. */
  readonly nameTaken: boolean;
}

const WINDOW = sql.raw(`interval '${RESTORE_DAYS} days'`);

const iso = (v: unknown) =>
  v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();

async function promotionOpen(tx: KaijuTx, teamId: string, skillId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ open: boolean }>(sql`
    SELECT EXISTS (
        SELECT 1 FROM skill_promotion_requests
         WHERE team_id = ${teamId} AND skill_id = ${skillId} AND state = 'pending')
      OR EXISTS (
        SELECT 1 FROM registry_versions
         WHERE source ->> 'scope' = 'team' AND source ->> 'teamId' = ${teamId}
           AND source ->> 'skillId' = ${skillId}
           AND state IN ('submitted', 'in_review', 'changes_requested')) AS open`);
  return rows[0]?.open === true;
}

type LiveRow = { readonly slug: string; readonly archived: boolean; readonly access: SkillAccess };

async function liveSkill(tx: KaijuTx, teamId: string, skillId: string): Promise<LiveRow | null> {
  const { rows } = await tx.execute<LiveRow>(sql`
    SELECT slug, archived_at IS NOT NULL AS archived,
      CASE WHEN offer_to_all AND access = 'available' THEN 'default_on' ELSE access::text END
        AS access
    FROM team_skills WHERE team_id = ${teamId} AND id = ${skillId} AND deleted_at IS NULL`);
  return rows[0] ?? null;
}

export function deletePreview(
  db: KaijuDb,
  teamId: string,
  skillId: string,
): Promise<DeletePreview | null> {
  return withTeam(db, teamId, async (tx) => {
    const row = await liveSkill(tx, teamId, skillId);
    if (!row) return null;
    const versions = await tx.execute<{ semver: string }>(sql`
      SELECT semver FROM team_skill_versions
       WHERE team_id = ${teamId} AND skill_id = ${skillId} ORDER BY seq DESC`);
    const members = await tx.execute<{ on: number; off: number }>(sql`
      SELECT count(*) FILTER (WHERE enabled)::int AS on,
             count(*) FILTER (WHERE NOT enabled)::int AS off
        FROM member_skill_enablements
       WHERE team_id = ${teamId} AND team_skill_id = ${skillId}`);
    return {
      slug: row.slug,
      archived: row.archived,
      access: row.access,
      versions: versions.rows.map((v) => v.semver),
      membersOn: Number(members.rows[0]?.on ?? 0),
      membersOff: Number(members.rows[0]?.off ?? 0),
      promotionOpen: await promotionOpen(tx, teamId, skillId),
    };
  });
}

export function deleteTeamSkill(db: KaijuDb, who: Who): Promise<DeleteResult> {
  const { teamId, skillId } = who;
  return withTeam(db, teamId, async (tx): Promise<DeleteResult> => {
    const row = await liveSkill(tx, teamId, skillId);
    if (!row) return { ok: false, code: "not_found" };
    const target = await lockForFreeing(tx, teamId, row.slug);
    // Read after the names lock: a promotion submitted meanwhile is seen.
    if (await promotionOpen(tx, teamId, skillId)) return { ok: false, code: "promotion_open" };
    const done = await tx.execute(sql`
      UPDATE team_skills
         SET deleted_at = now(), archived_at = coalesce(archived_at, now()),
             access = 'available', offer_to_all = false, updated_at = now()
       WHERE team_id = ${teamId} AND id = ${skillId} AND deleted_at IS NULL AND slug = ${row.slug}
       RETURNING 1`);
    if (done.rows.length === 0) return { ok: false, code: "not_found" };
    const dropped = await tx.execute(sql`
      DELETE FROM member_skill_enablements
       WHERE team_id = ${teamId} AND team_skill_id = ${skillId} RETURNING 1`);
    // Only a skill that was in use frees its name for a Default (an archived one already did).
    const defaultSkillInstalled = row.archived ? null : await addFreedDefault(tx, teamId, target);
    await recordAudit(tx, {
      action: "skill.team.deleted",
      teamId,
      target: {
        skillId,
        slug: row.slug,
        access: row.access,
        wasArchived: row.archived,
        memberChoicesDropped: dropped.rows.length,
        ...(defaultSkillInstalled ? { defaultSkillInstalled: defaultSkillInstalled.name } : {}),
      },
    });
    return { ok: true, defaultSkillInstalled };
  });
}

/** The team's skills deleted in the last 30 days, newest first: those Restore can bring back. */
export function listDeletedTeamSkills(db: KaijuDb, teamId: string): Promise<DeletedSkill[]> {
  return withTeam(db, teamId, async (tx) => {
    const { rows } = await tx.execute<{
      id: string;
      slug: string;
      description: string;
      semver: string | null;
      deleted_at: Date | string;
      restore_until: Date | string;
      name_taken: boolean;
    }>(sql`
      SELECT s.id, s.slug, s.description, v.semver, s.deleted_at,
             s.deleted_at + ${WINDOW} AS restore_until,
             (EXISTS (SELECT 1 FROM team_skills o
                       WHERE o.team_id = s.team_id AND o.slug = s.slug AND o.deleted_at IS NULL)
              OR EXISTS (SELECT 1 FROM team_skill_installs i
                           JOIN registry_skills r ON r.id = i.skill_id
                          WHERE i.team_id = s.team_id AND r.name = s.slug)) AS name_taken
        FROM team_skills s
        LEFT JOIN team_skill_versions v
          ON v.team_id = s.team_id AND v.skill_id = s.id AND v.version = s.latest_version
       WHERE s.team_id = ${teamId} AND s.deleted_at > now() - ${WINDOW}
       ORDER BY s.deleted_at DESC, s.id`);
    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      description: r.description,
      latestSemver: r.semver,
      deletedAt: iso(r.deleted_at),
      restoreUntil: iso(r.restore_until),
      nameTaken: r.name_taken,
    }));
  });
}

/** Restores a deleted skill as archived (DS-2: within 30 days; DS-1: while its name is free). */
export function restoreTeamSkill(db: KaijuDb, who: Who): Promise<RestoreResult> {
  const { teamId, skillId } = who;
  return withTeam(db, teamId, async (tx): Promise<RestoreResult> => {
    await lockTeamSkillNames(tx, teamId);
    const { rows } = await tx.execute<{ slug: string; restorable: boolean }>(sql`
      SELECT slug, deleted_at > now() - ${WINDOW} AS restorable FROM team_skills
       WHERE team_id = ${teamId} AND id = ${skillId} AND deleted_at IS NOT NULL`);
    const row = rows[0];
    if (!row) return { ok: false, code: "not_found" };
    if (!row.restorable) return { ok: false, code: "restore_expired" };
    const taken = await tx.execute(sql`
      SELECT 1 FROM team_skills
       WHERE team_id = ${teamId} AND slug = ${row.slug} AND deleted_at IS NULL`);
    if (taken.rows.length > 0) return { ok: false, code: "name_taken" };
    if (await installedNamed(tx, teamId, row.slug)) return { ok: false, code: "name_clash" };
    await tx.execute(sql`
      UPDATE team_skills SET deleted_at = NULL, updated_at = now()
       WHERE team_id = ${teamId} AND id = ${skillId}`);
    await recordAudit(tx, {
      action: "skill.team.restored",
      teamId,
      target: { skillId, slug: row.slug },
    });
    return { ok: true };
  });
}
