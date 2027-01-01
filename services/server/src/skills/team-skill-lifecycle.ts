import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { MAX_OFFERED_SKILLS, type SkillAccess } from "./access.js";
import { addInTeam } from "./default-sync-team.js";
import {
  defaultTargets,
  defaultVersion,
  lockDefaultSet,
  lockSkillInstall,
  lockTeamSkillNames,
  newestApproved,
  type DefaultTarget,
} from "./default-target.js";
import { isKaijuOwnedName } from "./registry/names.js";
import { catalogSkillInstallIn, type SkillInstallResult } from "./team-installs.js";

/**
 * A team skill's lifecycle in the Workspace console (KOBE-996): Workspace admins Archive (SK33:
 * hidden from new use, versions still resolvable for frozen agents), Unarchive and Rename the
 * team's own skills, and Replace the team copy of a promoted skill with its Catalog version. All
 * audited. Archiving or renaming frees the old name: a Default-tagged Catalog skill of that name
 * then installs in the Workspace at once, as the Default sync would have (it skipped the
 * Workspace while the name was taken, SK27).
 *
 * Locks, in the Default sync's order (default-target.ts): the Default set (shared), the install
 * of the Catalog skill concerned, then the team's skill names; the team skill row is only read
 * before them and changed after, so an upload (names lock, then the row) never waits in a cycle.
 */

export interface DefaultSkillInstalled {
  readonly name: string;
  readonly semver: string;
}

export interface CatalogCopy {
  readonly skillId: string;
  readonly name: string;
  readonly semver: string;
}

export type LifecycleCode =
  | "not_found"
  | "name_clash"
  | "name_taken"
  | "reserved_name"
  | "no_catalog_copy"
  | Extract<SkillInstallResult, { ok: false }>["code"];

export type LifecycleResult =
  | { readonly ok: true; readonly defaultSkillInstalled: DefaultSkillInstalled | null }
  | { readonly ok: false; readonly code: LifecycleCode };

interface Who {
  readonly teamId: string;
  readonly skillId: string;
  readonly userId: string;
}

type Row = {
  readonly slug: string;
  readonly archived: boolean;
  readonly access: SkillAccess;
};

async function teamSkill(tx: KaijuTx, teamId: string, skillId: string): Promise<Row | null> {
  const { rows } = await tx.execute<Row>(sql`
    SELECT slug, archived_at IS NOT NULL AS archived,
      CASE WHEN offer_to_all AND access = 'available' THEN 'default_on' ELSE access::text END
        AS access
    FROM team_skills WHERE team_id = ${teamId} AND id = ${skillId} AND deleted_at IS NULL`);
  return rows[0] ?? null;
}

/** The Default-tagged Catalog skill named `name`, if any. */
async function defaultNamed(tx: KaijuTx, name: string): Promise<DefaultTarget | null> {
  return (await defaultTargets(tx)).find((t) => t.name === name) ?? null;
}

/** Whether the team installed a Catalog skill named `name`. */
export async function installedNamed(tx: KaijuTx, teamId: string, name: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM team_skill_installs i JOIN registry_skills s ON s.id = i.skill_id
    WHERE i.team_id = ${teamId} AND s.name = ${name}`);
  return rows.length > 0;
}

/** Takes the locks for freeing `name`'s team skill; returns the Default to install after. */
export async function lockForFreeing(
  tx: KaijuTx,
  teamId: string,
  name: string,
): Promise<DefaultTarget | null> {
  await lockDefaultSet(tx, "shared");
  const target = await defaultNamed(tx, name);
  if (target) await lockSkillInstall(tx, teamId, target.skillId);
  await lockTeamSkillNames(tx, teamId);
  return target;
}

/** Installs the Default `target` now its name is free (opt-outs and blocks still skip it). */
export async function addFreedDefault(
  tx: KaijuTx,
  teamId: string,
  target: DefaultTarget | null,
): Promise<DefaultSkillInstalled | null> {
  if (!target) return null;
  const version = await defaultVersion(tx, target);
  if (!version) return null;
  const r = await addInTeam(tx, teamId, target.skillId, version, target.requestedBy);
  return r.installed > 0 ? { name: target.name, semver: version.semver } : null;
}

// The access mode stays as it was (every reader skips archived skills), so Unarchive restores it.
const ARCHIVE = sql`archived_at = now(), updated_at = now()`;

export function archiveTeamSkill(db: KaijuDb, who: Who): Promise<LifecycleResult> {
  const { teamId, skillId } = who;
  return withTeam(db, teamId, async (tx): Promise<LifecycleResult> => {
    const row = await teamSkill(tx, teamId, skillId);
    if (!row || row.archived) return { ok: false, code: "not_found" };
    const target = await lockForFreeing(tx, teamId, row.slug);
    const done = await tx.execute(sql`
      UPDATE team_skills SET ${ARCHIVE}
      WHERE team_id = ${teamId} AND id = ${skillId} AND archived_at IS NULL AND slug = ${row.slug}
      RETURNING 1`);
    if (done.rows.length === 0) return { ok: false, code: "not_found" };
    const defaultSkillInstalled = await addFreedDefault(tx, teamId, target);
    await recordAudit(tx, {
      action: "skill.team.archived",
      teamId,
      target: {
        skillId,
        slug: row.slug,
        ...(defaultSkillInstalled ? { defaultSkillInstalled: defaultSkillInstalled.name } : {}),
      },
    });
    return { ok: true, defaultSkillInstalled };
  });
}

/** Unarchives; refused while the team installed a Catalog skill of the same name (SK27). */
export function unarchiveTeamSkill(db: KaijuDb, who: Who): Promise<LifecycleResult> {
  const { teamId, skillId } = who;
  return withTeam(db, teamId, async (tx): Promise<LifecycleResult> => {
    await lockTeamSkillNames(tx, teamId);
    const row = await teamSkill(tx, teamId, skillId);
    if (!row?.archived) return { ok: false, code: "not_found" };
    if (await installedNamed(tx, teamId, row.slug)) return { ok: false, code: "name_clash" };
    // The access it had comes back, unless the team's On by default and Required skills filled
    // the cap meanwhile: then it comes back Available (the same lock as access.ts).
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kobe.skill_offer:${teamId}`}, 0))`,
    );
    const loadsForAll = row.access === "default_on" || row.access === "required";
    const full =
      loadsForAll &&
      Number(
        (
          await tx.execute<{ n: number }>(sql`
            SELECT count(*)::integer AS n FROM team_skills
            WHERE team_id = ${teamId} AND archived_at IS NULL
              AND (access IN ('default_on', 'required') OR offer_to_all)`)
        ).rows[0]?.n ?? 0,
      ) >= MAX_OFFERED_SKILLS;
    await tx.execute(sql`
      UPDATE team_skills SET archived_at = NULL, updated_at = now()
        ${full ? sql`, access = 'available', offer_to_all = false` : sql``}
      WHERE team_id = ${teamId} AND id = ${skillId}`);
    await recordAudit(tx, {
      action: "skill.team.unarchived",
      teamId,
      target: { skillId, slug: row.slug },
    });
    return { ok: true, defaultSkillInstalled: null };
  });
}

/**
 * Renames (the name agents and members see; SKILL.md keeps its own until the next version).
 * Refused for a name another team skill has (archived ones too; deleted ones free theirs), a Catalog skill installed here
 * (while the skill is not archived) or one reserved for Kaiju's own skills.
 */
export function renameTeamSkill(
  db: KaijuDb,
  who: Who & { readonly name: string },
): Promise<LifecycleResult> {
  const { teamId, skillId, name } = who;
  return withTeam(db, teamId, async (tx): Promise<LifecycleResult> => {
    const row = await teamSkill(tx, teamId, skillId);
    if (!row) return { ok: false, code: "not_found" };
    if (row.slug === name) return { ok: true, defaultSkillInstalled: null };
    if (await isKaijuOwnedName(tx, name)) return { ok: false, code: "reserved_name" };
    const target = row.archived
      ? (await lockTeamSkillNames(tx, teamId), null)
      : await lockForFreeing(tx, teamId, row.slug);
    const taken = await tx.execute(sql`
      SELECT 1 FROM team_skills
       WHERE team_id = ${teamId} AND slug = ${name} AND deleted_at IS NULL`);
    if (taken.rows.length > 0) return { ok: false, code: "name_taken" };
    if (!row.archived && (await installedNamed(tx, teamId, name)))
      return { ok: false, code: "name_clash" };
    const done = await tx.execute(sql`
      UPDATE team_skills SET slug = ${name}, updated_at = now()
      WHERE team_id = ${teamId} AND id = ${skillId} AND slug = ${row.slug}
      RETURNING 1`);
    if (done.rows.length === 0) return { ok: false, code: "not_found" };
    const defaultSkillInstalled = await addFreedDefault(tx, teamId, target);
    await recordAudit(tx, {
      action: "skill.team.renamed",
      teamId,
      target: {
        skillId,
        from: row.slug,
        to: name,
        ...(defaultSkillInstalled ? { defaultSkillInstalled: defaultSkillInstalled.name } : {}),
      },
    });
    return { ok: true, defaultSkillInstalled };
  });
}

/**
 * The Catalog skill an approved promotion of this team skill (archived or not) became, with its newest
 * installable version: what "Replace the team copy with the Catalog version" installs.
 */
export async function catalogCopyIn(
  tx: KaijuTx,
  teamId: string,
  skillId: string,
): Promise<CatalogCopy | null> {
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    SELECT s.id, s.name FROM registry_versions v
      JOIN registry_skills s ON s.id = v.skill_id
     WHERE v.source ->> 'scope' = 'team' AND v.source ->> 'teamId' = ${teamId}
       AND v.source ->> 'skillId' = ${skillId}
       AND v.state = 'approved' AND s.status IN ('active', 'unmaintained')
     ORDER BY v.approved_at DESC NULLS LAST LIMIT 1`);
  const skill = rows[0];
  if (!skill) return null;
  // Installed already (replaced, or the Default took the freed name): nothing left to replace.
  const installed = await tx.execute(sql`
    SELECT 1 FROM team_skill_installs WHERE team_id = ${teamId} AND skill_id = ${skill.id}`);
  if (installed.rows.length > 0) return null;
  const newest = await newestApproved(tx, skill.id);
  return newest ? { skillId: skill.id, name: skill.name, semver: newest.semver } : null;
}

export interface SkillLifecycleView {
  readonly catalogCopy: CatalogCopy | null;
  /**
   * The Default-tagged Catalog skill that would install here if this skill's name were freed by
   * Archive or Rename (agents naming the name then get it): the confirmation says so first.
   */
  readonly freedNameDefault: DefaultSkillInstalled | null;
}

export function lifecycleView(
  db: KaijuDb,
  teamId: string,
  skillId: string,
): Promise<SkillLifecycleView | null> {
  return withTeam(db, teamId, async (tx) => {
    const row = await teamSkill(tx, teamId, skillId);
    if (!row) return null;
    return {
      catalogCopy: await catalogCopyIn(tx, teamId, skillId),
      freedNameDefault: row.archived ? null : await freedNameDefault(tx, teamId, row.slug),
    };
  });
}

/** What `addFreedDefault` would install for `name` now (opt-outs, blocks and installs skip). */
async function freedNameDefault(
  tx: KaijuTx,
  teamId: string,
  name: string,
): Promise<DefaultSkillInstalled | null> {
  const target = await defaultNamed(tx, name);
  if (!target) return null;
  const skipped = await tx.execute(sql`
    SELECT 1 FROM team_skill_optouts WHERE team_id = ${teamId} AND skill_id = ${target.skillId}
    UNION ALL
    SELECT 1 FROM team_skill_blocks WHERE team_id = ${teamId} AND skill_id = ${target.skillId}
    UNION ALL
    SELECT 1 FROM team_skill_installs WHERE team_id = ${teamId} AND skill_id = ${target.skillId}`);
  if (skipped.rows.length > 0) return null;
  const version = await defaultVersion(tx, target);
  return version ? { name: target.name, semver: version.semver } : null;
}

/** A refused install inside the replace: rolls back the archive with it. */
class CatalogInstallRefused extends Error {
  constructor(readonly code: LifecycleCode) {
    super(code);
  }
}

/**
 * Replace the team copy with the Catalog version: archives the team skill and installs its
 * Catalog copy with the same access, tracking the latest version, in one transaction.
 */
export async function replaceWithCatalog(
  db: KaijuDb,
  who: Who,
): Promise<
  | { readonly ok: true; readonly copy: CatalogCopy; readonly access: SkillAccess }
  | { readonly ok: false; readonly code: LifecycleCode }
> {
  const { teamId, skillId, userId } = who;
  try {
    return await withTeam(db, teamId, async (tx) => {
      const row = await teamSkill(tx, teamId, skillId);
      if (!row) return { ok: false as const, code: "not_found" as const };
      const copy = await catalogCopyIn(tx, teamId, skillId);
      if (!copy) return { ok: false as const, code: "no_catalog_copy" as const };
      await lockDefaultSet(tx, "shared");
      await lockSkillInstall(tx, teamId, copy.skillId);
      await lockTeamSkillNames(tx, teamId);
      // An archived copy (KOBE-996 review) stays as it is; a live one is archived now.
      const done = await tx.execute(sql`
        UPDATE team_skills SET ${row.archived ? sql`updated_at = now()` : ARCHIVE}
        WHERE team_id = ${teamId} AND id = ${skillId}
          AND (archived_at IS NOT NULL) = ${row.archived} AND slug = ${row.slug}
        RETURNING 1`);
      if (done.rows.length === 0) return { ok: false as const, code: "not_found" as const };
      const installed = await catalogSkillInstallIn(tx, {
        teamId,
        skillId: copy.skillId,
        userId,
        version: copy.semver,
        pinMode: "latest",
        access: row.access,
      });
      if (!installed.ok)
        throw new CatalogInstallRefused(
          installed.code === "not_found" ? "no_catalog_copy" : installed.code,
        );
      await recordAudit(tx, {
        action: "skill.team.replaced",
        teamId,
        target: {
          skillId,
          slug: row.slug,
          catalogSkillId: copy.skillId,
          semver: installed.semver,
          access: row.access,
        },
      });
      return { ok: true as const, copy: { ...copy, semver: installed.semver }, access: row.access };
    });
  } catch (err) {
    if (err instanceof CatalogInstallRefused) return { ok: false, code: err.code };
    throw err;
  }
}
