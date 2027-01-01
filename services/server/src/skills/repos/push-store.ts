import type { TopicBackupView } from "@kaiju/protocol";
import {
  SYSTEM_ACTOR,
  and,
  eq,
  inArray,
  skillRepoPushes,
  skillRepos,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { blockedAmong } from "../blocklist.js";
import {
  MIRROR_ERROR_MAX,
  MIRROR_FAILURES_SHOWN,
  mirrorBackoffMs,
} from "../mirror/mirror-store.js";
import type { StoredPackage } from "../registry/review-diff.js";
import { compareSemver } from "../semver.js";
import type { SkillRepoRow } from "./store.js";

/**
 * What a topic tag's repository should hold and what was pushed to it (KOBE-1197). Wanted: the
 * approved Catalog versions of the skills that have the tag now. A skill starts with its newest
 * version; from then on every newer one is pushed too. Nothing of a Workspace is read here.
 */
export interface PushVersion extends StoredPackage {
  readonly id: string;
  readonly name: string;
  readonly semver: string;
}

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
  semver: string;
  runtime_hash: string;
  package_hash: string;
  runtime_storage_key: string | null;
  runtime_size_bytes: number | null;
  package_storage_key: string | null;
  wanted: boolean;
  status: "pushed" | "failed" | null;
  placed: boolean | null;
  waiting: boolean | null;
}

export interface PushPlan {
  /** To push, lowest version first. */
  readonly push: readonly PushVersion[];
  /** Per skill, the version its folder should hold, where it holds another. */
  readonly place: readonly PushVersion[];
  /** Skills Kaiju pushed that are to leave the repository. */
  readonly remove: readonly string[];
  /** Pushed versions withdrawn since, of skills that stay: they leave `catalog.json`. */
  readonly drop: readonly PushVersion[];
  /** The version in each skill's folder now, by name. */
  readonly placed: ReadonlyMap<string, string>;
}

const versionOf = (r: Row): PushVersion => ({
  id: r.id,
  name: r.name,
  semver: r.semver,
  runtimeHash: r.runtime_hash,
  packageHash: r.package_hash,
  runtimeStorageKey: r.runtime_storage_key,
  runtimeSizeBytes: r.runtime_size_bytes,
  packageStorageKey: r.package_storage_key,
});

/** What is to do; versions whose last push failed and that still wait are left out. */
export async function pushPlan(
  db: KaijuDb,
  repo: Pick<SkillRepoRow, "id" | "tagId">,
  now: Date,
): Promise<PushPlan> {
  const { rows } = await db.execute<Row>(sql`
    SELECT v.id, s.name, v.semver, v.runtime_hash, v.package_hash, v.runtime_storage_key,
           v.runtime_size_bytes, v.package_storage_key, p.status, p.placed,
           p.next_attempt_at > ${now.toISOString()}::timestamptz AS waiting,
           (v.state IN ('approved', 'deprecated') AND v.suspended_at IS NULL AND s.status <> 'archived'
             AND EXISTS (SELECT 1 FROM registry_skill_tags t
                          WHERE t.skill_id = s.id AND t.tag_id = ${repo.tagId})) AS wanted
      FROM registry_versions v
      JOIN registry_skills s ON s.id = v.skill_id
      LEFT JOIN skill_repo_pushes p ON p.version_id = v.id AND p.repo_id = ${repo.id}
     WHERE p.version_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM registry_skill_tags t
                    WHERE t.skill_id = s.id AND t.tag_id = ${repo.tagId})`);
  const hashes = [...new Set(rows.flatMap((r) => [r.runtime_hash, r.package_hash]))];
  const blocked = new Set(await db.transaction((tx) => blockedAmong(tx, hashes)));
  const skills = new Map<string, Row[]>();
  for (const r of rows) skills.set(r.name, [...(skills.get(r.name) ?? []), r]);
  const push: PushVersion[] = [];
  const place: PushVersion[] = [];
  const remove: string[] = [];
  const drop: PushVersion[] = [];
  const placed = new Map<string, string>();
  for (const [name, all] of [...skills].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const there = all.find((r) => r.placed);
    if (there) placed.set(name, there.semver);
    const wanted = all
      .filter((r) => r.wanted && !blocked.has(r.runtime_hash) && !blocked.has(r.package_hash))
      .sort((a, b) => compareSemver(a.semver, b.semver));
    const newest = wanted.at(-1);
    const pushed = all.filter((r) => r.status === "pushed");
    if (!newest) {
      if (pushed.length > 0) remove.push(name);
      continue;
    }
    for (const r of wanted) {
      const follows = pushed.some((p) => compareSemver(p.semver, r.semver) < 0);
      if (r.status !== "pushed" && !r.waiting && (r === newest || follows)) push.push(versionOf(r));
    }
    // The newest one that is there, or gets there in this pass.
    const best = wanted.findLast((r) => r.status === "pushed" || push.some((v) => v.id === r.id));
    // What was withdrawn does not stay because its successor can't be pushed.
    if (!best && pushed.length > 0) {
      remove.push(name);
      continue;
    }
    if (best && !best.placed) place.push(versionOf(best));
    drop.push(...pushed.filter((r) => !wanted.includes(r)).map(versionOf));
  }
  return { push, place, remove, drop, placed };
}

/** Whether the repository is still the one the pass read. */
const unchanged = (repo: SkillRepoRow) =>
  and(eq(skillRepos.id, repo.id), eq(skillRepos.revision, repo.revision));

export async function stillThere(db: KaijuDb, repo: SkillRepoRow): Promise<boolean> {
  const rows = await db.select({ id: skillRepos.id }).from(skillRepos).where(unchanged(repo));
  return rows.length > 0;
}

type Write = Parameters<Parameters<KaijuDb["transaction"]>[0]>[0];

/** Records something of a pass, unless the repository was changed or removed meanwhile. */
async function record(
  db: KaijuDb,
  repo: SkillRepoRow,
  write: (tx: Write) => Promise<void>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: skillRepos.id })
      .from(skillRepos)
      .where(unchanged(repo))
      .for("update");
    if (row) await write(tx);
  });
}

export function recordPush(
  db: KaijuDb,
  repo: SkillRepoRow,
  v: PushVersion,
  pushed: { readonly commit: string; readonly tag: string },
  now: Date,
): Promise<void> {
  const values = {
    status: "pushed" as const,
    commit: pushed.commit,
    tag: pushed.tag,
    pushedAt: now,
    attempts: 0,
    lastError: null,
    nextAttemptAt: null,
  };
  return record(db, repo, async (tx) => {
    await tx
      .insert(skillRepoPushes)
      .values({ repoId: repo.id, versionId: v.id, ...values })
      .onConflictDoUpdate({
        target: [skillRepoPushes.repoId, skillRepoPushes.versionId],
        set: values,
      });
    await recordAudit(tx, {
      actor: SYSTEM_ACTOR,
      action: "skill.repo.pushed",
      target: {
        repoId: repo.id,
        registryVersionId: v.id,
        name: v.name,
        semver: v.semver,
        commit: pushed.commit,
      },
    });
  });
}

/** The version in the skill's folder now. */
export function recordPlaced(db: KaijuDb, repo: SkillRepoRow, v: PushVersion): Promise<void> {
  return record(db, repo, async (tx) => {
    await tx.execute(sql`
      UPDATE skill_repo_pushes p SET placed = (p.version_id = ${v.id})
        FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
       WHERE p.repo_id = ${repo.id} AND v.id = p.version_id AND s.name = ${v.name}
         AND p.status = 'pushed'`);
  });
}

export function recordRemoved(
  db: KaijuDb,
  repo: SkillRepoRow,
  names: readonly string[],
  commit: string | null,
): Promise<void> {
  return record(db, repo, async (tx) => {
    for (const name of names) {
      await tx.execute(sql`
        DELETE FROM skill_repo_pushes p USING registry_versions v, registry_skills s
         WHERE p.repo_id = ${repo.id} AND v.id = p.version_id AND s.id = v.skill_id
           AND s.name = ${name}`);
      if (commit)
        await recordAudit(tx, {
          actor: SYSTEM_ACTOR,
          action: "skill.repo.push_removed",
          target: { repoId: repo.id, name, commit },
        });
    }
  });
}

/** Forgets withdrawn versions that left `catalog.json`; one still in its folder waits. */
export function recordDropped(
  db: KaijuDb,
  repo: SkillRepoRow,
  versions: readonly PushVersion[],
): Promise<void> {
  return record(db, repo, async (tx) => {
    await tx.delete(skillRepoPushes).where(
      and(
        eq(skillRepoPushes.repoId, repo.id),
        eq(skillRepoPushes.placed, false),
        inArray(
          skillRepoPushes.versionId,
          versions.map((v) => v.id),
        ),
      ),
    );
  });
}

/** One version's failure; the others go on. */
export function recordPushFailure(
  db: KaijuDb,
  repo: SkillRepoRow,
  v: PushVersion,
  error: string,
  now: Date,
): Promise<void> {
  const lastError = error.slice(0, MIRROR_ERROR_MAX);
  return record(db, repo, async (tx) => {
    const [old] = await tx
      .select({ attempts: skillRepoPushes.attempts })
      .from(skillRepoPushes)
      .where(and(eq(skillRepoPushes.repoId, repo.id), eq(skillRepoPushes.versionId, v.id)));
    const attempts = (old?.attempts ?? 0) + 1;
    const values = {
      status: "failed" as const,
      attempts,
      lastError,
      nextAttemptAt: new Date(now.getTime() + mirrorBackoffMs(attempts)),
    };
    await tx
      .insert(skillRepoPushes)
      .values({ repoId: repo.id, versionId: v.id, ...values })
      .onConflictDoUpdate({
        target: [skillRepoPushes.repoId, skillRepoPushes.versionId],
        set: values,
      });
    if (attempts === 1)
      await recordAudit(tx, {
        actor: SYSTEM_ACTOR,
        action: "skill.repo.push_failed",
        target: { repoId: repo.id, registryVersionId: v.id, error: lastError },
      });
  });
}

/** The pass ended: `commit` the branch's head, or why the repository can't be pushed to. */
export function recordPass(
  db: KaijuDb,
  repo: SkillRepoRow,
  result:
    | { readonly commit: string | null }
    | { readonly code: NonNullable<SkillRepoRow["errorCode"]>; readonly error: string },
  now: Date,
): Promise<void> {
  return record(db, repo, async (tx) => {
    const failures = repo.failures + 1;
    await tx
      .update(skillRepos)
      .set({
        checkRequestedAt: null,
        ...("commit" in result
          ? {
              ...(result.commit ? { commit: result.commit, lastCheckedAt: now } : {}),
              errorCode: null,
              errorMessage: null,
              failures: 0,
              nextCheckAt: null,
            }
          : {
              errorCode: result.code,
              errorMessage: result.error.slice(0, MIRROR_ERROR_MAX),
              failures,
              nextCheckAt: new Date(now.getTime() + mirrorBackoffMs(failures)),
            }),
      })
      .where(eq(skillRepos.id, repo.id));
    if ("code" in result && repo.errorCode !== result.code)
      await recordAudit(tx, {
        actor: SYSTEM_ACTOR,
        action: "skill.repo.push_failed",
        target: { repoId: repo.id, error: result.error.slice(0, MIRROR_ERROR_MAX) },
      });
  });
}

/** Whether anything was ever pushed to the repository's address. */
export async function pushedTo(db: KaijuDb, repoId: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT 1 FROM skill_repo_pushes WHERE repo_id = ${repoId} AND status = 'pushed' LIMIT 1`);
  return rows.length > 0;
}

/** The Site admin saw that anyone can read the repository, and wants the skills there. */
export async function confirmPublicRepo(db: KaijuDb, id: string, url: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(skillRepos).where(eq(skillRepos.id, id)).for("update");
    if (row?.direction !== "back_up" || row.public !== true || row.url !== new URL(url).href)
      return false;
    if (row.publicOkAt !== null) return true;
    await tx
      .update(skillRepos)
      .set({ publicOkAt: new Date(), checkRequestedAt: new Date(), nextCheckAt: null })
      .where(eq(skillRepos.id, id));
    await recordAudit(tx, {
      action: "skill.repo.public_confirmed",
      target: { repoId: id, url: row.url },
    });
    return true;
  });
}

/** How the backup is doing, for the Skills Repos page. */
export async function topicBackupView(db: KaijuDb, repo: SkillRepoRow): Promise<TopicBackupView> {
  // A date no wait reaches: what is pending counts versions that wait for another try.
  const plan = await pushPlan(db, repo, new Date("9999-01-01T00:00:00Z"));
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    SELECT v.id, s.name, v.semver, p.status, p.attempts, p.last_error, p.next_attempt_at, p.pushed_at
      FROM skill_repo_pushes p JOIN registry_versions v ON v.id = p.version_id
      JOIN registry_skills s ON s.id = v.skill_id
     WHERE p.repo_id = ${repo.id} ORDER BY s.name, v.seq`);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const pushed = rows.filter((r) => r.status === "pushed");
  const due = new Set(plan.push.map((v) => v.id));
  return {
    pushed: pushed.length,
    pending: due.size + plan.remove.length,
    failures: rows
      .filter((r) => r.status === "failed" && due.has(String(r.id)))
      .slice(0, MIRROR_FAILURES_SHOWN)
      .map((r) => ({
        registryVersionId: String(r.id),
        name: String(r.name),
        semver: String(r.semver),
        attempts: Number(r.attempts),
        lastError: String(r.last_error),
        nextAttemptAt: iso(r.next_attempt_at),
      })),
    lastPushedAt: pushed.reduce<string | null>((last, r) => {
      const at = iso(r.pushed_at);
      return last === null || (at !== null && at > last) ? at : last;
    }, null),
    public: repo.public,
    confirmPublic: repo.public === true && repo.publicOkAt === null && pushed.length === 0,
  };
}
