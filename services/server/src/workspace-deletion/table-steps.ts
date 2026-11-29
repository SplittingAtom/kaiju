import { DELETION_PLAN, quoteIdent, sql, type KaijuTx, type TeamTable } from "@kaiju/db";
import { queueProjectBlobs } from "../projects/tree.js";
import { DEFAULT_BATCH, purgeBatchInTx, uuidArray } from "../retention/purge.js";
import { StepError } from "./progress.js";

/**
 * One batch of a table step of a Workspace's deletion (KOBE-793, spec delete-workspace §5.7 steps
 * 2-11), inside the job's `withTeam` transaction, which already holds the legal-hold lock and has
 * checked that no hold covers the Workspace. Every batch is idempotent: it deletes at most `limit`
 * rows of the team (threads: the purge's own `DEFAULT_BATCH`) and says whether the table is done.
 * The table order is the deletion plan's (packages/db deletion-plan.ts), checked against the FK
 * graph by its DB test.
 */
export interface BatchResult {
  /** Rows deleted (the table's own; threads: with their entries, runs, events and app results). */
  readonly rows: number;
  /** Nothing of the table is left for this step. */
  readonly done: boolean;
  /** Rows another transaction holds: try again on the next tick (not a failure). */
  readonly busy?: boolean;
}

export type TableBatch = (tx: KaijuTx, teamId: string, limit: number) => Promise<BatchResult>;

/** Rows per batch for a table (§5.7: at most 5,000). */
export const BATCH_ROWS = 5_000;
/** Projects per batch: each cascades its files, commits and tree entries. */
const PROJECTS_PER_BATCH = 20;
/** Agents per batch: each goes with all its versions. */
const AGENTS_PER_BATCH = 200;

/**
 * Done only when the batch picked fewer than `limit` rows and deleted every one it picked: a row
 * changed between the pick and the delete (its ctid moved) is left for another batch (review L1).
 */
const doneWhen = (picked: number, rows: number, limit: number) => picked < limit && rows === picked;

const pickedAndGone = async (
  tx: KaijuTx,
  query: ReturnType<typeof sql>,
): Promise<{ picked: number; rows: number }> => {
  const res = await tx.execute<{ picked: number; n: number }>(query);
  return { picked: Number(res.rows[0]?.picked ?? 0), rows: Number(res.rows[0]?.n ?? 0) };
};

const countOf = async (tx: KaijuTx, query: ReturnType<typeof sql>): Promise<number> => {
  const res = await tx.execute<{ n: number }>(query);
  return Number(res.rows[0]?.n ?? 0);
};

/** Deletes up to `limit` of the team's rows of `table` (any order: nothing else points at them). */
function plainBatch(table: TeamTable): TableBatch {
  const t = sql.raw(quoteIdent(table));
  return async (tx, teamId, limit) => {
    const { picked, rows } = await pickedAndGone(
      tx,
      sql`WITH picked AS (SELECT ctid FROM ${t} WHERE team_id = ${teamId} LIMIT ${limit}),
          gone AS (
            DELETE FROM ${t} WHERE team_id = ${teamId} AND ctid IN (SELECT ctid FROM picked)
            RETURNING 1)
          SELECT (SELECT count(*) FROM picked)::int AS picked, count(*)::int AS n FROM gone`,
    );
    return { rows, done: doneWhen(picked, rows, limit) };
  };
}

/**
 * Files: their thread-tree object keys are queued for the blob deleter with the batch (as the
 * purge does), then the rows go. Keys of files outside a thread are left to the prefix sweep
 * (DW-7), which lists the whole team prefix anyway.
 */
const filesBatch: TableBatch = async (tx, teamId, limit) => {
  const { picked, rows } = await pickedAndGone(
    tx,
    sql`WITH picked AS (
          SELECT ctid, blob_ref, thread_id FROM files WHERE team_id = ${teamId} LIMIT ${limit}),
        queued AS (
          INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
          SELECT DISTINCT ON (p.blob_ref) ${teamId}::uuid, p.blob_ref, t.id, t.owner_user_id
            FROM picked p JOIN threads t ON t.team_id = ${teamId} AND t.id = p.thread_id
          ON CONFLICT (team_id, key) DO NOTHING),
        gone AS (
          DELETE FROM files WHERE team_id = ${teamId} AND ctid IN (SELECT ctid FROM picked)
          RETURNING 1)
        SELECT (SELECT count(*) FROM picked)::int AS picked, count(*)::int AS n FROM gone`,
  );
  return { rows, done: doneWhen(picked, rows, limit) };
};

/**
 * The folder of a draft's test bundles as the deletion queues it (KOBE-794): relative to the
 * site's key prefix, `skills/drafts/<team>/<draft>/`, with `thread_id` = the draft id. No row
 * holds a bundle key, so the folder is recorded; the object storage step deletes it before its
 * drain (`object-storage.ts`).
 */
export const draftFolder = (teamId: string, draftId: string) =>
  `skills/drafts/${teamId}/${draftId}/`;

/** Skill drafts: each draft's bundle folder is queued with the batch, then the rows go. */
const draftsBatch: TableBatch = async (tx, teamId, limit) => {
  const { picked, rows } = await pickedAndGone(
    tx,
    sql`WITH picked AS (
          SELECT ctid, id, owner_user_id FROM skill_drafts WHERE team_id = ${teamId} LIMIT ${limit}),
        queued AS (
          INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
          SELECT ${teamId}::uuid,
                 'skills/drafts/' || ${teamId}::text || '/' || p.id::text || '/', p.id, p.owner_user_id
            FROM picked p
          ON CONFLICT (team_id, key) DO NOTHING),
        gone AS (
          DELETE FROM skill_drafts WHERE team_id = ${teamId} AND ctid IN (SELECT ctid FROM picked)
          RETURNING 1)
        SELECT (SELECT count(*) FROM picked)::int AS picked, count(*)::int AS n FROM gone`,
  );
  return { rows, done: doneWhen(picked, rows, limit) };
};

/** Artifacts with their versions (cascade); the versions' keys queued first. */
const artifactsBatch: TableBatch = async (tx, teamId, limit) => {
  const { picked, rows } = await pickedAndGone(
    tx,
    sql`WITH picked AS (
          SELECT id, thread_id FROM artifacts WHERE team_id = ${teamId} LIMIT ${limit}),
        queued AS (
          INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
          SELECT DISTINCT ON (v.blob_ref) ${teamId}::uuid, v.blob_ref, t.id, t.owner_user_id
            FROM artifact_versions v
            JOIN picked p ON p.id = v.artifact_id
            JOIN threads t ON t.team_id = ${teamId} AND t.id = p.thread_id
           WHERE v.team_id = ${teamId} AND v.blob_ref IS NOT NULL
          ON CONFLICT (team_id, key) DO NOTHING),
        gone AS (
          DELETE FROM artifacts WHERE team_id = ${teamId} AND id IN (SELECT id FROM picked)
          RETURNING 1)
        SELECT (SELECT count(*) FROM picked)::int AS picked, count(*)::int AS n FROM gone`,
  );
  return { rows, done: doneWhen(picked, rows, limit) };
};

/**
 * Every thread of the team (`{ kind: "team" }`, Trash included) through the retention purge:
 * entries, runs, run events, approvals and the other thread rows go by cascade, blob keys are
 * queued, memory evidence quotes are scrubbed. A thread with a pending run is skipped by the
 * purge; the job cancels runs before this step, so one left over is a failure (retried).
 */
const threadsBatch: TableBatch = async (tx, teamId) => {
  const r = await purgeBatchInTx(tx, teamId, { kind: "team" }, DEFAULT_BATCH, async () => {
    // The step's audit row is the job's `step_completed`; nothing per batch.
  });
  const rows = r.threads + r.entries + r.runs + r.events + r.appResults;
  if (r.threads === 0 && (r.more || r.locked > 0 || r.skipped.length > 0)) {
    return { rows, done: false, busy: true };
  }
  if (r.more || r.locked > 0 || r.skipped.length > 0) return { rows, done: false };
  const left = await countOf(
    tx,
    sql`SELECT count(*)::int AS n FROM threads WHERE team_id = ${teamId}`,
  );
  if (left > 0) {
    throw new StepError(`${left} threads with a queued or running run are left; retrying`);
  }
  return { rows, done: true };
};

/**
 * Projects by id: each project's object keys (tree entries and live files) are queued for the
 * blob deleter under the project-key rule (`queueProjectBlobs`), then the project goes with its
 * members, files, commits, tree entries, checkouts and working copies (cascade).
 */
const projectsBatch: TableBatch = async (tx, teamId) => {
  const picked = await tx.execute<{ id: string; created_by: string }>(sql`
    SELECT id, created_by FROM projects WHERE team_id = ${teamId}
     ORDER BY id LIMIT ${PROJECTS_PER_BATCH}`);
  for (const p of picked.rows) {
    const keys = await tx.execute<{ key: string }>(sql`
      SELECT e.blob_ref AS key FROM project_tree_entries e
        JOIN project_commits c ON c.team_id = e.team_id AND c.id = e.commit_id
       WHERE c.team_id = ${teamId} AND e.team_id = ${teamId} AND c.project_id = ${p.id}
      UNION
      SELECT f.blob_ref FROM project_files f
       WHERE f.team_id = ${teamId} AND f.project_id = ${p.id} AND f.blob_ref IS NOT NULL`);
    await queueProjectBlobs(
      tx,
      teamId,
      p.id,
      p.created_by,
      keys.rows.map((k) => k.key),
    );
  }
  const ids = picked.rows.map((p) => p.id);
  if (ids.length === 0) return { rows: 0, done: true };
  const rows = await countOf(
    tx,
    sql`WITH gone AS (
          DELETE FROM projects WHERE team_id = ${teamId} AND id = ANY(${uuidArray(ids)})
          RETURNING 1)
        SELECT count(*)::int AS n FROM gone`,
  );
  return { rows, done: ids.length < PROJECTS_PER_BATCH };
};

/**
 * Semantic memory items: `superseded_by` points at the newer item with NO ACTION, so a batch takes
 * only items no remaining item points at (oldest first along each chain); versions and embeddings
 * go with them. A batch that finds rows but none it may delete means a cycle: a failure.
 */
const memoryItemsBatch: TableBatch = async (tx, teamId, limit) => {
  const rows = await countOf(
    tx,
    sql`WITH gone AS (
          DELETE FROM semantic_memory_items i
           WHERE i.team_id = ${teamId} AND i.id IN (
             SELECT x.id FROM semantic_memory_items x
              WHERE x.team_id = ${teamId}
                AND NOT EXISTS (
                  SELECT 1 FROM semantic_memory_items o
                   WHERE o.team_id = ${teamId} AND o.superseded_by = x.id)
              LIMIT ${limit})
          RETURNING 1)
        SELECT count(*)::int AS n FROM gone`,
  );
  if (rows > 0) return { rows, done: false };
  const left = await countOf(
    tx,
    sql`SELECT count(*)::int AS n FROM semantic_memory_items WHERE team_id = ${teamId}`,
  );
  if (left > 0) throw new StepError("semantic memory items point at each other in a cycle");
  return { rows: 0, done: true };
};

/** An agent and its versions in one statement (the keys point both ways with NO ACTION). */
const agentsBatch: TableBatch = async (tx, teamId) => {
  const rows = await countOf(
    tx,
    sql`WITH picked AS (
          SELECT id FROM team_agents WHERE team_id = ${teamId} LIMIT ${AGENTS_PER_BATCH}),
        versions AS (
          DELETE FROM team_agent_versions
           WHERE team_id = ${teamId} AND agent_id IN (SELECT id FROM picked)),
        gone AS (
          DELETE FROM team_agents WHERE team_id = ${teamId} AND id IN (SELECT id FROM picked)
          RETURNING 1)
        SELECT count(*)::int AS n FROM gone`,
  );
  return { rows, done: rows < AGENTS_PER_BATCH };
};

const CUSTOM: Partial<Record<TeamTable, TableBatch>> = {
  files: filesBatch,
  artifacts: artifactsBatch,
  threads: threadsBatch,
  projects: projectsBatch,
  semantic_memory_items: memoryItemsBatch,
  team_agents: agentsBatch,
  skill_drafts: draftsBatch,
};

/** The batch for a table the plan has a step delete itself. */
export function tableBatch(table: TeamTable): TableBatch {
  const custom = CUSTOM[table];
  if (custom) return custom;
  const plan = DELETION_PLAN[table];
  if (plan.kind !== "batch-delete") {
    throw new Error(`workspace deletion: ${table} is ${plan.kind} and has no batch`);
  }
  return plainBatch(table);
}
