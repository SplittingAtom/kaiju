import { NO_EVAL_PURGE, purgeSkillEvals, type EvalPurgeCounts } from "./skill-evals.js";
import {
  and,
  asc,
  eq,
  gt,
  readFileVersionRetention,
  siteSettings,
  SYSTEM_ACTOR,
  teams,
  teamStateIn,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type pg from "pg";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { sweepOrphanDraftBundles } from "../skills/drafts/test-holds.js";
import { deleteReleasedBlobs, type BlobDeletionCounts, type BlobStore } from "./blobs.js";
import {
  NO_HISTORY_PRUNE,
  pruneProjectHistory,
  type HistoryPruneCounts,
} from "./project-history.js";
import { PROJECT_HISTORY_MAX_COMMITS } from "@kaiju/protocol";
import { NO_ORPHANS, sweepOrphanObjects, type OrphanCounts } from "./orphans.js";
import { expireOrphanUploads, type ExpiredUploads } from "../uploads/expire.js";
import { DEFAULT_ORPHAN_HOURS } from "../uploads/settings.js";
import { NO_MEMORY_PURGE, purgeMemory, type MemoryPurgeCounts } from "./memory.js";
import {
  NO_SEMANTIC_PURGE,
  purgeSemanticMemory,
  type SemanticPurgeCounts,
} from "./semantic-memory.js";
import {
  NO_SITE_PURGE,
  purgeSiteSemanticMemory,
  type SitePurgeCounts,
} from "./site-semantic-memory.js";
import {
  NO_LEARNING_PURGE,
  sweepMemoryLearning,
  type LearningPurgeCounts,
} from "./memory-learning.js";
import {
  NO_SITE_PROPOSAL_SWEEP,
  sweepSiteProposals,
  type SiteProposalSweepCounts,
} from "./site-proposals.js";
import { readMemorySiteSettings } from "../memory/site-settings.js";
import { purgeReleasedFeedbackHistory, type FeedbackHistoryCounts } from "./feedback-history.js";
import { NO_EVAL_CASE_PURGE, purgeEvalCases, type EvalCasePurgeCounts } from "./eval-cases.js";
import {
  NO_DRAFT_PURGE,
  purgeReleasedDraftHistory,
  purgeSkillDrafts,
  type DraftPurgeCounts,
} from "./skill-drafts.js";
import {
  purgeReleasedWorkspaceHoldHistory,
  type WorkspaceHoldHistoryCounts,
} from "./workspace-hold-history.js";
import {
  NO_FILE_VERSION_PURGE,
  purgeExpiredFileVersions,
  type FileVersionPurgeCounts,
} from "./file-versions.js";
import {
  NO_SMART_STARTER_PURGE,
  purgeStaleSmartStarters,
  type SmartStarterPurgeCounts,
} from "./smart-starters.js";
import {
  NO_CONTEXT_STARTER_PURGE,
  purgeExpiredContextStarters,
  type ContextStarterPurgeCounts,
} from "./context-starters.js";
import { PERIOD_DAYS, effectiveAt } from "./periods.js";
import { readMaximumLayer, readTeamLayer } from "./settings.js";
import { compactRunEvents, type CompactionCounts } from "./compaction.js";
import { sweepBudgetEmailCounts } from "../budgets/outbox.js";
import {
  NO_TABLE_SWEEP_COUNTS,
  sweepTables,
  type TableSweepCounts,
  type TableSweepSettings,
} from "./table-sweeps.js";
import {
  NO_PURGE,
  purgeThreads,
  type PurgeBatchResult,
  type PurgeCounts,
  type PurgeOutcome,
  type PurgeSelection,
} from "./purge.js";
import { timeJob } from "@kaiju/telemetry";
import { withLockConnection } from "../lock-connections.js";
import type { JobRunRecorder } from "../system-health/job-runs.js";
import { sweepHealthTransitions } from "../system-health/runner.js";

/**
 * The nightly retention job (spec D18, KOBE-18). For every team, in short batches:
 *  1. purge threads 30 days in Trash (and those the owner deleted for good while held);
 *  2. purge threads past the team's effective retention period (team period capped by the
 *     site maximum; nothing when forever);
 *  3. purge memory (D24, KOBE-188): superseded versions and files deleted longer ago than the
 *     team's window, never a live file (needs object storage);
 *  4. compact the live events of runs that ended more than 7 days ago;
 *  4a. prune project history past the workspace's rule or the hard cap (KOBE-579, GV3);
 *  5. delete the object-store keys purges (and history pruning) released;
 *  6. sweep orphaned upload staging objects and fork-copied entry bodies (KOBE-189);
 *  7. purge answer feedback kept for a legal hold once it is released (KOBE-275);
 *  8. purge shared eval cases past the team's window, and their copies kept for a released hold
 *     (KOBE-276);
 *  9. purge Workbench drafts unchanged for longer than the team's window, and the copies kept
 *     for a released hold (KOBE-320);
 * 10. purge semantic memories past the team's window and drop evidence of purged conversations
 *     (KOBE-386, SM28); once per new pass, before the teams, Site and portable memories past the
 *     Site window;
 * 10a. expire To review candidates (14 days), Workspace proposals and readers' project suggestions
 *     (30 days, the proposer or reader told once), and purge learning passes past the team's window
 *     (KOBE-651, SM28).
 * 10b. expire Site memory proposals still open after 30 days (the proposer and the confirming Team
 *     admin told once; frozen by a Site-wide hold) (KOBE-653, SM22).
 * 11. sweep tables that otherwise grow for ever, each past its own configured period: processed
 *     events, read notifications, model usage rows, finished agent evals (KOBE-741,
 *     `table-sweeps.ts`; the audit log is kept).
 * 12. delete workspace file versions past the Site's retention: per file, beyond the newest N and
 *     older than D days (KOBE-876, HI5, `file-versions.ts`).
 * 13. delete Smart Starters not refreshed for 30 days: generated starters and popular resource
 *     rows (KOBE-893, `smart-starters.ts`).
 * 14. delete expired context-aware starter answers (older than 24 h; KOBE-1001,
 *     `context-starters.ts`).
 * Every step skips data under legal hold and is audited with counts only (system actor).
 *
 * Every server replica runs the timer; a session-level advisory lock on a dedicated connection
 * lets exactly one replica run (the lock goes with the connection if the replica dies; an error on
 * that connection stops the pass at once). A new pass starts once a day in the configured UTC hour
 * (or at once when the last completed pass is more than two days old); a pass that stopped early
 * (budget, lost lock, crash) stays open in `site_settings['retention.cursor']` and the next
 * check resumes it after the last team done, so late teams aren't starved. The period applied is
 * the one in force: a shortening still in its 7-day grace period doesn't count yet.
 */

export const RETENTION_LOCK = "kobe.retention";
export const LAST_PASS_KEY = "retention.last_pass_at";
/** How often each replica looks whether a pass is due. */
export const RETENTION_CHECK_INTERVAL_MS = 15 * 60_000;
/** Longest a pass works before leaving the rest to the next one. */
export const PASS_BUDGET_MS = 2 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
/** The nightly pass's interval for the background job record (KOBE-928). */
export const RETENTION_RECORDED_INTERVAL_S = 24 * 60 * 60;

export interface TeamPassResult {
  readonly teamId: string;
  readonly trash: PurgeCounts;
  readonly retention: PurgeCounts;
  readonly memory: MemoryPurgeCounts;
  /** Semantic memories past the window and evidence of purged conversations (KOBE-386, SM28). */
  readonly semanticMemory: SemanticPurgeCounts;
  /** Learn from this chat records expired or purged (KOBE-651, SM28). */
  readonly memoryLearning: LearningPurgeCounts;
  /** Site memory proposals of this Workspace expired after 30 days (KOBE-653). */
  readonly siteProposals: SiteProposalSweepCounts;
  readonly compacted: CompactionCounts;
  /** Project history past the workspace's rule or the hard cap (KOBE-579, GV3). */
  readonly projectHistory: HistoryPruneCounts;
  readonly blobs: BlobDeletionCounts;
  /** Uploads without a thread deleted after the orphan window (KOBE-143). */
  readonly uploads: ExpiredUploads;
  /** Orphaned staging and fork objects deleted (KOBE-189). */
  readonly orphans: OrphanCounts;
  /** Answer feedback kept for a released hold, deleted (KOBE-275). */
  readonly feedbackHistory: FeedbackHistoryCounts;
  /** Shared eval cases past the window and released hold copies, deleted (KOBE-276). */
  readonly evalCases: EvalCasePurgeCounts;
  /** Moved workspace files' old paths kept for a released hold, deleted (KOBE-304). */
  readonly workspaceHoldHistory: WorkspaceHoldHistoryCounts;
  /** Workspace file versions past the Site's retention, deleted (KOBE-876, HI5). */
  readonly fileVersions: FileVersionPurgeCounts;
  /** Smart Starters not refreshed for 30 days, deleted (KOBE-893). */
  readonly smartStarters: SmartStarterPurgeCounts;
  /** Context-aware starter answers past their 24 h expiry, deleted (KOBE-1001). */
  readonly contextStarters: ContextStarterPurgeCounts;
  /** Workbench drafts past the window, deleted (KOBE-320). */
  readonly skillDrafts: DraftPurgeCounts;
  /** Copies of drafts and draft files kept for a released hold, deleted (KOBE-320). */
  readonly skillDraftHistory: { readonly rows: number };
  /** Test bundles of drafts that are gone, deleted (KOBE-323). */
  readonly skillDraftBundles: { readonly drafts: number };
  /** Finished skill eval runs past the window, and their objects (KOBE-325). */
  readonly skillEvals: EvalPurgeCounts;
  /** Rows of ever-growing tables past their configured periods (KOBE-741). */
  readonly tables: TableSweepCounts;
  /** A step failed (logged); the others still ran. */
  readonly failed: boolean;
  /** The steps that failed, by name (the background job record, KOBE-928). */
  readonly failedSteps: readonly string[];
}

export interface PassResult {
  readonly teams: readonly TeamPassResult[];
  /** Every team was visited (false: stopped early; the next check resumes). */
  readonly complete: boolean;
  /**
   * Site and portable semantic memories past the Site window (KOBE-386), once per new pass (a
   * resumed pass leaves them to the next one).
   */
  readonly siteMemory?: { readonly site: SitePurgeCounts; readonly portable: SitePurgeCounts };
  /** Per-person budget email counts of past days deleted (KOBE-786), once per new pass. */
  readonly budgetEmailCounts?: number;
  /** System health status changes older than 30 days deleted (KOBE-928, D8), once per new pass. */
  readonly healthTransitions?: number;
}

export interface PassDeps {
  readonly db: KaijuDb;
  /** Object storage for released keys; without it they stay queued. */
  readonly blobs?: BlobStore | undefined;
  /** Hours before an upload without a thread is deleted (KOBE-143); default 24. */
  readonly uploadOrphanHours?: number;
  /** Age before an orphaned staging or fork object is swept (KOBE-189); default 24 h. */
  readonly orphanGraceMs?: number;
  /** Commits kept per project at most (GV2/GV3); default `PROJECT_HISTORY_MAX_COMMITS`. */
  readonly projectHistoryMaxCommits?: number;
  /** Periods of the table sweeps (KOBE-741, chart `retention.sweeps`); absent: none run. */
  readonly tableSweeps?: TableSweepSettings | undefined;
  readonly logger: Logger;
}

type Reason = "retention" | "trash" | "offboarding";

/** The `retention.purged` audit writer for one reason (counts only; last write of the batch). */
export function purgeRecorder(teamId: string, reason: Reason, userId?: string) {
  return async (tx: KaijuTx, counts: PurgeBatchResult): Promise<void> => {
    await recordAudit(tx, {
      action: "retention.purged",
      actor: SYSTEM_ACTOR,
      teamId,
      target: {
        reason,
        threads: counts.threads,
        entries: counts.entries,
        runs: counts.runs,
        events: counts.events,
        blobs: counts.blobs,
        ...(counts.appResults > 0 ? { appResults: counts.appResults } : {}),
        ...(userId ? { userId } : {}),
      },
    });
  };
}

export function blobRecorder(teamId: string) {
  return async (tx: KaijuTx, counts: BlobDeletionCounts): Promise<void> => {
    await recordAudit(tx, {
      action: "retention.blobs_deleted",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { blobs: counts.blobs, kept: counts.kept },
    });
  };
}

function compactionRecorder(teamId: string) {
  return async (tx: KaijuTx, counts: CompactionCounts): Promise<void> => {
    await recordAudit(tx, {
      action: "retention.compacted",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { runs: counts.runs, events: counts.events },
    });
  };
}

function logOutcome(deps: PassDeps, teamId: string, step: string, outcome: PurgeOutcome): void {
  // Expected when a hold covers part of the team: the selection excludes held threads, so this
  // only happens when a guard caught something the selection missed. Logged without details.
  if (outcome.status === "held")
    deps.logger.warn({ teamId, step }, "retention purge skipped: held");
  // Not failures, but not complete either (KOBE-216): the next pass retries what is left.
  if (outcome.status === "busy")
    deps.logger.warn(
      { teamId, step, purged: outcome.counts.threads },
      "retention purge stopped early: a lock wait timed out or deadlocked",
    );
  if (outcome.status === "partial")
    deps.logger.warn(
      { teamId, step, purged: outcome.counts.threads, skipped: outcome.skipped },
      "retention purge left out threads whose forks are busy",
    );
}

/** The team's effective retention window in days (null: forever), read at the start of the step. */
async function windowDays(db: KaijuDb, teamId: string): Promise<number | null> {
  return withTeam(
    db,
    teamId,
    async (tx) =>
      PERIOD_DAYS[
        effectiveAt(await readTeamLayer(tx, teamId), await readMaximumLayer(tx), new Date())
      ],
  );
}

/** Memory past the window: deleted files first (all their versions), then superseded versions. */
async function purgeMemoryPastWindow(
  deps: PassDeps,
  teamId: string,
  stop: () => boolean,
): Promise<MemoryPurgeCounts> {
  const days = await windowDays(deps.db, teamId);
  if (days === null || !deps.blobs) return NO_MEMORY_PURGE;
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const docs = await purgeMemory(deps.db, teamId, deps.blobs, { kind: "docs", cutoff }, { stop });
  if (stop()) return docs;
  const versions = await purgeMemory(
    deps.db,
    teamId,
    deps.blobs,
    { kind: "versions", cutoff },
    { stop },
  );
  return {
    docs: docs.docs + versions.docs,
    versions: docs.versions + versions.versions,
    blobs: docs.blobs + versions.blobs,
  };
}

async function teamPass(
  deps: PassDeps,
  teamId: string,
  stop: () => boolean,
): Promise<TeamPassResult> {
  const { db, logger } = deps;
  let failed = false;
  const failedSteps: string[] = [];
  const step = async <T>(name: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      failed = true;
      failedSteps.push(name);
      logger.error({ err, teamId, step: name }, "retention step failed");
      return fallback;
    }
  };
  const run = async (selection: PurgeSelection, reason: Reason) => {
    const outcome = await purgeThreads(db, teamId, selection, purgeRecorder(teamId, reason), {
      stop,
    });
    logOutcome(deps, teamId, reason, outcome);
    return outcome.counts;
  };

  const trash = await step("trash", NO_PURGE, () => run({ kind: "trash" }, "trash"));
  // The period in force is read in every batch (a shortening still in its grace doesn't apply; a
  // lengthening mid-pass applies to the next batch).
  const retention = stop()
    ? NO_PURGE
    : await step("retention", NO_PURGE, () => run({ kind: "retention" }, "retention"));
  const memory = stop()
    ? NO_MEMORY_PURGE
    : await step("memory", NO_MEMORY_PURGE, () => purgeMemoryPastWindow(deps, teamId, stop));
  const semanticMemory = stop()
    ? NO_SEMANTIC_PURGE
    : await step("semantic_memory", NO_SEMANTIC_PURGE, async () => {
        const days = await windowDays(db, teamId);
        const cutoff = days === null ? null : new Date(Date.now() - days * 86_400_000);
        return purgeSemanticMemory(db, teamId, cutoff, { stop });
      });
  const memoryLearning = stop()
    ? NO_LEARNING_PURGE
    : await step("memory_learning", NO_LEARNING_PURGE, async () => {
        const days = await windowDays(db, teamId);
        const cutoff = days === null ? null : new Date(Date.now() - days * 86_400_000);
        return sweepMemoryLearning(db, teamId, cutoff, { stop });
      });
  const siteProposals = stop()
    ? NO_SITE_PROPOSAL_SWEEP
    : await step("site_proposals", NO_SITE_PROPOSAL_SWEEP, () =>
        sweepSiteProposals(db, teamId, { stop }),
      );
  const compacted = stop()
    ? { runs: 0, events: 0 }
    : await step("compaction", { runs: 0, events: 0 }, () =>
        compactRunEvents(db, teamId, compactionRecorder(teamId), { stop }),
      );
  const projectHistory = stop()
    ? NO_HISTORY_PRUNE
    : await step("project_history", NO_HISTORY_PRUNE, () =>
        pruneProjectHistory(db, teamId, {
          maxCommits: deps.projectHistoryMaxCommits ?? PROJECT_HISTORY_MAX_COMMITS,
          stop,
        }),
      );
  if (projectHistory.commits > 0) logger.info({ teamId, ...projectHistory }, "history pruned");
  const blobs =
    deps.blobs && !stop()
      ? await step("blobs", { blobs: 0, kept: 0 }, () =>
          deleteReleasedBlobs(db, teamId, deps.blobs as BlobStore, blobRecorder(teamId), {
            stop,
          }),
        )
      : { blobs: 0, kept: 0 };
  const uploads =
    deps.blobs && !stop()
      ? await step("uploads", { files: 0, bytes: 0 }, () =>
          expireOrphanUploads(
            db,
            teamId,
            deps.blobs as BlobStore,
            deps.uploadOrphanHours ?? DEFAULT_ORPHAN_HOURS,
            { stop },
          ),
        )
      : { files: 0, bytes: 0 };
  const orphans =
    deps.blobs && !stop()
      ? await step("orphans", NO_ORPHANS, () =>
          sweepOrphanObjects(db, teamId, deps.blobs as BlobStore, {
            stop,
            ...(deps.orphanGraceMs === undefined ? {} : { graceMs: deps.orphanGraceMs }),
          }),
        )
      : NO_ORPHANS;
  if (Object.values(orphans).some((n) => n > 0))
    logger.info({ teamId, ...orphans }, "orphans swept");
  const feedbackHistory = stop()
    ? { rows: 0 }
    : await step("feedback_history", { rows: 0 }, () =>
        purgeReleasedFeedbackHistory(db, teamId, { stop }),
      );
  const evalCases = stop()
    ? NO_EVAL_CASE_PURGE
    : await step("eval_cases", NO_EVAL_CASE_PURGE, async () => {
        const days = await windowDays(db, teamId);
        const cutoff = days === null ? null : new Date(Date.now() - days * 86_400_000);
        return purgeEvalCases(db, teamId, cutoff, { stop });
      });
  const workspaceHoldHistory = stop()
    ? { rows: 0 }
    : await step("workspace_hold_history", { rows: 0 }, () =>
        purgeReleasedWorkspaceHoldHistory(db, teamId, { stop }),
      );
  const fileVersions = stop()
    ? NO_FILE_VERSION_PURGE
    : await step("file_versions", NO_FILE_VERSION_PURGE, async () =>
        purgeExpiredFileVersions(db, teamId, await readFileVersionRetention(db), { stop }),
      );
  const smartStarters = stop()
    ? NO_SMART_STARTER_PURGE
    : await step("smart_starters", NO_SMART_STARTER_PURGE, () =>
        purgeStaleSmartStarters(db, teamId, { stop }),
      );
  const contextStarters = stop()
    ? NO_CONTEXT_STARTER_PURGE
    : await step("context_starters", NO_CONTEXT_STARTER_PURGE, () =>
        purgeExpiredContextStarters(db, teamId, { stop }),
      );
  const skillDrafts = stop()
    ? NO_DRAFT_PURGE
    : await step("skill_drafts", NO_DRAFT_PURGE, async () => {
        const days = await windowDays(db, teamId);
        const cutoff = days === null ? null : new Date(Date.now() - days * 86_400_000);
        return purgeSkillDrafts(db, teamId, cutoff, { stop });
      });
  const skillDraftHistory = stop()
    ? { rows: 0 }
    : await step("skill_draft_history", { rows: 0 }, () =>
        purgeReleasedDraftHistory(db, teamId, { stop }),
      );
  // After the draft purge, so a purged draft's test bundles (KOBE-323) go in the same pass.
  const skillDraftBundles =
    deps.blobs && !stop()
      ? await step("skill_draft_bundles", { drafts: 0 }, () =>
          sweepOrphanDraftBundles(db, deps.blobs as BlobStore, teamId, { stop }),
        )
      : { drafts: 0 };
  const skillEvals = stop()
    ? NO_EVAL_PURGE
    : await step("skill_evals", NO_EVAL_PURGE, async () => {
        const days = await windowDays(db, teamId);
        const cutoff = days === null ? null : new Date(Date.now() - days * 86_400_000);
        return purgeSkillEvals(db, deps.blobs, teamId, cutoff, { stop });
      });
  const tableSweeps = deps.tableSweeps;
  const tables =
    tableSweeps && !stop()
      ? await step("table_sweeps", NO_TABLE_SWEEP_COUNTS, () =>
          sweepTables(db, teamId, tableSweeps, {
            stop,
            onError: (table, err) => {
              failed = true;
              failedSteps.push("table_sweeps");
              logger.error({ err, teamId, step: "table_sweeps", table }, "retention step failed");
            },
          }),
        )
      : NO_TABLE_SWEEP_COUNTS;
  return {
    teamId,
    trash,
    retention,
    memory,
    semanticMemory,
    memoryLearning,
    siteProposals,
    compacted,
    projectHistory,
    blobs,
    uploads,
    orphans,
    feedbackHistory,
    evalCases,
    workspaceHoldHistory,
    fileVersions,
    smartStarters,
    contextStarters,
    skillDrafts,
    skillDraftHistory,
    skillDraftBundles,
    skillEvals,
    tables,
    failed,
    failedSteps: [...new Set(failedSteps)],
  };
}

export interface PassOptions {
  readonly budgetMs?: number;
  /** Stop early (e.g. the job's lock connection was lost). */
  readonly abort?: () => boolean;
  /** Resume after this team id (teams are visited in id order). */
  readonly after?: string | null;
  /** Called once a team is done (the job records its position, so a new pass resumes there). */
  readonly onTeamDone?: (teamId: string) => Promise<void>;
}

/** Site and portable semantic memory past the Site window (a failure is logged, never fatal). */
async function sitePass(
  deps: PassDeps,
  stop: () => boolean,
): Promise<NonNullable<PassResult["siteMemory"]>> {
  try {
    const { retention_days } = await readMemorySiteSettings(deps.db);
    return await purgeSiteSemanticMemory(deps.db, retention_days, { stop });
  } catch (err) {
    deps.logger.error({ err, step: "site_memory" }, "retention step failed");
    return { site: NO_SITE_PURGE, portable: NO_SITE_PURGE };
  }
}

/** Budget email counts of past days (KOBE-786; a failure is logged, never fatal). */
async function budgetEmailCountsPass(deps: PassDeps): Promise<number> {
  try {
    return await sweepBudgetEmailCounts(deps.db);
  } catch (err) {
    deps.logger.error({ err, step: "budget_email_counts" }, "retention step failed");
    return 0;
  }
}

/** System health transitions past 30 days (KOBE-928; a failure is logged, never fatal). */
async function healthTransitionsPass(deps: PassDeps): Promise<number> {
  try {
    return await sweepHealthTransitions(deps.db);
  } catch (err) {
    deps.logger.error({ err, step: "health_transitions" }, "retention step failed");
    return 0;
  }
}

/**
 * The background job record's retention jobs (KOBE-928, spec §5.4): each the team steps it covers.
 * A job fails (`partial`) when any of its steps failed for any team.
 */
export const RETENTION_RECORDED_JOBS: Readonly<Record<string, readonly string[]>> = {
  "retention-table-sweeps": ["table_sweeps"],
  "retention-file-versions": ["file_versions"],
  "retention-memory": ["memory", "semantic_memory", "memory_learning"],
};

/** One pass over the teams (the caller holds the job lock). Also called by tests. */
export async function runRetentionPass(
  deps: PassDeps,
  options: PassOptions = {},
): Promise<PassResult> {
  const deadline = Date.now() + (options.budgetMs ?? PASS_BUDGET_MS);
  const stop = () => Date.now() >= deadline || options.abort?.() === true;
  const after = options.after ?? null;
  const all = await deps.db
    .select({ id: teams.id })
    .from(teams)
    .where(and(teamStateIn(WORKING_TEAM_STATES), after === null ? undefined : gt(teams.id, after)))
    .orderBy(asc(teams.id));
  const siteMemory = after === null && !stop() ? await sitePass(deps, stop) : undefined;
  const budgetEmailCounts =
    after === null && !stop() ? await budgetEmailCountsPass(deps) : undefined;
  const healthTransitions =
    after === null && !stop() ? await healthTransitionsPass(deps) : undefined;
  const site = {
    ...(siteMemory ? { siteMemory } : {}),
    ...(budgetEmailCounts === undefined ? {} : { budgetEmailCounts }),
    ...(healthTransitions === undefined ? {} : { healthTransitions }),
  };
  const results: TeamPassResult[] = [];
  for (const { id } of all) {
    if (stop()) {
      deps.logger.warn("retention pass stopped early; the next check resumes it");
      return { teams: results, complete: false, ...site };
    }
    results.push(await teamPass(deps, id, stop));
    if (stop()) return { teams: results, complete: false, ...site };
    await options.onTeamDone?.(id);
  }
  return { teams: results, complete: true, ...site };
}

/** Whether a new pass is due at `now` given the last completed pass (see the module comment). */
export function passDue(last: Date | null, now: Date, hourUtc: number): boolean {
  if (last === null) return true;
  const since = now.getTime() - last.getTime();
  if (since >= 48 * HOUR_MS) return true;
  return since >= 20 * HOUR_MS && now.getUTCHours() === hourUtc;
}

async function readSetting(db: KaijuDb, key: string): Promise<string | undefined> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, key));
  return row?.value;
}

async function writeSetting(db: KaijuDb, key: string, value: string): Promise<void> {
  await db
    .insert(siteSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}

function parseDate(value: string | undefined): Date | null {
  const at = value ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** `""`: no pass open; `"start"`: open, no team done yet; a team id: open, resume after it. */
export const CURSOR_KEY = "retention.cursor";
/** When the open pass started (becomes `LAST_PASS_KEY` once it completes). */
export const STARTED_KEY = "retention.pass_started_at";

export interface RetentionJobOptions extends PassDeps {
  /** For the job's lock connection (session-level advisory lock). */
  readonly pool: Pick<pg.Pool, "connect">;
  /** UTC hour the nightly pass runs in (0–23). */
  readonly hourUtc: number;
  /** KAIJU_RETENTION_PAUSED (KOBE-243): no pass runs, whatever is due. */
  readonly paused?: boolean;
  readonly now?: () => Date;
  readonly budgetMs?: number;
  /** The background job record (KOBE-928): each completed pass's retention jobs. */
  readonly jobRuns?: JobRunRecorder;
}

/** `lost`: the lock connection failed mid-pass; the pass stopped and resumes on the next check. */
export type TickResult = "ran" | "busy" | "not_due" | "lost" | "paused";

export class RetentionJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private first: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<unknown> | undefined;

  constructor(private readonly options: RetentionJobOptions) {}

  /**
   * Takes the job lock and, when a pass is open (an earlier one stopped or crashed) or a new one is
   * due, runs it from where it stands. The lock is held by a session on a dedicated connection; if
   * that connection fails, the pass stops at once (another replica may take the lock).
   */
  async tick(force = false): Promise<TickResult> {
    const { pool, db, logger } = this.options;
    if (this.options.paused) return "paused";
    return withLockConnection(pool, async (lease) => {
      const client = lease.client;
      let lost = false;
      // A checked-out client without a listener would crash the process on a failover or an idle
      // kill (unhandled 'error').
      const onError = (err: Error) => {
        lost = true;
        logger.warn({ err }, "retention lock connection lost; stopping the pass");
      };
      client.on("error", onError);
      let locked = false;
      try {
        const res = await client.query<{ ok: boolean }>(
          "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok",
          [RETENTION_LOCK],
        );
        locked = res.rows[0]?.ok === true;
        if (!locked) return "busy";
        const now = this.options.now?.() ?? new Date();
        const cursor = (await readSetting(db, CURSOR_KEY)) ?? "";
        const open = cursor !== "";
        if (!open) {
          const last = parseDate(await readSetting(db, LAST_PASS_KEY));
          if (!force && !passDue(last, now, this.options.hourUtc)) return "not_due";
          await writeSetting(db, STARTED_KEY, now.toISOString());
          await writeSetting(db, CURSOR_KEY, "start");
        }
        const result = await runRetentionPass(this.options, {
          ...(this.options.budgetMs === undefined ? {} : { budgetMs: this.options.budgetMs }),
          abort: () => lost,
          after: open && cursor !== "start" ? cursor : null,
          onTeamDone: (id) => writeSetting(db, CURSOR_KEY, id),
        });
        if (lost) return "lost";
        if (result.complete) await this.recordJobs(result);
        if (result.complete) {
          await writeSetting(
            db,
            LAST_PASS_KEY,
            (await readSetting(db, STARTED_KEY)) ?? now.toISOString(),
          );
          await writeSetting(db, CURSOR_KEY, "");
        }
        const total = result.teams.reduce(
          (sum, t) => ({
            threads: sum.threads + t.trash.threads + t.retention.threads,
            runs: sum.runs + t.compacted.runs,
            blobs: sum.blobs + t.blobs.blobs,
            failed: sum.failed + (t.failed ? 1 : 0),
          }),
          { threads: 0, runs: 0, blobs: 0, failed: 0 },
        );
        logger.info(
          { teams: result.teams.length, complete: result.complete, ...total },
          "retention pass finished",
        );
        return "ran";
      } finally {
        let broken = lost;
        if (locked && !lost) {
          try {
            await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
              RETENTION_LOCK,
            ]);
          } catch (err) {
            // Never return a connection that may still hold the lock to the pool: close it, which
            // releases a session lock for sure.
            broken = true;
            logger.warn({ err }, "retention lock release failed; closing its connection");
          }
        }
        client.off("error", onError);
        lease.release(broken);
      }
    });
  }

  /** One record per retention job: succeeded, or failed (`partial`) when one of its steps failed. */
  private async recordJobs(result: PassResult): Promise<void> {
    const jobRuns = this.options.jobRuns;
    if (!jobRuns) return;
    const failed = new Set(result.teams.flatMap((t) => t.failedSteps));
    for (const [job, steps] of Object.entries(RETENTION_RECORDED_JOBS)) {
      const ok = !steps.some((s) => failed.has(s));
      await jobRuns.record(
        job,
        RETENTION_RECORDED_INTERVAL_S,
        ok ? { phase: "succeeded" } : { phase: "failed", errorClass: "partial" },
      );
    }
  }

  start(intervalMs: number = RETENTION_CHECK_INTERVAL_MS): void {
    if (this.options.paused) {
      this.options.logger.warn("retention is paused (KAIJU_RETENTION_PAUSED); no pass will run");
    }
    const run = () => {
      if (this.running) return;
      this.running = timeJob("retention", () => this.tick())
        .catch((err: unknown) => this.options.logger.error({ err }, "retention job failed"))
        .finally(() => {
          this.running = undefined;
        });
    };
    // Jittered first check, so replicas started together don't all race for the lock at once.
    this.first ??= setTimeout(run, Math.floor(Math.random() * 60_000));
    this.first.unref();
    this.timer ??= setInterval(run, intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = undefined;
    this.first = undefined;
    await this.running;
  }
}
