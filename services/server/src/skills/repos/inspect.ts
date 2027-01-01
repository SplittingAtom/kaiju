import { parse as parseYaml } from "yaml";
import {
  canonicalZip,
  KAIJU_SKILL_LEVEL,
  MANIFEST_MAX_BYTES,
  MANIFEST_YAML_OPTIONS,
  manifestPathIn,
  SKILL_NAME_PATTERN,
  type KaijuSkillManifest,
  type SkillRepoEntryState,
  type SkillRepoProblem,
} from "@kaiju/protocol";
import {
  and,
  eq,
  SKILL_REPO_NAME_MAX,
  SKILL_REPO_TEXT_MAX,
  skillRepoRejections,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import type { BlobStore } from "../../retention/blobs.js";
import { neededSkillLevel, skillLevelMessage, validateZipBundle } from "../bundle.js";
import { ImportError } from "../import/fetch.js";
import { ensureObject, scanDocument } from "../kaiju-seed.js";
import { STORED_PACKAGE_LIMITS } from "../limits.js";
import { isKaijuOwnedName } from "../registry/names.js";
import { scanCanonicalZip } from "../review.js";
import { scanIncomplete } from "../scan-pool.js";
import { compareSemver } from "../semver.js";
import { compare, type CatalogSide, type HeldVersion } from "./compare.js";
import type { OpenSkillsRepo } from "./read.js";
import type { SkillRepoRow } from "./store.js";

/**
 * What one skill of a Skills Repo is to this Site (KOBE-1188): held to the rules of an upload, set
 * against the Catalog, and, when it could be brought in, scanned and stored under its hash. Nothing
 * here changes the Catalog.
 */
export interface InspectedSkill {
  readonly name: string;
  readonly state: SkillRepoEntryState;
  readonly problem: { readonly code: SkillRepoProblem; readonly message: string } | null;
  readonly semver: string | null;
  readonly packageHash: string | null;
  readonly manifest: KaijuSkillManifest | null;
  readonly stored: { readonly key: string; readonly size: number } | null;
  readonly scan: ReturnType<typeof scanDocument> | null;
}

/** Repository text as it may be stored and shown: printable, and cut to `max`. */
export function plain(text: string, max: number): string {
  const safe = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
  return safe.length <= max ? safe : `${safe.slice(0, max - 1)}…`;
}

const refused = (
  name: string,
  code: SkillRepoProblem,
  message: string,
  more: Partial<InspectedSkill> = {},
): InspectedSkill => ({
  name: plain(name, SKILL_REPO_NAME_MAX),
  state: code === "needs_skill_level" ? "held_back" : "invalid",
  semver: null,
  packageHash: null,
  manifest: null,
  stored: null,
  scan: null,
  ...more,
  problem: { code, message: plain(message, SKILL_REPO_TEXT_MAX) },
});

/**
 * The manifest before any other rule: a skill made for a later Kaiju may hold keys this one does not
 * know, and is held back for its level, not called broken.
 */
function levelAndVersion(files: ReadonlyMap<string, Uint8Array>): {
  level: number;
  semver: string | null;
} {
  const at = manifestPathIn(files);
  const bytes = at === null ? undefined : files.get(at);
  if (!bytes || bytes.length > MANIFEST_MAX_BYTES) return { level: 1, semver: null };
  try {
    const value: unknown = parseYaml(new TextDecoder().decode(bytes), MANIFEST_YAML_OPTIONS);
    const version = (value as { version?: unknown } | null)?.version;
    return {
      level: neededSkillLevel(value),
      semver: typeof version === "string" ? plain(version, 32) : null,
    };
  } catch {
    return { level: 1, semver: null };
  }
}

/** What the Catalog has under `name` for this repository. */
export async function catalogSide(
  db: KaijuDb,
  repo: Pick<SkillRepoRow, "id" | "kind" | "tagId" | "activeAt">,
  name: string,
): Promise<CatalogSide> {
  const site = repo.kind === "site";
  // Until the repository decides its tag, a tagged skill of that name is the one that would follow
  // it (KOBE-1191, `touchedSkills` in topic.ts); after that only what came from it is.
  const wouldFollow =
    repo.tagId === null || repo.activeAt !== null
      ? sql`false`
      : sql`(s.publisher = 'maintainer'
          AND EXISTS (SELECT 1 FROM registry_skill_tags t
                       WHERE t.skill_id = s.id AND t.tag_id = ${repo.tagId})
          AND NOT EXISTS (SELECT 1 FROM skill_repo_entries o WHERE o.skill_id = s.id))`;
  const { rows } = await db.execute<{ id: string; ours: boolean }>(sql`
    SELECT s.id, CASE WHEN ${site} THEN s.publisher = 'kaiju' ELSE EXISTS (
             SELECT 1 FROM skill_repo_entries e WHERE e.repo_id = ${repo.id} AND e.skill_id = s.id) OR ${wouldFollow}
           END AS ours
      FROM registry_skills s WHERE s.name = ${name}`);
  const skill = rows[0];
  if (!skill) {
    // Kaiju's names are Kaiju's also where the Catalog lacks the skill.
    if (!site && (await isKaijuOwnedName(db, name))) return { kind: "taken", reserved: true };
    return { kind: "free" };
  }
  if (!skill.ours) return { kind: "taken" };
  // A Site's own edits of a Kaiju skill (KOBE-495) are not versions the repository gave.
  const versions = await db.execute<{ semver: string; package_hash: string }>(sql`
    SELECT semver, package_hash FROM registry_versions
     WHERE skill_id = ${skill.id} AND (NOT ${site} OR publisher = 'kaiju')`);
  const held: HeldVersion[] = versions.rows.map((v) => ({
    semver: v.semver,
    packageHash: v.package_hash,
  }));
  return { kind: "ours", versions: held };
}

/** A Site admin rejected this version, or a higher one (KOBE-1192). */
async function isRejected(
  db: KaijuDb,
  repoId: string,
  name: string,
  semver: string,
): Promise<boolean> {
  const [row] = await db
    .select({ semver: skillRepoRejections.semver })
    .from(skillRepoRejections)
    .where(and(eq(skillRepoRejections.repoId, repoId), eq(skillRepoRejections.name, name)));
  return row !== undefined && compareSemver(semver, row.semver) <= 0;
}

export async function inspectSkill(
  deps: { readonly db: KaijuDb; readonly blobs: BlobStore },
  repo: SkillRepoRow,
  opened: OpenSkillsRepo,
  name: string,
): Promise<InspectedSkill> {
  if (!SKILL_NAME_PATTERN.test(name))
    return refused(
      name,
      "package_rules",
      "The directory's name is not a skill name: lowercase letters, digits and hyphens.",
    );
  let files: Map<string, Uint8Array>;
  try {
    files = await opened.files(name);
  } catch (err) {
    if (err instanceof ImportError) return refused(name, "package_rules", err.message);
    throw err;
  }
  const { level, semver } = levelAndVersion(files);
  if (level > KAIJU_SKILL_LEVEL)
    return refused(
      name,
      "needs_skill_level",
      `This version can't be used here: ${skillLevelMessage(level)}`,
      {
        semver,
      },
    );
  const checked = validateZipBundle(canonicalZip(files), STORED_PACKAGE_LIMITS);
  if (!checked.ok) return refused(name, "package_rules", checked.error.message, { semver });
  const bundle = checked.value;
  if (bundle.name !== name)
    return refused(
      name,
      "package_rules",
      `SKILL.md names ${bundle.name}; it must be the directory's name, ${name}.`,
      { semver },
    );
  const { manifest, packageHash } = bundle;
  if (!manifest)
    return refused(name, "package_rules", "It has no kaiju.skill.yaml, so it has no version.");
  const known = { semver: manifest.version, packageHash, manifest };
  const verdict = compare(name, known, await catalogSide(deps.db, repo, name));
  if (verdict.state !== "new" && verdict.state !== "newer")
    return {
      name,
      state: verdict.state,
      problem: verdict.problem ?? null,
      ...known,
      stored: null,
      scan: null,
    };
  const zip = bundle.packageZip ?? bundle.zip;
  const result = await scanCanonicalZip(zip);
  // Nobody judged it: neither offered nor called blocked; the next check scans it again.
  if (scanIncomplete(result))
    return refused(
      name,
      "scan_block",
      "The scan did not finish, so it can't be used yet. The next check tries again.",
      known,
    );
  const scan = scanDocument(result);
  if (scan.verdict === "block")
    return refused(
      name,
      "scan_block",
      `Kaiju's scanner blocks it: ${[...new Set(scan.findings.map((f) => f.rule))].join(", ")}.`,
      { ...known, scan },
    );
  const key = await ensureObject(deps.blobs, zip, packageHash);
  return {
    name,
    state: (await isRejected(deps.db, repo.id, name, manifest.version))
      ? "rejected"
      : verdict.state,
    problem: null,
    ...known,
    stored: { key, size: zip.length },
    scan,
  };
}
