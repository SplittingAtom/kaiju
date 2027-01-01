import { eq, skillRepoEntries, skillRepos, sql, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type {
  RepoSkillFinding,
  SkillRepoUpdateOutcome,
  SkillRepoUpdateResult,
} from "@kaiju/protocol";
import type { Logger } from "pino";
import { recordAudit } from "../../audit/record.js";
import type { BlobStore } from "../../retention/blobs.js";
import { IntegrityError } from "../blob-read.js";
import { blockedAmong } from "../blocklist.js";
import type { KaijuPackage } from "../kaiju-packages.js";
import { publishKaijuPackage, type KaijuSeedResult } from "../kaiju-seed.js";
import {
  diffOneFile,
  diffPackages,
  rawFile,
  type FileDiff,
  type PackageDiff,
  type RawFile,
} from "../registry/review-diff.js";
import { readPackage } from "../registry/review-diff.js";
import { newestSemver, storedOf, storedVersion, versionRows } from "../site-edit/catalog-view.js";
import { sha256Hex } from "../storage.js";
import { offeredEntry, readOffered, type OfferedRef } from "./offered.js";

/**
 * Update (KOBE-1189): a Site admin brings skills of the Site Skills Repo into the Catalog. What is
 * published is the package the last check kept and the admin was shown, named by its hash: a newer
 * commit, or a check that ran in between, never changes it. From there on a skill is published
 * exactly as one the server image ships: scanned again, versions only rise, a new one is a Site
 * default, and the Default sync carries a version of the same major to the Workspaces with their
 * opt-outs and blocks. Nothing here runs by itself.
 */
export interface UpdateDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
}

export interface UpdateItem {
  readonly id: string;
  /** The package the admin was shown. */
  readonly packageHash: string;
}

const SAYS: Record<SkillRepoUpdateOutcome, string> = {
  updated: "Published in the Catalog.",
  already_there: "The Catalog already has this version.",
  changed: "The repository changed since you looked. Look at it again, then update.",
  edited_here: "This Site edited the skill, so it stays as it is. Reset it to Kaiju to update it.",
  name_taken: "Another skill in the Catalog has this name.",
  blocked: "Kaiju's scanner blocks it.",
  blocklisted: "Its files are on this Site's blocklist.",
  refused: "Its version is not above the one in the Catalog.",
  failed: "It could not be published. The server log says why.",
};

/** Thrown inside the publishing transaction to undo it: the entry is no longer the one shown. */
class EntryChanged extends Error {}
class Blocklisted extends Error {}

const OUTCOMES: Partial<Record<KaijuSeedResult["action"], SkillRepoUpdateOutcome>> = {
  created: "updated",
  published: "updated",
  unchanged: "already_there",
  skipped_detached: "edited_here",
  skipped_name_taken: "name_taken",
};

const outcomeOf = (r: KaijuSeedResult): SkillRepoUpdateOutcome =>
  r.reason === "scan_block" ? "blocked" : (OUTCOMES[r.action] ?? "refused");

async function markUnchanged(tx: KaijuTx | KaijuDb, e: OfferedRef): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    UPDATE skill_repo_entries SET state = 'unchanged', updated_at = now()
     WHERE id = ${e.entryId} AND package_hash = ${e.packageHash} AND state IN ('new', 'newer')
    RETURNING id`);
  return rows.length > 0;
}

/**
 * Publishes the package read from `e` with {@link readOffered}, and records where it came from.
 * Throws, with nothing published, when its files are blocklisted or a check replaced the entry.
 */
export async function publishOffered(
  deps: UpdateDeps,
  e: OfferedRef,
  p: KaijuPackage,
): Promise<KaijuSeedResult> {
  const result = await publishKaijuPackage(deps, p, {
    source: { url: e.repo.url, commit: e.commit },
    async onPublished(tx, published) {
      if ((await blockedAmong(tx, [sha256Hex(p.bundle.zip), e.packageHash])).length > 0)
        throw new Blocklisted();
      if (!(await markUnchanged(tx, e))) throw new EntryChanged();
      await recordAudit(tx, {
        action: "skill.repo.skill_updated",
        target: {
          repoId: e.repo.id,
          skillId: published.skillId,
          name: e.name,
          semver: e.semver,
          commit: e.commit,
          packageHash: e.packageHash,
          created: published.created,
        },
      });
    },
  });
  if (result.action === "unchanged") await markUnchanged(deps.db, e);
  return result;
}

export type UpdateResult =
  | { readonly ok: true; readonly results: readonly SkillRepoUpdateResult[] }
  | { readonly ok: false; readonly code: "not_found" | "not_site" | "off" };

/** Publishes each item on its own: one that is refused or fails does not hold back the others. */
export async function updateFromRepo(
  deps: UpdateDeps,
  repoId: string,
  items: readonly UpdateItem[],
): Promise<UpdateResult> {
  const [repo] = await deps.db.select().from(skillRepos).where(eq(skillRepos.id, repoId));
  if (!repo) return { ok: false, code: "not_found" };
  // A topic repository's skills are approved one by one (KOBE-1192), never published from here.
  if (repo.kind !== "site") return { ok: false, code: "not_site" };
  if (!repo.enabled) return { ok: false, code: "off" };
  const results: SkillRepoUpdateResult[] = [];
  for (const item of items) {
    const shown = await offeredEntry(deps.db, repoId, item);
    const outcome = shown ? await outcomeFor(deps, shown) : "changed";
    results.push({
      id: item.id,
      name: shown?.name ?? null,
      semver: shown?.semver ?? null,
      outcome,
      message: SAYS[outcome],
    });
  }
  return { ok: true, results };
}

async function outcomeFor(deps: UpdateDeps, e: OfferedRef): Promise<SkillRepoUpdateOutcome> {
  try {
    const p = await readOffered(deps.blobs, e);
    return p ? outcomeOf(await publishOffered(deps, e, p)) : "changed";
  } catch (err) {
    if (err instanceof EntryChanged) return "changed";
    if (err instanceof Blocklisted) return "blocklisted";
    deps.log.error({ err, name: e.name }, "skills repo: an update could not be published");
    return "failed";
  }
}

// --- What an admin looks at before pressing Update ------------------------------------------

export interface RepoSkillDiff extends PackageDiff {
  /** The Catalog version it is set against; null for a skill the Catalog lacks. */
  readonly against: { readonly id: string; readonly semver: string } | null;
  /** The commit the files are from, and what the scanner flagged in them. */
  readonly commit: string;
  readonly findings: readonly RepoSkillFinding[];
}

interface Packages {
  readonly commit: string;
  readonly findings: readonly RepoSkillFinding[];
  readonly against: RepoSkillDiff["against"];
  readonly before: Uint8Array | null;
  readonly after: Uint8Array;
}

/** The stored scan document's findings (written by `scanDocument`), without excerpts. */
function findingsOf(scan: Record<string, unknown> | null): RepoSkillFinding[] {
  const list = Array.isArray(scan?.findings) ? (scan.findings as RepoSkillFinding[]) : [];
  return list.map(({ severity, category, rule, file, line }) => ({
    severity,
    category,
    rule,
    file,
    line,
  }));
}

async function packagesOf(
  deps: Pick<UpdateDeps, "db" | "blobs">,
  repoId: string,
  entryId: string,
): Promise<Packages | "not_found" | "not_stored"> {
  const [e] = await deps.db.select().from(skillRepoEntries).where(eq(skillRepoEntries.id, entryId));
  if (e?.repoId !== repoId || e.packageStorageKey === null || e.packageHash === null)
    return "not_found";
  try {
    const after = await readPackage(deps.blobs, {
      packageHash: e.packageHash,
      packageStorageKey: e.packageStorageKey,
      runtimeHash: "",
      runtimeStorageKey: null,
      runtimeSizeBytes: null,
    });
    if (!after) return "not_stored";
    const skillId = await catalogSkillOf(deps.db, e.repoId, entryId, e.name);
    const versions = skillId === null ? [] : await versionRows(deps.db, skillId);
    const newest = newestSemver(versions.filter((v) => v.state === "approved"));
    const against = versions.find((v) => v.semver === newest && v.state === "approved");
    const shown = { commit: e.commit, findings: findingsOf(e.scan), after };
    if (skillId === null || !against) return { ...shown, against: null, before: null };
    const stored = await storedVersion(deps.db, skillId, against.id);
    const before = stored ? await readPackage(deps.blobs, storedOf(stored)) : null;
    if (!before) return "not_stored";
    return { ...shown, against: { id: against.id, semver: against.semver }, before };
  } catch (err) {
    if (err instanceof IntegrityError) return "not_stored";
    throw err;
  }
}

/** The Catalog skill an entry would update: Kaiju's own by name, or the one it is bound to. */
async function catalogSkillOf(
  db: KaijuDb,
  repoId: string,
  entryId: string,
  name: string,
): Promise<string | null> {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT s.id FROM registry_skills s, skill_repos r, skill_repo_entries e
     WHERE r.id = ${repoId} AND e.id = ${entryId}
       AND (s.id = e.skill_id OR (r.kind = 'site' AND s.publisher = 'kaiju' AND s.name = ${name}))`);
  return rows[0]?.id ?? null;
}

type Refusal = "not_found" | "not_stored";

/** The kept package against the Catalog's newest version; one file alone with `path`. */
export async function repoSkillDiff(
  deps: Pick<UpdateDeps, "db" | "blobs">,
  repoId: string,
  entryId: string,
  path?: string,
): Promise<RepoSkillDiff | FileDiff | Refusal> {
  const p = await packagesOf(deps, repoId, entryId);
  if (typeof p === "string") return p;
  if (path !== undefined) return diffOneFile(p.before, p.after, path) ?? "not_found";
  const { against, commit, findings } = p;
  return { against, commit, findings, ...diffPackages(p.before, p.after) };
}

/** One whole file of the kept package, as the review screen shows it. */
export async function repoSkillFile(
  deps: Pick<UpdateDeps, "db" | "blobs">,
  repoId: string,
  entryId: string,
  path: string,
): Promise<RawFile | Refusal> {
  const p = await packagesOf(deps, repoId, entryId);
  return typeof p === "string" ? p : (rawFile(p.after, path) ?? "not_found");
}
