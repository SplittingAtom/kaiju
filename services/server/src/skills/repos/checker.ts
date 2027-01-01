import { countBackgroundFailure } from "@kaiju/telemetry";
import type { HttpClient } from "isomorphic-git";
import type pg from "pg";
import {
  SYSTEM_ACTOR,
  SKILL_REPO_TEXT_MAX,
  eq,
  skillRepoEntries,
  skillRepos,
  sql,
  type Envelope,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { SkillRepoError } from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import { logger } from "../../logger.js";
import type { BlobStore } from "../../retention/blobs.js";
import { createPgReconcileLock } from "../../sandbox/reconcile-lock.js";
import { IMPORT_DEADLINE_MS, IMPORT_PACK_CAPS } from "../import/service.js";
import { guardPacks } from "../import/pack-guard.js";
import { redact } from "../mirror/runner.js";
import { lockDefaultSet } from "../default-target.js";
import { recordShipped } from "../kaiju-seed.js";
import { inspectSkill, plain, type InspectedSkill } from "./inspect.js";
import { dueBackups, pushTopicRepo } from "./push.js";
import { SkillRepoReadError, withSkillsRepo } from "./read.js";
import { syncTopicTag } from "./topic.js";
import {
  hostInCeiling,
  revealRepoToken,
  type RepoCredentials,
  type SkillRepoRow,
} from "./store.js";

/**
 * The Skills Repo check (KOBE-1188): each enabled repository once a day and on Check now, one server
 * replica at a time. A check reads the repository through the egress proxy and records what each
 * skill in it is to this Site; it never changes a skill, a version or an install. Only a topic tag its
 * repository decides (KOBE-1191) follows what the check found. A repository that
 * can't be read keeps what the last check found, says why, and is tried again with backoff.
 */
export const SKILL_REPO_LOCK = "kaiju.skill-repos";
export const SKILL_REPO_SWEEP_MS = 5 * 60_000;
export const SKILL_REPO_CHECK_MS = 24 * 60 * 60_000;
const RETRY_FIRST_MS = 60 * 60_000;
/** Spreads the daily checks, so installs do not all ask the same host at once. */
const JITTER_MS = 60 * 60_000;

/** 1 h, 2, 4, … capped at a day. */
export const repoRetryMs = (failures: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1), SKILL_REPO_CHECK_MS);

export interface RepoRequest {
  readonly url: string;
  readonly credentials: RepoCredentials | null;
  /** Ms since the epoch: nothing of the check runs on the network past it. */
  readonly deadlineAt: number;
}

export interface SkillRepoCheckerDeps {
  readonly db: KaijuDb;
  readonly pool: Pick<pg.Pool, "connect">;
  readonly blobs: BlobStore;
  readonly envelope: Envelope | undefined;
  /** An HTTP client for the repository's origin only, through the egress proxy. */
  readonly http: (request: RepoRequest) => HttpClient;
  readonly now?: () => Date;
  readonly jitter?: () => number;
}

export interface SweepCounts {
  readonly checked: number;
  readonly failed: number;
}

export class SkillRepoChecker {
  private running: Promise<SweepCounts> | null = null;
  private again = false;

  constructor(private readonly deps: SkillRepoCheckerDeps) {}

  /** Runs a sweep soon; a kick during a run runs one more after it. */
  kick(): void {
    void this.sweep().catch((err: unknown) => {
      countBackgroundFailure("skill-repo-check");
      logger.warn({ err }, "skills repo check failed");
    });
  }

  /** Resolves once the sweep in flight (if any) has ended; never rejects. */
  async idle(): Promise<void> {
    while (this.running) await this.running.catch(() => undefined);
  }

  /** Checks every repository that is due. */
  async sweep(): Promise<SweepCounts> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.sweepWhileAsked();
    try {
      return await this.running;
    } finally {
      this.running = null;
    }
  }

  private async sweepWhileAsked(): Promise<SweepCounts> {
    let checked = 0;
    let failed = 0;
    do {
      this.again = false;
      const r = await this.sweepLocked();
      checked += r.checked;
      failed += r.failed;
    } while (this.again);
    return { checked, failed };
  }

  private async sweepLocked(): Promise<SweepCounts> {
    const due = await this.due();
    if (due.length === 0 && (await dueBackups(this.deps.db, this.now())).length === 0)
      return { checked: 0, failed: 0 };
    const lock = createPgReconcileLock(
      this.deps.pool,
      (err) => logger.warn({ err }, "skills repo lock connection problem"),
      SKILL_REPO_LOCK,
    );
    const r = await lock.runExclusive(async () => {
      let failed = 0;
      // Read again under the lock: another replica may just have checked them.
      const rows = await this.due();
      for (const row of rows) if (!(await this.check(row))) failed += 1;
      // The tags backed up to their repository, under the same lock (KOBE-1197).
      for (const row of await dueBackups(this.deps.db, this.now()))
        if (!(await pushTopicRepo(this.deps, row, () => this.now()))) failed += 1;
      return { checked: rows.length, failed };
    });
    return r.ran ? r.value : { checked: 0, failed: 0 };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private due(): Promise<SkillRepoRow[]> {
    return this.deps.db
      .select()
      .from(skillRepos)
      .where(
        sql`${skillRepos.enabled} AND ${skillRepos.direction} IS DISTINCT FROM 'back_up' AND (${skillRepos.nextCheckAt} IS NULL
          OR ${skillRepos.nextCheckAt} <= ${this.now().toISOString()}::timestamptz)`,
      )
      .orderBy(sql`${skillRepos.checkRequestedAt} NULLS LAST, ${skillRepos.nextCheckAt}`);
  }

  /** One repository; false when it could not be read (recorded, not thrown). */
  private async check(row: SkillRepoRow): Promise<boolean> {
    const credentials = revealRepoToken(row, this.deps.envelope);
    try {
      if (credentials === "unreadable")
        throw new SkillRepoReadError(
          "token_unreadable",
          "The stored token can't be opened with this server's key. Enter it again.",
        );
      const host = new URL(row.url).hostname;
      if (!(await hostInCeiling(this.deps.db, row.url)))
        throw new SkillRepoReadError(
          "host_not_allowed",
          `${host} is not in the egress ceiling. Add ${host} to it, then check again.`,
        );
      const http = guardPacks(
        this.deps.http({
          url: row.url,
          credentials,
          deadlineAt: Date.now() + IMPORT_DEADLINE_MS,
        }),
        IMPORT_PACK_CAPS,
      );
      const found = await withSkillsRepo(http, row, async (repo) => {
        const skills: InspectedSkill[] = [];
        for (const name of repo.names) skills.push(await inspectSkill(this.deps, row, repo, name));
        return { commit: repo.commit, skills };
      });
      await this.record(row, found.commit, found.skills);
      return true;
    } catch (err) {
      const secret = credentials === "unreadable" ? null : credentials;
      const code = err instanceof SkillRepoReadError ? err.code : "fetch_failed";
      // Our own trouble (the database, the object store) is logged; its words are not for the page.
      if (!(err instanceof SkillRepoReadError))
        logger.warn({ err, skillRepoId: row.id }, "skills repo check could not finish");
      const said =
        err instanceof SkillRepoReadError
          ? err.message
          : "Kaiju could not finish the check. The server log says why.";
      await this.recordFailure(
        row,
        code,
        plain(redact(said, secret?.token, secret?.username), SKILL_REPO_TEXT_MAX),
      );
      return false;
    }
  }

  /** The row, locked, while it still is what the check read; null: it changed, write nothing. */
  private async current(tx: KaijuTx, row: SkillRepoRow): Promise<SkillRepoRow | null> {
    const [now] = await tx.select().from(skillRepos).where(eq(skillRepos.id, row.id)).for("update");
    return now?.revision === row.revision ? now : null;
  }

  private async record(
    row: SkillRepoRow,
    commit: string,
    skills: readonly InspectedSkill[],
  ): Promise<void> {
    await this.deps.db.transaction(async (tx) => {
      // A topic repository's check changes tags: in the lock order of `setSkillTags`.
      if (row.kind === "topic") await lockDefaultSet(tx, "exclusive");
      const now = await this.current(tx, row);
      if (!now) return;
      const before = await tx
        .select()
        .from(skillRepoEntries)
        .where(eq(skillRepoEntries.repoId, row.id));
      const gone = await this.gone(tx, row, before, skills);
      const after = [...skills, ...gone];
      await writeEntries(tx, row.id, commit, before, after);
      await auditFindings(tx, row.id, commit, before, after);
      // A Kaiju skill this Site edited stays as it is and says a newer version exists (KOBE-495).
      if (row.kind === "site")
        for (const s of skills)
          if (s.state === "newer" && s.semver !== null) await recordShipped(tx, s.name, s.semver);
      await syncTopicTag(tx, now, "check");
      const at = this.now();
      await tx
        .update(skillRepos)
        .set({
          commit,
          lastCheckedAt: at,
          nextCheckAt: new Date(
            at.getTime() + SKILL_REPO_CHECK_MS + (this.deps.jitter ?? Math.random)() * JITTER_MS,
          ),
          checkRequestedAt: null,
          errorCode: null,
          errorMessage: null,
          failures: 0,
        })
        .where(eq(skillRepos.id, row.id));
    });
  }

  /** Skills that came from the repository and are no longer in it. */
  private async gone(
    tx: KaijuTx,
    row: SkillRepoRow,
    before: readonly EntryRow[],
    skills: readonly InspectedSkill[],
  ): Promise<InspectedSkill[]> {
    const here = new Set(skills.map((s) => s.name));
    let names = before.filter((e) => e.skillId !== null).map((e) => e.name);
    if (row.kind === "site") {
      const kaiju = await tx.execute<{ name: string }>(sql`
        SELECT name FROM registry_skills WHERE publisher = 'kaiju' AND status <> 'archived'`);
      names = kaiju.rows.map((r) => r.name);
    }
    return names
      .filter((name) => !here.has(name))
      .map((name) => ({
        name,
        state: "gone",
        problem: null,
        semver: null,
        packageHash: null,
        manifest: null,
        stored: null,
        scan: null,
      }));
  }

  private async recordFailure(
    row: SkillRepoRow,
    code: Exclude<SkillRepoError, "push_failed">,
    message: string,
  ): Promise<void> {
    logger.warn({ skillRepoId: row.id, code, error: message }, "skills repo could not be read");
    await this.deps.db.transaction(async (tx) => {
      const now = await this.current(tx, row);
      if (!now) return;
      const failures = now.failures + 1;
      const at = this.now();
      await tx
        .update(skillRepos)
        .set({
          lastCheckedAt: at,
          nextCheckAt: new Date(at.getTime() + repoRetryMs(failures)),
          checkRequestedAt: null,
          errorCode: code,
          errorMessage: message,
          failures,
        })
        .where(eq(skillRepos.id, row.id));
      if (now.errorCode === code) return;
      await recordAudit(tx, {
        actor: SYSTEM_ACTOR,
        action: "skill.repo.check_failed",
        target: { repoId: row.id, host: new URL(row.url).hostname, error: code },
      });
    });
  }
}

type EntryRow = typeof skillRepoEntries.$inferSelect;

async function writeEntries(
  tx: KaijuTx,
  repoId: string,
  commit: string,
  before: readonly EntryRow[],
  after: readonly InspectedSkill[],
): Promise<void> {
  const names = new Set(after.map((s) => s.name));
  for (const old of before)
    if (!names.has(old.name))
      await tx.delete(skillRepoEntries).where(eq(skillRepoEntries.id, old.id));
  const known = new Map(before.map((e) => [e.name, e]));
  for (const s of after) {
    // Kept while the finding is the same: since when a skill waits for approval (KOBE-1192).
    const old = known.get(s.name);
    const same =
      old !== undefined && finding(old) === finding({ ...s, problem: s.problem?.code ?? null });
    const values = {
      state: s.state,
      problem: s.problem?.code ?? null,
      problemMessage: s.problem?.message ?? null,
      commit,
      semver: s.semver,
      packageHash: s.packageHash,
      packageStorageKey: s.stored?.key ?? null,
      packageSizeBytes: s.stored?.size ?? null,
      manifest: s.manifest as Record<string, unknown> | null,
      verdict: s.scan?.verdict ?? null,
      scan: s.scan as Record<string, unknown> | null,
      updatedAt: same ? old.updatedAt : new Date(),
    };
    await tx
      .insert(skillRepoEntries)
      .values({ repoId, name: s.name, ...values })
      .onConflictDoUpdate({
        target: [skillRepoEntries.repoId, skillRepoEntries.name],
        set: values,
      });
  }
}

/** What tells two findings of one skill apart. */
const finding = (s: {
  state: string;
  problem: string | null;
  semver: string | null;
  packageHash: string | null;
}): string => [s.state, s.problem, s.semver, s.packageHash].join(" ");

async function auditFindings(
  tx: KaijuTx,
  repoId: string,
  commit: string,
  before: readonly EntryRow[],
  after: readonly InspectedSkill[],
): Promise<void> {
  const known = new Map(before.map((e) => [e.name, finding(e)]));
  const changed = after.filter(
    (s) => known.get(s.name) !== finding({ ...s, problem: s.problem?.code ?? null }),
  );
  const names = new Set(after.map((s) => s.name));
  if (changed.length === 0 && before.every((e) => names.has(e.name))) return;
  const n = (state: InspectedSkill["state"]) => after.filter((s) => s.state === state).length;
  await recordAudit(tx, {
    actor: SYSTEM_ACTOR,
    action: "skill.repo.checked",
    target: {
      repoId,
      commit,
      new: n("new"),
      newer: n("newer"),
      unchanged: n("unchanged"),
      conflicting: n("conflicting"),
      invalid: n("invalid"),
      heldBack: n("held_back"),
      gone: n("gone"),
      rejected: n("rejected"),
    },
  });
  for (const s of changed)
    if (s.problem)
      await recordAudit(tx, {
        actor: SYSTEM_ACTOR,
        action: "skill.repo.skill_refused",
        target: {
          repoId,
          name: s.name,
          ...(s.semver === null ? {} : { semver: s.semver }),
          commit,
          problem: s.problem.code,
        },
      });
}
