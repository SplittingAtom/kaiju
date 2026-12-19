import {
  connectorSkillReviewFileSchema,
  connectorSkillFileSchema,
  parseProposedConnectorSkill,
  sql,
  type ConnectorSkillDeclineReason,
  type ConnectorSkillFile,
  type ConnectorSkillPin,
  type ConnectorSkillReviewFile,
  type ConnectorSkillState,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";

/**
 * Reads of connector skills and their reviews for the Site console (KOBE-1018, MS-C). Site-wide
 * tables (no team data, no RLS); the routes require `site.connectors.manage`.
 */

type Db = KaijuDb | KaijuTx;

export interface SkillRow {
  readonly id: string;
  readonly connectorId: string;
  readonly uri: string;
  readonly name: string;
  readonly frontmatter: Record<string, unknown>;
  readonly manifest: readonly ConnectorSkillFile[];
  readonly manifestHash: string | null;
  readonly state: ConnectorSkillState;
  readonly proposed: unknown;
  readonly approvedVersionId: string | null;
  readonly declinedReason: ConnectorSkillDeclineReason | null;
  readonly rejectedHash: string | null;
  readonly listedAt: Date;
  readonly updatedAt: Date;
}

type RawRow = {
  id: string;
  connector_id: string;
  uri: string;
  name: string;
  frontmatter: Record<string, unknown>;
  manifest: unknown;
  manifest_hash: string | null;
  state: ConnectorSkillState;
  proposed: unknown;
  approved_version_id: string | null;
  declined_reason: ConnectorSkillDeclineReason | null;
  rejected_hash: string | null;
  listed_at: Date | string;
  updated_at: Date | string;
};

const manifestOf = (value: unknown): ConnectorSkillFile[] =>
  Array.isArray(value)
    ? value.flatMap((f: unknown) => {
        const parsed = connectorSkillFileSchema.safeParse(f);
        return parsed.success ? [parsed.data] : [];
      })
    : [];

const toRow = (r: RawRow): SkillRow => ({
  id: r.id,
  connectorId: r.connector_id,
  uri: r.uri,
  name: r.name,
  frontmatter: r.frontmatter,
  manifest: manifestOf(r.manifest),
  manifestHash: r.manifest_hash,
  state: r.state,
  proposed: r.proposed,
  approvedVersionId: r.approved_version_id,
  declinedReason: r.declined_reason,
  rejectedHash: r.rejected_hash,
  listedAt: new Date(r.listed_at),
  updatedAt: new Date(r.updated_at),
});

const SELECT = sql`SELECT id, connector_id, uri, name, frontmatter, manifest, manifest_hash, state,
  proposed, approved_version_id, declined_reason, rejected_hash, listed_at, updated_at
  FROM connector_skills`;

export async function skillRows(db: Db, connectorId: string): Promise<SkillRow[]> {
  const { rows } = await db.execute<RawRow>(
    sql`${SELECT} WHERE connector_id = ${connectorId} ORDER BY name, uri`,
  );
  return rows.map(toRow);
}

/** One skill of the connector (`lock`: FOR UPDATE, inside a decision). */
export async function skillRow(
  db: Db,
  connectorId: string,
  skillId: string,
  lock = false,
): Promise<SkillRow | undefined> {
  const { rows } = await db.execute<RawRow>(
    sql`${SELECT} WHERE connector_id = ${connectorId} AND id = ${skillId} ${lock ? sql`FOR UPDATE` : sql``}`,
  );
  const row = rows[0];
  return row ? toRow(row) : undefined;
}

/**
 * The manifest a Site admin can review now: a new skill's own pin, or the live entry of a
 * changed approved one (MS-3: its approved version keeps serving meanwhile). None otherwise.
 */
export function reviewablePin(row: SkillRow): ConnectorSkillPin | undefined {
  if (row.state === "proposed" && row.manifestHash !== null) {
    return {
      uri: row.uri,
      name: row.name,
      frontmatter: row.frontmatter,
      manifest: row.manifest,
      manifestHash: row.manifestHash,
    };
  }
  if (row.state !== "drifted") return undefined;
  const live = parseProposedConnectorSkill(row.proposed);
  if (live === undefined || "declined" in live) return undefined;
  return {
    uri: row.uri,
    name: live.name,
    frontmatter: live.frontmatter,
    manifest: live.manifest,
    manifestHash: live.manifest_hash,
  };
}

/** The approved pin of a skill that has a Catalog version (approved, drifted or rejected). */
export function approvedHash(row: SkillRow): string | null {
  return row.approvedVersionId === null ? null : row.manifestHash;
}

export interface ReviewRow {
  readonly id: string;
  readonly manifestHash: string;
  readonly files: readonly ConnectorSkillReviewFile[];
  readonly packageHash: string;
  readonly packageStorageKey: string;
  readonly packageSizeBytes: number;
  readonly scan: Record<string, unknown> | null;
  readonly verdict: "pass" | "caution" | "block" | null;
  readonly fetchedAt: Date;
  readonly fetchedBy: string | null;
}

type RawReview = {
  id: string;
  manifest_hash: string;
  files: unknown;
  package_hash: string;
  package_storage_key: string;
  package_size_bytes: number;
  scan: Record<string, unknown> | null;
  verdict: "pass" | "caution" | "block" | null;
  fetched_at: Date | string;
  fetched_by: string | null;
};

const filesOf = (value: unknown): ConnectorSkillReviewFile[] =>
  Array.isArray(value)
    ? value.flatMap((f: unknown) => {
        const parsed = connectorSkillReviewFileSchema.safeParse(f);
        return parsed.success ? [parsed.data] : [];
      })
    : [];

/** The review of one manifest of a skill, if it was opened. */
export async function reviewRow(
  db: Db,
  skillId: string,
  manifestHash: string,
): Promise<ReviewRow | undefined> {
  const { rows } = await db.execute<RawReview>(sql`
    SELECT id, manifest_hash, files, package_hash, package_storage_key, package_size_bytes, scan,
           verdict::text AS verdict, fetched_at, fetched_by
      FROM connector_skill_reviews
     WHERE connector_skill_id = ${skillId} AND manifest_hash = ${manifestHash}`);
  const r = rows[0];
  if (!r) return undefined;
  return {
    id: r.id,
    manifestHash: r.manifest_hash,
    files: filesOf(r.files),
    packageHash: r.package_hash,
    packageStorageKey: r.package_storage_key,
    packageSizeBytes: r.package_size_bytes,
    scan: r.scan,
    verdict: r.verdict,
    fetchedAt: new Date(r.fetched_at),
    fetchedBy: r.fetched_by,
  };
}

export type ConnectorRef = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
};

/** The connector, unless removed. */
export async function connectorRef(db: Db, connectorId: string): Promise<ConnectorRef | undefined> {
  const { rows } = await db.execute<ConnectorRef>(sql`
    SELECT id, name, url FROM connectors WHERE id = ${connectorId} AND deleted_at IS NULL`);
  return rows[0];
}

export interface ApprovedVersion {
  readonly versionId: string;
  readonly skillId: string;
  readonly kaijuName: string;
  readonly semver: string;
}

/** The Catalog version a skill's approval made (and its Catalog skill's name). */
export async function approvedVersion(
  db: Db,
  versionId: string | null,
): Promise<ApprovedVersion | undefined> {
  if (versionId === null) return undefined;
  const { rows } = await db.execute<{
    id: string;
    skill_id: string;
    name: string;
    semver: string;
  }>(sql`
    SELECT v.id, v.skill_id, s.name, v.semver
      FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
     WHERE v.id = ${versionId}`);
  const r = rows[0];
  return r
    ? { versionId: r.id, skillId: r.skill_id, kaijuName: r.name, semver: r.semver }
    : undefined;
}
