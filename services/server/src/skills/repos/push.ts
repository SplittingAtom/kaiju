import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Errors } from "isomorphic-git";
import { eq, skillRepos, sql, type KaijuDb } from "@kaiju/db";
import { logger } from "../../logger.js";
import type { BlobStore } from "../../retention/blobs.js";
import { isPublicRepo } from "../mirror/backup.js";
import { MirrorSession, MirrorVersionError } from "../mirror/git-mirror.js";
import { redact, reviewedFiles } from "../mirror/runner.js";
import { compareSemver } from "../semver.js";
import type { SkillRepoCheckerDeps } from "./checker.js";
import {
  pushedTo,
  pushPlan,
  recordDropped,
  recordPass,
  recordPlaced,
  recordPush,
  recordPushFailure,
  recordRemoved,
  stillThere,
  type PushPlan,
  type PushVersion,
} from "./push-store.js";
import { hostInCeiling, revealRepoToken, type SkillRepoRow } from "./store.js";

/**
 * Backs a topic tag's skills up to its repository (KOBE-1197) in the layout every Skills Repo has,
 * so another Kaiju can get them from there: one commit and tag per version, the newest version in
 * `skills/<name>/`, and a skill that lost the tag or was withdrawn taken out in a new commit. The git
 * side is the Catalog backup's: commits are only added and tags never move.
 */
const PUSH_DEADLINE_MS = 10 * 60_000;
/** Versions one pass pushes; the rest follow in the next. */
export const TOPIC_PUSH_BATCH = 50;

const AUTHOR = { name: "Kaiju Registry", email: "registry@kaiju.invalid" };
const LABELS = {
  about: "An approved version of a Kaiju Catalog skill, backed up with its topic tag.",
  trailer: "Kaiju-Registry-Version",
};

/** The repositories tags are backed up to that are due. */
export function dueBackups(db: KaijuDb, now: Date): Promise<SkillRepoRow[]> {
  return db
    .select()
    .from(skillRepos)
    .where(
      sql`${skillRepos.enabled} AND ${skillRepos.direction} = 'back_up' AND (${skillRepos.nextCheckAt} IS NULL
        OR ${skillRepos.nextCheckAt} <= ${now.toISOString()}::timestamptz)`,
    );
}

/** What stops every push, in words a Site admin can act on. */
class PushStopped extends Error {
  constructor(
    readonly code: "token_unreadable" | "host_not_allowed" | "sign_in_refused",
    message: string,
  ) {
    super(message);
    this.name = "PushStopped";
  }
}

/** One pass; false when the repository could not be pushed to (recorded, not thrown). */
export async function pushTopicRepo(
  deps: SkillRepoCheckerDeps,
  repo: SkillRepoRow,
  now: () => Date,
): Promise<boolean> {
  const { db } = deps;
  const plan = await pushPlan(db, repo, now());
  if (plan.push.length + plan.place.length + plan.remove.length + plan.drop.length === 0) {
    if (repo.checkRequestedAt !== null || repo.errorCode !== null)
      await recordPass(db, repo, { commit: null }, now());
    return true;
  }
  const credentials = revealRepoToken(repo, deps.envelope);
  const secret = credentials === "unreadable" ? null : credentials;
  const dir = await mkdtemp(path.join(tmpdir(), "kaiju-topic-backup-"));
  try {
    if (credentials === "unreadable")
      throw new PushStopped(
        "token_unreadable",
        "The stored token can't be opened with this server's key. Enter it again.",
      );
    const host = new URL(repo.url).hostname;
    if (!(await hostInCeiling(db, repo.url)))
      throw new PushStopped(
        "host_not_allowed",
        `${host} is not in the egress ceiling. Add ${host} to it, then try again.`,
      );
    const http = (as: typeof secret) =>
      deps.http({ url: repo.url, credentials: as, deadlineAt: Date.now() + PUSH_DEADLINE_MS });
    if (!(await mayPush(db, repo, () => isPublicRepo(repo.url, http(null))))) {
      await recordPass(db, repo, { commit: null }, now());
      return true;
    }
    const session = await MirrorSession.open(
      {
        url: repo.url,
        branch: repo.branch,
        http: http(secret),
        author: AUTHOR,
        labels: LABELS,
        withdrawn: new Set(plan.drop.map((v) => `${v.name}@${v.semver}`)),
        now,
      },
      dir,
    );
    await pushAll(deps.db, deps.blobs, session, repo, plan, now);
    await recordPass(db, repo, { commit: session.headCommit }, now());
    return true;
  } catch (caught) {
    const err = signInRefused(caught) ?? caught;
    const said = redact(
      err instanceof Error ? err.message : String(err),
      secret?.token,
      secret?.username,
    );
    const code = err instanceof PushStopped ? err.code : "push_failed";
    logger.warn({ skillRepoId: repo.id, code, error: said }, "topic tag backup failed");
    await recordPass(db, repo, { code, error: said }, now());
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function signInRefused(err: unknown): PushStopped | null {
  const status = err instanceof Errors.HttpError ? err.data.statusCode : undefined;
  if (status !== 401 && status !== 403 && status !== 404) return null;
  return new PushStopped(
    "sign_in_refused",
    `The host did not let Kaiju push to the repository (HTTP ${status}). Check the address, and that the token may write to it.`,
  );
}

/** As the Catalog's backup: a public repository gets nothing until a Site admin confirmed it. */
async function mayPush(
  db: KaijuDb,
  repo: SkillRepoRow,
  isOpen: () => Promise<boolean>,
): Promise<boolean> {
  const before = await pushedTo(db, repo.id);
  // Waits for the Site admin: the host is asked again only when they press Try again.
  if (!before && repo.public && repo.publicOkAt === null && repo.checkRequestedAt === null)
    return false;
  let open: boolean;
  try {
    open = await isOpen();
  } catch (err) {
    if (before) return true;
    throw err;
  }
  if (open !== repo.public)
    await db.update(skillRepos).set({ public: open }).where(eq(skillRepos.id, repo.id));
  return !open || before || repo.publicOkAt !== null;
}

async function pushAll(
  db: KaijuDb,
  blobs: BlobStore,
  session: MirrorSession,
  repo: SkillRepoRow,
  plan: PushPlan,
  now: () => Date,
): Promise<void> {
  if (plan.remove.length > 0) {
    if (!(await stillThere(db, repo))) return;
    await recordRemoved(db, repo, plan.remove, await session.remove(plan.remove));
  }
  const failed = new Set<string>();
  const batch = plan.push.slice(0, TOPIC_PUSH_BATCH);
  for (const v of batch) {
    // Changed, turned off or removed meanwhile: nothing more is sent.
    if (!(await stillThere(db, repo))) return;
    try {
      const input = await versionInput(blobs, v);
      const there = plan.placed.get(v.name);
      const result = await session.mirror({
        ...input,
        behind: there !== undefined && compareSemver(v.semver, there) < 0,
      });
      await recordPush(db, repo, v, result, now());
    } catch (err) {
      if (!(err instanceof MirrorVersionError)) throw err;
      failed.add(v.id);
      await recordPushFailure(db, repo, v, err.message, now());
    }
  }
  const later = new Set(plan.push.slice(TOPIC_PUSH_BATCH).map((v) => v.id));
  for (const v of plan.place) {
    if (failed.has(v.id) || later.has(v.id)) continue;
    if (!(await stillThere(db, repo))) return;
    await session.place(await versionInput(blobs, v));
    await recordPlaced(db, repo, v);
  }
  if (plan.drop.length > 0 && (await stillThere(db, repo))) {
    await session.withdrawFromCatalog();
    await recordDropped(db, repo, plan.drop);
  }
}

async function versionInput(blobs: BlobStore, v: PushVersion) {
  return {
    registryVersionId: v.id,
    name: v.name,
    semver: v.semver,
    runtimeHash: v.runtimeHash,
    packageHash: v.packageHash,
    files: await reviewedFiles(blobs, v),
  };
}
