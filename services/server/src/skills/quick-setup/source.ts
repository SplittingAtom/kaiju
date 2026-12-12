import { sql, type KaijuTx } from "@kaiju/db";
import type { StoredPackage } from "./package.js";
import type { TileRef } from "./types.js";

/**
 * The version a QuickSetup tile stands for (KOBE-993), and where its package is stored. Catalog
 * tiles: the newest approved version; a Workspace's install: the version it has; a Workspace's own
 * skill and a personal skill: the newest version (the Site admin's Save approves it, QS-3).
 * Workspace rows are read inside `withQuickSetupTeam` (the caller's `tx` is in the Workspace);
 * only skill metadata is read.
 */
export interface Source {
  readonly ref: TileRef;
  readonly name: string;
  readonly description: string;
  readonly semver: string;
  /** The version's number in its own skill (seq). */
  readonly seq: number;
  readonly stored: StoredPackage;
  /** The catalog version (catalog and team_install tiles). */
  readonly registryVersionId: string | null;
}

type VersionRow = {
  readonly name: string;
  readonly description: string;
  readonly semver: string;
  readonly seq: number;
  readonly storage_key: string;
  readonly size_bytes: number | null;
  readonly content_hash: string;
  readonly package_storage_key: string | null;
  readonly package_hash: string | null;
  readonly registry_version_id: string | null;
};

function toSource(ref: TileRef, r: VersionRow | undefined): Source | null {
  if (!r) return null;
  const packaged = r.package_storage_key !== null && r.package_hash !== null;
  return {
    ref,
    name: r.name,
    description: r.description,
    semver: r.semver,
    seq: Number(r.seq),
    registryVersionId: r.registry_version_id,
    stored: {
      key: packaged ? (r.package_storage_key as string) : r.storage_key,
      hash: packaged ? (r.package_hash as string) : r.content_hash,
      size: packaged ? null : r.size_bytes === null ? null : Number(r.size_bytes),
      runtimeHash: r.content_hash,
    },
  };
}

/** A catalog skill's newest approved, unsuspended version with stored bytes. */
const CATALOG_VERSION = (where: ReturnType<typeof sql>) => sql`
  SELECT s.name, s.summary AS description, v.semver, v.seq, v.runtime_storage_key AS storage_key,
         v.runtime_size_bytes AS size_bytes, v.runtime_hash AS content_hash,
         v.package_storage_key, v.package_hash, v.id AS registry_version_id
    FROM registry_skills s JOIN registry_versions v ON v.skill_id = s.id
   WHERE ${where} AND v.runtime_storage_key IS NOT NULL`;

export async function catalogSource(tx: KaijuTx, skillId: string): Promise<Source | null> {
  const res = await tx.execute<VersionRow>(sql`${CATALOG_VERSION(
    sql`s.id = ${skillId} AND s.status <> 'archived' AND v.state = 'approved'
        AND v.suspended_at IS NULL`,
  )}
    ORDER BY v.seq DESC LIMIT 1`);
  return toSource({ kind: "catalog", skillId }, res.rows[0]);
}

/** The catalog version a Workspace's install has (`tx` in the Workspace). */
export async function installedSkillSource(
  tx: KaijuTx,
  teamId: string,
  skillId: string,
): Promise<Source | null> {
  const res = await tx.execute<VersionRow>(
    sql`${CATALOG_VERSION(
      sql`s.id = ${skillId} AND v.id = (SELECT i.version_id FROM team_skill_installs i
         WHERE i.team_id = ${teamId} AND i.skill_id = ${skillId})`,
    )}`,
  );
  return toSource({ kind: "team_install", skillId }, res.rows[0]);
}

/** A Workspace's own (unarchived) skill's newest version (`tx` in the Workspace). */
export async function teamSkillSource(
  tx: KaijuTx,
  teamId: string,
  skillId: string,
): Promise<Source | null> {
  const res = await tx.execute<VersionRow>(sql`
    SELECT s.slug AS name, s.description, v.semver, v.seq, v.storage_key, v.size_bytes,
           v.content_hash, v.package_storage_key, v.package_hash, NULL AS registry_version_id
      FROM team_skills s JOIN team_skill_versions v
        ON v.team_id = s.team_id AND v.skill_id = s.id AND v.version = s.latest_version
     WHERE s.team_id = ${teamId} AND s.id = ${skillId} AND s.archived_at IS NULL`);
  return toSource({ kind: "team_skill", skillId }, res.rows[0]);
}

/** One of the Site admin's own personal skills' newest version (never another member's). */
export async function personalSource(
  tx: KaijuTx,
  ownerUserId: string,
  skillId: string,
): Promise<Source | null> {
  const res = await tx.execute<VersionRow>(sql`
    SELECT s.slug AS name, s.description, v.semver, v.seq, v.storage_key, v.size_bytes,
           v.content_hash, v.package_storage_key, v.package_hash, NULL AS registry_version_id
      FROM personal_skills s JOIN personal_skill_versions v
        ON v.skill_id = s.id AND v.version = s.latest_version
     WHERE s.owner_user_id = ${ownerUserId} AND s.id = ${skillId}`);
  return toSource({ kind: "personal", skillId }, res.rows[0]);
}

/** The source of `ref`; Workspace kinds need `tx` in that Workspace. */
export function sourceOf(
  tx: KaijuTx,
  ref: TileRef,
  who: { readonly userId: string; readonly teamId: string | undefined },
): Promise<Source | null> {
  switch (ref.kind) {
    case "catalog":
      return catalogSource(tx, ref.skillId);
    case "personal":
      return personalSource(tx, who.userId, ref.skillId);
    case "team_install":
      return who.teamId ? installedSkillSource(tx, who.teamId, ref.skillId) : Promise.resolve(null);
    case "team_skill":
      return who.teamId ? teamSkillSource(tx, who.teamId, ref.skillId) : Promise.resolve(null);
  }
}
