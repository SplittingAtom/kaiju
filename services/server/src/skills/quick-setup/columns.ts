import { storedVerdict } from "@kaiju/skill-scanner";
import { sql, withQuickSetupTeam, type KaijuDb, type KaijuTx, type StoredFinding } from "@kaiju/db";
import type { AccessMode, Tile, Verdict } from "./types.js";

/**
 * The three columns of the QuickSetup grid (KOBE-993): the Catalog, one Workspace (read through
 * `withQuickSetupTeam`, so only while Setup mode is on, and only its skills and installs) and the
 * Site admin's own personal skills. `hasManifest` of a Workspace or personal tile is a hint (the
 * newest version keeps a package beside its runtime zip); the preview reads the package.
 */

/** How many tiles a column shows at most. */
export const COLUMN_LIMIT = 500;

type Findings = { findings: StoredFinding[] | null; skipped: string[] | null; unscanned?: boolean };

function verdictOf(r: Findings): Verdict | null {
  if (r.unscanned || r.findings === null || r.skipped === null) return null;
  return storedVerdict({ findings: r.findings, skipped: r.skipped });
}

const scanVerdict = (v: unknown): Verdict | null =>
  v === "pass" || v === "caution" || v === "block" ? v : null;

export async function catalogTiles(db: KaijuDb | KaijuTx): Promise<Tile[]> {
  const res = await db.execute<{
    id: string;
    name: string;
    summary: string;
    status: string;
    semver: string | null;
    verdict: string | null;
  }>(sql`
    SELECT s.id, s.name, s.summary, s.status::text AS status, v.semver, v.verdict::text AS verdict
      FROM registry_skills s
      LEFT JOIN LATERAL (
        SELECT semver, verdict FROM registry_versions
         WHERE skill_id = s.id AND state = 'approved' AND suspended_at IS NULL
         ORDER BY seq DESC LIMIT 1) v ON true
     WHERE s.status <> 'archived'
     ORDER BY s.name LIMIT ${COLUMN_LIMIT}`);
  return res.rows.map((r) => ({
    ref: { kind: "catalog", skillId: r.id },
    name: r.name,
    description: r.summary,
    semver: r.semver,
    verdict: scanVerdict(r.verdict),
    access: null,
    pinMode: null,
    hasManifest: true,
    state: r.status === "deprecated" ? "deprecated" : "active",
  }));
}

export async function mineTiles(db: KaijuDb | KaijuTx, userId: string): Promise<Tile[]> {
  const res = await db.execute<{
    id: string;
    slug: string;
    description: string;
    semver: string | null;
    packaged: boolean;
    findings: StoredFinding[] | null;
    skipped: string[] | null;
  }>(sql`
    SELECT s.id, s.slug, s.description, v.semver, v.package_storage_key IS NOT NULL AS packaged,
           sc.findings, sc.skipped
      FROM personal_skills s
      JOIN personal_skill_versions v ON v.skill_id = s.id AND v.version = s.latest_version
      LEFT JOIN personal_skill_scans sc ON sc.skill_id = s.id AND sc.version = s.latest_version
     WHERE s.owner_user_id = ${userId}
     ORDER BY s.slug LIMIT ${COLUMN_LIMIT}`);
  return res.rows.map((r) => ({
    ref: { kind: "personal", skillId: r.id },
    name: r.slug,
    description: r.description,
    semver: r.semver,
    verdict: verdictOf(r),
    access: null,
    pinMode: null,
    hasManifest: r.packaged,
    state: null,
  }));
}

async function ownTiles(tx: KaijuTx, teamId: string): Promise<Tile[]> {
  const res = await tx.execute<{
    id: string;
    slug: string;
    description: string;
    access: AccessMode;
    semver: string | null;
    packaged: boolean;
    findings: StoredFinding[] | null;
    skipped: string[] | null;
    unscanned: boolean | null;
    approved: boolean;
  }>(sql`
    SELECT s.id, s.slug, s.description,
           CASE WHEN s.offer_to_all AND s.access = 'available' THEN 'default_on'
                ELSE s.access::text END AS access,
           v.semver, v.package_storage_key IS NOT NULL AS packaged,
           r.findings, r.skipped, r.unscanned,
           EXISTS (SELECT 1 FROM team_skill_reviews a
                    WHERE a.team_id = s.team_id AND a.skill_id = s.id AND a.scope = 'team'
                      AND a.status = 'approved' AND a.suspended_at IS NULL) AS approved
      FROM team_skills s
      JOIN team_skill_versions v
        ON v.team_id = s.team_id AND v.skill_id = s.id AND v.version = s.latest_version
      LEFT JOIN team_skill_reviews r
        ON r.team_id = s.team_id AND r.skill_id = s.id AND r.version = s.latest_version
       AND r.scope = 'team'
     WHERE s.team_id = ${teamId} AND s.archived_at IS NULL
     ORDER BY s.slug LIMIT ${COLUMN_LIMIT}`);
  return res.rows.map((r) => ({
    ref: { kind: "team_skill", skillId: r.id },
    name: r.slug,
    description: r.description,
    semver: r.semver,
    verdict: verdictOf({ ...r, unscanned: r.unscanned === true }),
    access: r.access,
    pinMode: null,
    hasManifest: r.packaged,
    state: r.approved ? "active" : "pending_review",
  }));
}

async function installedSkillTiles(tx: KaijuTx, teamId: string): Promise<Tile[]> {
  const res = await tx.execute<{
    skill_id: string;
    name: string;
    summary: string;
    status: string;
    semver: string;
    verdict: string;
    access: AccessMode;
    pin_mode: "pinned" | "within_major" | "latest";
  }>(sql`
    SELECT i.skill_id, s.name, s.summary, s.status::text AS status, v.semver,
           v.verdict::text AS verdict, i.access::text AS access, i.pin_mode::text AS pin_mode
      FROM team_skill_installs i
      JOIN registry_skills s ON s.id = i.skill_id
      JOIN registry_versions v ON v.id = i.version_id
     WHERE i.team_id = ${teamId}
     ORDER BY s.name LIMIT ${COLUMN_LIMIT}`);
  return res.rows.map((r) => ({
    ref: { kind: "team_install", skillId: r.skill_id },
    name: r.name,
    description: r.summary,
    semver: r.semver,
    verdict: scanVerdict(r.verdict),
    access: r.access,
    pinMode: r.pin_mode,
    hasManifest: true,
    state: r.status === "deprecated" ? "deprecated" : "active",
  }));
}

/** The Workspace column: its own skills and its catalog installs, by name (Setup mode only). */
export function teamTiles(db: KaijuDb, teamId: string): Promise<Tile[]> {
  return withQuickSetupTeam(db, teamId, "quick setup columns", async (tx, team) => {
    const tiles = [...(await ownTiles(tx, team.id)), ...(await installedSkillTiles(tx, team.id))];
    return tiles.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  });
}
