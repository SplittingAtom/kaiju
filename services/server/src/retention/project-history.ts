import { lockLegalHolds, SYSTEM_ACTOR, sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { saveModeOf } from "../projects/save-mode.js";
import { historyKeep, type HistoryKeep } from "../projects/storage.js";
import type { ProjectRow } from "../projects/access.js";
import { dropCommits } from "../projects/file-versions.js";
import { queueProjectBlobs, refreshProjectStorage } from "../projects/tree.js";

/**
 * Project history retention (KOBE-579, Workspaces GV3; KOBE-1200, Shared Folders SV6) in the
 * retention job. What a version is kept by depends on how the project saves:
 *  - Review changes: the newest `PROJECT_HISTORY_MAX_COMMITS` (a chart value), as before.
 *  - Save directly (shared folders, and projects in that mode): by time, with no cap. Every version
 *    that was the current one at some moment of the last 30 days, and then the last version of each
 *    day that was current at some moment of the last 365. So age counts from when a version was
 *    replaced, not from when it was saved: an old file overwritten today can be restored for 30
 *    days. A day is a UTC day, by `created_at`.
 *  - For 30 days after a project changes mode: a version goes only if both rules let it go, so
 *    switching never costs history overnight. The audit log says when it changed.
 * The Workspace's own rule (`projects.history_keep`: all, the newest N, or the last N days) applies
 * on top when it keeps less.
 *
 * Never the head, never a commit a checkout is based on (the database refuses both too), and
 * nothing while a legal hold covers the workspace (any hold in the team: project history's rule;
 * the 0200 guard refuses the delete as well). Objects no remaining commit or head file names are
 * queued for the blob deleter (`retention_blob_deletions`, after its grace period), which checks
 * again that no workspace row names them. Oldest first, in transactions of {@link PRUNE_BATCH}
 * versions, {@link PRUNE_BATCHES} at most per project and pass; the next pass goes on. Each is
 * audited `project.history_pruned` with the counts (system actor). The current files never change.
 * A Repo, and a project with a conversion running or failed, is left alone (KOBE-765).
 */

/** SV6: days every version stays after it was replaced; also the grace after a change of mode. */
export const KEEP_ALL_DAYS = 30;
/** SV6: days the last version of each day stays after it was replaced. */
export const KEEP_DAILY_DAYS = 365;
/**
 * Versions dropped in one transaction. It holds the project row, so saves wait for it: about a
 * second in a history of 36,500 versions.
 */
export const PRUNE_BATCH = 250;
export const PRUNE_BATCHES = 40;
const DAY_MS = 86_400_000;

export interface HistoryPruneCounts {
  readonly projects: number;
  readonly commits: number;
  /** Stored file versions that went: rows only the pruned commits had (KOBE-1199). */
  readonly treeEntries: number;
  readonly blobsQueued: number;
}

export const NO_HISTORY_PRUNE: HistoryPruneCounts = {
  projects: 0,
  commits: 0,
  treeEntries: 0,
  blobsQueued: 0,
};

type Rule = "commits" | "days" | "hard_cap" | "time";

async function teamHeld(tx: KaijuTx, teamId: string): Promise<boolean> {
  const res = await tx.execute<{ held: boolean }>(
    sql`SELECT public.memory_legal_hold_covers(${teamId}, NULL) AS held`,
  );
  return res.rows[0]?.held === true;
}

const daysAgo = (now: Date, days: number) =>
  sql`${new Date(now.getTime() - days * DAY_MS).toISOString()}::timestamptz`;

/** The highest seq the Workspace's rule lets go (0 = nothing). */
async function settingCutoff(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  headSeq: number,
  keep: HistoryKeep,
  now: Date,
): Promise<number> {
  if (keep.mode === "all") return 0;
  if (keep.mode === "commits") return headSeq - keep.n;
  const res = await tx.execute<{ seq: number | null }>(sql`
    SELECT max(seq) AS seq FROM project_commits
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND seq < ${headSeq}
       AND created_at < ${daysAgo(now, keep.n)}`);
  return Number(res.rows[0]?.seq ?? 0);
}

/** Whether the project changed its save mode in the last {@link KEEP_ALL_DAYS} days. */
async function changedMode(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  now: Date,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM audit_log
     WHERE team_id = ${teamId} AND action = 'project.save_mode_changed'
       AND target ->> 'projectId' = ${projectId} AND at >= ${daysAgo(now, KEEP_ALL_DAYS)}
     LIMIT 1`);
  return res.rows.length > 0;
}

interface Doomed {
  readonly ids: readonly string[];
  /** Some of them go by the Workspace's rule alone. */
  readonly bySetting: boolean;
}

/** The oldest versions the rules let go, at most {@link PRUNE_BATCH}. */
async function doomedVersions(
  tx: KaijuTx,
  teamId: string,
  project: { readonly id: string; readonly headId: string; readonly headSeq: number },
  rule: "hard_cap" | "time" | "both",
  settingSeq: number,
  maxCommits: number,
  now: Date,
): Promise<Doomed> {
  const byCap = sql`v.seq <= ${project.headSeq - maxCommits}`;
  // `replaced_at`: when the next kept version was saved. Null only for the head.
  const byTime = sql`(v.replaced_at < ${daysAgo(now, KEEP_ALL_DAYS)}
    AND (v.seq < v.last_of_day OR v.replaced_at < ${daysAgo(now, KEEP_DAILY_DAYS)}))`;
  const own = { hard_cap: byCap, time: byTime, both: sql`(${byCap} AND ${byTime})` }[rule];
  const res = await tx.execute<{ id: string; own: boolean }>(sql`
    SELECT v.id, ${own} AS own FROM (
      SELECT id, seq, lead(created_at) OVER (ORDER BY seq) AS replaced_at,
             max(seq) OVER (PARTITION BY (created_at AT TIME ZONE 'UTC')::date) AS last_of_day
        FROM project_commits
       WHERE team_id = ${teamId} AND project_id = ${project.id}) v
     WHERE v.id <> ${project.headId} AND (v.seq <= ${settingSeq} OR ${own})
       AND NOT EXISTS (SELECT 1 FROM project_checkouts k
                        WHERE k.team_id = ${teamId} AND k.project_id = ${project.id}
                          AND k.base_commit_id = v.id)
     ORDER BY v.seq LIMIT ${PRUNE_BATCH}`);
  return { ids: res.rows.map((r) => r.id), bySetting: res.rows.some((r) => !r.own) };
}

/** One batch of one project, in its own transaction under the project row lock. */
async function pruneBatch(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  keep: HistoryKeep,
  maxCommits: number,
  now: Date,
): Promise<HistoryPruneCounts> {
  await lockLegalHolds(tx);
  if (await teamHeld(tx, teamId)) return NO_HISTORY_PRUNE;
  const head = await tx.execute<{
    id: string;
    seq: number;
    created_by: string;
    kind: ProjectRow["kind"];
    save_mode: ProjectRow["saveMode"];
    recent: boolean;
  }>(sql`
    SELECT c.id, c.seq, p.created_by, p.kind, p.save_mode,
           c.created_at >= ${daysAgo(now, 2)} AS recent
      FROM projects p
      JOIN project_commits c ON c.team_id = p.team_id AND c.id = p.head_commit_id
     WHERE p.team_id = ${teamId} AND p.id = ${projectId}
       -- KOBE-765: a Repo keeps its Kaiju history as it was (G17: the host's history is the
       -- record, so Kaiju's cap no longer applies), and a conversion's history never moves.
       AND p.kind <> 'repo'
       AND NOT EXISTS (SELECT 1 FROM git_conversions g
                        WHERE g.team_id = p.team_id AND g.project_id = p.id
                          AND g.status IN ('running', 'failed'))
       FOR UPDATE OF p`);
  const h = head.rows[0];
  if (!h) return NO_HISTORY_PRUNE;
  const own =
    saveModeOf({ kind: h.kind, saveMode: h.save_mode }) === "direct" ? "time" : "hard_cap";
  const both = h.kind === "project" && (await changedMode(tx, teamId, projectId, now));
  const headSeq = Number(h.seq);
  const settingSeq = await settingCutoff(tx, teamId, projectId, headSeq, keep, now);
  const doomed = await doomedVersions(
    tx,
    teamId,
    { id: projectId, headId: h.id, headSeq },
    both ? "both" : own,
    settingSeq,
    maxCommits,
    now,
  );
  if (doomed.ids.length === 0) {
    // Saves change the storage counters by their difference (KOBE-1199): count a project that was
    // saved to since about the last pass from scratch, so an error would not last.
    if (h.recent) await refreshProjectStorage(tx, teamId, projectId);
    return NO_HISTORY_PRUNE;
  }
  const gone = await dropCommits(tx, teamId, projectId, doomed.ids);
  await queueProjectBlobs(tx, teamId, projectId, h.created_by, gone.released);
  await refreshProjectStorage(tx, teamId, projectId);
  const counts = {
    projects: 1,
    commits: gone.commits.length,
    treeEntries: gone.entries,
    blobsQueued: gone.released.length,
  };
  const rule: Rule = doomed.bySetting && keep.mode !== "all" ? keep.mode : own;
  await recordAudit(tx, {
    action: "project.history_pruned",
    actor: SYSTEM_ACTOR,
    teamId,
    target: {
      projectId,
      commits: counts.commits,
      treeEntries: counts.treeEntries,
      blobsQueued: counts.blobsQueued,
      rule,
    },
  });
  return counts;
}

/** The team's sweep: every project with more than one commit. */
export async function pruneProjectHistory(
  db: KaijuDb,
  teamId: string,
  options: { readonly maxCommits: number; readonly stop?: () => boolean; readonly now?: Date },
): Promise<HistoryPruneCounts> {
  const now = options.now ?? new Date();
  const { keep, projects, held } = await withTeam(db, teamId, async (tx) => ({
    held: await teamHeld(tx, teamId),
    keep: await historyKeep(tx, teamId),
    projects: (
      await tx.execute<{ project_id: string }>(sql`
        SELECT project_id FROM project_commits WHERE team_id = ${teamId}
         GROUP BY project_id HAVING count(*) > 1 ORDER BY project_id`)
    ).rows.map((r) => r.project_id),
  }));
  if (held) return NO_HISTORY_PRUNE;
  let total = NO_HISTORY_PRUNE;
  for (const projectId of projects) {
    if (options.stop?.()) break;
    for (let batch = 0; batch < PRUNE_BATCHES && !options.stop?.(); batch += 1) {
      const done = await withTeam(db, teamId, (tx) =>
        pruneBatch(tx, teamId, projectId, keep, options.maxCommits, now),
      );
      total = {
        projects: total.projects + (batch === 0 ? done.projects : 0),
        commits: total.commits + done.commits,
        treeEntries: total.treeEntries + done.treeEntries,
        blobsQueued: total.blobsQueued + done.blobsQueued,
      };
      if (done.commits < PRUNE_BATCH) break;
    }
  }
  return total;
}
