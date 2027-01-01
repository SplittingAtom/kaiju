import { eq, skillRepoRejections, skillRepos, sql, type KaijuTx } from "@kaiju/db";
import type { ReviewRepoSkill } from "@kaiju/protocol";
import type { ScanResult } from "@kaiju/skill-scanner";
import { recordAudit } from "../../audit/record.js";
import { blockedAmong } from "../blocklist.js";
import { lockDefaultSet } from "../default-target.js";
import { isKaijuOwnedName } from "../registry/names.js";
import { scanCanonicalZip } from "../review.js";
import { ScanBusyError } from "../scan-pool.js";
import { compareSemver } from "../semver.js";
import { newestSemver, versionRows } from "../site-edit/catalog-view.js";
import { asSiteAdmin, lockedSkill, type SiteDraftFailure } from "../site-edit/site-drafts.js";
import {
  applyDefault,
  insertSiteVersion,
  PUBLISHED_STATES,
  siteProvenance,
  storeBundle,
  type Previous,
} from "../site-edit/site-publish.js";
import { sha256Hex } from "../storage.js";
import { offeredEntry, readOffered, type OfferedRef } from "./offered.js";
import { decidesTag, syncTopicTag } from "./topic.js";
import type { UpdateDeps } from "./update.js";

/**
 * Approval of a topic repository's skills (KOBE-1192): a Site admin looked at one package at one
 * commit and publishes exactly that, as a version with publisher `site` and the admin as its
 * submitter, as a Site admin's own versions are. A new skill gets the repository's tag and is
 * installed nowhere; an update reaches each install by its own update choice. Nothing else brings a
 * topic repository's files into the Catalog.
 */
export type ReviewRefusal =
  | "not_found"
  | "forbidden"
  /** The repository doesn't decide its tag yet. */
  | "not_active"
  /** Another commit, other files, or already decided. */
  | "changed"
  | "name_taken"
  | "not_newer"
  | "retired"
  | "blocked"
  | "blocklisted"
  | "scan_busy"
  | "not_stored";

export type ReviewResult =
  { readonly ok: true; readonly skillId: string | null } | { ok: false; code: ReviewRefusal };

/** Thrown to undo the transaction. */
class Refuse extends Error {
  constructor(readonly code: ReviewRefusal) {
    super(code);
  }
}

const refused = (code: ReviewRefusal): ReviewResult => ({ ok: false, code });

const fromDraft = (f: SiteDraftFailure): ReviewRefusal =>
  f.error === "forbidden" || f.error === "retired" || f.error === "not_found"
    ? f.error
    : "name_taken";

/** The entry still offers what the admin saw; its repository, locked. */
async function lockedEntry(tx: KaijuTx, e: OfferedRef) {
  const [repo] = await tx
    .select()
    .from(skillRepos)
    .where(eq(skillRepos.id, e.repo.id))
    .for("update");
  if (!repo) throw new Refuse("changed");
  if (!decidesTag(repo)) throw new Refuse("not_active");
  const { rows } = await tx.execute<{ skill_id: string | null }>(sql`
    SELECT skill_id FROM skill_repo_entries
     WHERE id = ${e.entryId} AND commit = ${e.commit} AND package_hash = ${e.packageHash}
       AND state IN ('new', 'newer', 'rejected')
     FOR UPDATE`);
  const entry = rows[0];
  if (!entry) throw new Refuse("changed");
  return { repo, skillId: entry.skill_id };
}

/** The Catalog skill the package is a version of, made when the Catalog has none. */
async function skillFor(
  tx: KaijuTx,
  e: OfferedRef,
  bound: string | null,
  summary: string,
): Promise<{ id: string; created: boolean }> {
  if (bound !== null) {
    await lockedSkill(tx, bound);
    return { id: bound, created: false };
  }
  if (await isKaijuOwnedName(tx, e.name)) throw new Refuse("name_taken");
  const { rows } = await tx.execute<{ id: string }>(sql`
    INSERT INTO registry_skills (name, summary, publisher) VALUES (${e.name}, ${summary}, 'maintainer')
    ON CONFLICT (name) DO NOTHING RETURNING id`);
  if (!rows[0]) throw new Refuse("name_taken");
  return { id: rows[0].id, created: true };
}

async function publish(
  tx: KaijuTx,
  e: OfferedRef,
  p: NonNullable<Awaited<ReturnType<typeof readOffered>>>,
  scan: ScanResult,
  stored: Awaited<ReturnType<typeof storeBundle>>,
  userId: string,
): Promise<string> {
  await lockDefaultSet(tx, "exclusive");
  const { repo, skillId } = await lockedEntry(tx, e);
  const runtimeHash = sha256Hex(p.bundle.zip);
  if ((await blockedAmong(tx, [runtimeHash, e.packageHash])).length > 0)
    throw new Refuse("blocklisted");
  const skill = await skillFor(tx, e, skillId, p.manifest.summary.slice(0, 280));
  const versions = await versionRows(tx, skill.id);
  const top = newestSemver(versions);
  if (top !== null && compareSemver(e.semver, top) <= 0) throw new Refuse("not_newer");
  const last = versions.find((v) => PUBLISHED_STATES.includes(v.state));
  const previous: Previous | null = last
    ? { id: last.id, semver: last.semver, publisher: last.publisher }
    : null;
  const at = new Date();
  const versionId = await insertSiteVersion(tx, {
    skillId: skill.id,
    semver: e.semver,
    seq: versions.reduce((n, v) => Math.max(n, v.seq), 0) + 1,
    bundle: p.bundle,
    stored,
    provenance: siteProvenance(e.name, e.semver, p.bundle, scan, { userId, at }, previous, null),
    scan,
    userId,
    at,
    skillsRepo: { url: e.repo.url, commit: e.commit },
  });
  await tx.execute(sql`
    UPDATE skill_repo_entries SET state = 'unchanged', skill_id = ${skill.id}, updated_at = now()
     WHERE id = ${e.entryId}`);
  await tx.execute(sql`
    DELETE FROM skill_repo_rejections WHERE repo_id = ${e.repo.id} AND name = ${e.name}`);
  await applyDefault(tx, skill.id, { id: versionId, semver: e.semver }, userId);
  await recordAudit(tx, {
    action: "registry.version_published",
    target: {
      registryVersionId: versionId,
      skillId: skill.id,
      name: e.name,
      semver: e.semver,
      publisher: "site",
      publishedBy: userId,
      verdict: scan.verdict === "caution" ? "caution" : "pass",
      runtimeHash,
      previousPublisher: (previous?.publisher ?? null) as "kaiju" | "maintainer" | "site" | null,
      previousSemver: previous?.semver ?? null,
    },
  });
  await recordAudit(tx, {
    action: "skill.repo.skill_approved",
    target: {
      repoId: e.repo.id,
      skillId: skill.id,
      name: e.name,
      semver: e.semver,
      commit: e.commit,
      packageHash: e.packageHash,
      created: skill.created,
    },
  });
  await syncTopicTag(tx, repo, "person");
  return skill.id;
}

/** What the admin was shown, while the repository still offers it. */
async function shownEntry(
  deps: Pick<UpdateDeps, "db">,
  repoId: string,
  entryId: string,
  seen: ReviewRepoSkill,
): Promise<OfferedRef | "changed" | "not_found"> {
  const [repo] = await deps.db.select().from(skillRepos).where(eq(skillRepos.id, repoId));
  if (repo?.kind !== "topic") return "not_found";
  const e = await offeredEntry(deps.db, repoId, { id: entryId, packageHash: seen.packageHash });
  return e?.commit === seen.commit ? e : "changed";
}

export async function approveRepoSkill(
  deps: UpdateDeps,
  repoId: string,
  entryId: string,
  seen: ReviewRepoSkill,
  userId: string,
): Promise<ReviewResult> {
  const e = await shownEntry(deps, repoId, entryId, seen);
  if (typeof e === "string") return refused(e);
  const p = await readOffered(deps.blobs, e);
  if (!p) return refused("not_stored");
  try {
    // The rules may have changed since the check scanned it.
    const scan = await scanCanonicalZip(p.zip, { owner: userId });
    if (scan.verdict === "block") return refused("blocked");
    const stored = await storeBundle(deps.blobs, p.bundle);
    const r = await asSiteAdmin(deps.db, userId, async (tx) => ({
      skillId: await publish(tx, e, p, scan, stored, userId),
    }));
    return r.ok ? { ok: true, skillId: r.skillId } : refused(fromDraft(r));
  } catch (err) {
    if (err instanceof Refuse) return refused(err.code);
    if (err instanceof ScanBusyError) return refused("scan_busy");
    throw err;
  }
}

/** Not wanted: this version and lower ones are not offered again, a higher one is. */
export async function rejectRepoSkill(
  deps: Pick<UpdateDeps, "db">,
  repoId: string,
  entryId: string,
  seen: ReviewRepoSkill,
  userId: string,
): Promise<ReviewResult> {
  const e = await shownEntry(deps, repoId, entryId, seen);
  if (typeof e === "string") return refused(e);
  try {
    const r = await asSiteAdmin(deps.db, userId, async (tx) => {
      const { skillId } = await lockedEntry(tx, e);
      const values = { semver: e.semver, rejectedBy: userId, rejectedAt: new Date() };
      await tx
        .insert(skillRepoRejections)
        .values({ repoId, name: e.name, ...values })
        .onConflictDoUpdate({
          target: [skillRepoRejections.repoId, skillRepoRejections.name],
          set: values,
        });
      await tx.execute(sql`
        UPDATE skill_repo_entries SET state = 'rejected', updated_at = now() WHERE id = ${e.entryId}`);
      await recordAudit(tx, {
        action: "skill.repo.skill_rejected",
        target: {
          repoId,
          name: e.name,
          semver: e.semver,
          commit: e.commit,
          packageHash: e.packageHash,
        },
      });
      return { skillId };
    });
    return r.ok ? { ok: true, skillId: r.skillId } : refused(fromDraft(r));
  } catch (err) {
    if (err instanceof Refuse) return refused(err.code);
    throw err;
  }
}
