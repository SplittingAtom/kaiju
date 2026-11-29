import { auditTimeout } from "./locks.js";
import {
  BLOB_REF_COLUMNS,
  isLegalHoldViolation,
  isLockConflict,
  JOB_STATEMENT_TIMEOUT,
  lockLegalHolds,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { PERIOD_DAYS, TRASH_RETENTION_DAYS, effectiveAt } from "./periods.js";
import { readMaximumLayer, readTeamLayer } from "./settings.js";
import { BATCH_SCRUB, scrubEvidenceInTx } from "./semantic-memory.js";

/**
 * Hard purge of threads (spec D18, KOBE-18): everything a thread owns goes with it — entries, runs,
 * run events, approvals and other thread-scoped rows by `ON DELETE CASCADE`, and the object-store
 * keys of thread-owned blob columns (`BLOB_REF_COLUMNS` with `thread: true`) are queued in
 * `retention_blob_deletions` in the same transaction (deleted from S3 later by `blobs.ts`).
 *
 * Each batch is one short team transaction that follows the KOBE-17 contract:
 *  1. `lockLegalHolds(tx)` first (an approval waits for it; later purges see the hold);
 *  2. held threads are never selected (`legal_hold_covers`); the delete guards back that up;
 *  3. a KH001 from the database means "held": the batch rolls back and the caller skips;
 *  4. the audit event is the transaction's last write.
 * Threads with a queued or active run are skipped (the next pass retries), and rows another
 * transaction holds are skipped (`SKIP LOCKED`), so a purge never waits on a live conversation.
 * That includes a source's forks (KOBE-215/216): deleting a source clears its forks' link
 * (`ON DELETE SET NULL`), which locks each fork's row. The batch locks those forks first, with
 * `SKIP LOCKED`, and leaves out every source whose forks it could not all lock (a run on the fork
 * holds its row); the next pass retries it, and the loop ends `partial`, not `done`. Should a lock
 * still time out or deadlock (55P03, 40P01), the loop stops as `busy`: nothing is lost, and the
 * next pass continues.
 */

/** Which threads a batch purges. */
export type PurgeSelection =
  /** In Trash for more than 30 days (D18 soft delete), or asked to be deleted for good. */
  | { readonly kind: "trash" }
  /**
   * Live threads with no activity for the team's effective retention period, read again in every
   * batch's transaction (a lengthening mid-pass applies to the next batch; forever: none).
   */
  | { readonly kind: "retention" }
  /** Every thread a user owns in the team (offboarding, KOBE-28). */
  | { readonly kind: "user"; readonly userId: string }
  /** One thread of the owner's Trash ("Delete forever"). */
  | { readonly kind: "thread"; readonly threadId: string; readonly ownerUserId: string }
  /**
   * Every thread of the team, Trash included: the Workspace's deletion (KOBE-793, spec
   * delete-workspace §5.7 step 3). Held threads and threads with a pending run are still skipped
   * here; the deletion job halts on a hold and cancels runs first.
   */
  | { readonly kind: "team" };

export interface PurgeCounts {
  readonly threads: number;
  readonly entries: number;
  readonly runs: number;
  readonly events: number;
  /** Object-store keys queued for deletion. */
  readonly blobs: number;
  /** MCP Apps results (KOBE-438, MA10: counted in the audited purge). */
  readonly appResults: number;
}

export const NO_PURGE: PurgeCounts = {
  threads: 0,
  entries: 0,
  runs: 0,
  events: 0,
  blobs: 0,
  appResults: 0,
};

export interface BatchLimits {
  /** Threads per batch. */
  readonly threads: number;
  /** Entries per batch (one large thread still goes alone). */
  readonly entries: number;
}

export const DEFAULT_BATCH: BatchLimits = { threads: 50, entries: 20_000 };

/** How long a purge waits for a row lock before giving up on the batch (55P03). */
const LOCK_TIMEOUT = "5s";

const PENDING_RUN_STATUSES = sql.raw(`'queued', 'running', 'waiting_approval'`);
const TRASH_INTERVAL = sql.raw(`interval '${TRASH_RETENTION_DAYS} days'`);

function predicate(selection: PurgeSelection, retentionDays: number) {
  switch (selection.kind) {
    case "trash":
      return sql`t.deleted_at IS NOT NULL AND t.deleted_at <= now() - ${TRASH_INTERVAL}`;
    case "retention":
      // Live threads only: a thread in Trash keeps its full 30 days (the "trash" selection).
      return sql`t.deleted_at IS NULL
        AND t.last_activity_at < now() - make_interval(days => ${retentionDays})`;
    case "user":
      return sql`t.owner_user_id = ${selection.userId}`;
    case "thread":
      return sql`t.id = ${selection.threadId} AND t.owner_user_id = ${selection.ownerUserId}
        AND t.deleted_at IS NOT NULL`;
    case "team":
      return sql`TRUE`;
  }
}

function order(selection: PurgeSelection) {
  switch (selection.kind) {
    case "trash":
      return sql`t.deleted_at`;
    case "retention":
      return sql`t.last_activity_at`;
    default:
      return sql`t.id`;
  }
}

/** `ARRAY[$1, $2, …]::uuid[]` (ids read from the database). */
export function uuidArray(ids: readonly string[]) {
  return sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
}

type Candidate = {
  readonly id: string;
  readonly owner_user_id: string;
  readonly last_entry_seq: number;
};

/** Candidates under the batch limits: the first always, then while the entry budget lasts. */
function withinBudget(rows: readonly Candidate[], limits: BatchLimits): Candidate[] {
  const picked: Candidate[] = [];
  let entries = 0;
  for (const row of rows) {
    if (picked.length > 0 && entries + row.last_entry_seq > limits.entries) break;
    picked.push(row);
    entries += row.last_entry_seq;
  }
  return picked;
}

const num = (value: unknown): number => Number(value ?? 0);

/** Queues the object keys of the threads' thread-owned blob columns; returns how many were new. */
async function queueBlobs(tx: KaijuTx, teamId: string, ids: readonly string[]): Promise<number> {
  let queued = 0;
  for (const ref of BLOB_REF_COLUMNS.filter((r) => r.thread)) {
    const table = sql.identifier(ref.table);
    const column = sql.identifier(ref.column);
    const res = await tx.execute(sql`
      INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
      SELECT DISTINCT ON (x.${column}) x.team_id, x.${column}, t.id, t.owner_user_id
        FROM ${table} x
        JOIN threads t ON t.team_id = x.team_id AND t.id = x.thread_id
       WHERE x.team_id = ${teamId} AND t.team_id = ${teamId}
         AND x.thread_id = ANY(${uuidArray(ids)}) AND x.${column} IS NOT NULL
      ON CONFLICT (team_id, key) DO NOTHING`);
    queued += res.rowCount ?? 0;
  }
  return queued;
}

/** What deleting the threads takes with it (for the audit event; counts only). */
async function countOwned(tx: KaijuTx, teamId: string, ids: readonly string[]) {
  const res = await tx.execute<{
    entries: string;
    runs: string;
    events: string;
    app_results: string;
  }>(sql`
    SELECT
      (SELECT count(*) FROM thread_entries e
        WHERE e.team_id = ${teamId} AND e.thread_id = ANY(${uuidArray(ids)})) AS entries,
      (SELECT count(*) FROM runs r
        WHERE r.team_id = ${teamId} AND r.thread_id = ANY(${uuidArray(ids)})) AS runs,
      (SELECT count(*) FROM run_events v
         JOIN runs r ON r.team_id = v.team_id AND r.id = v.run_id
        WHERE v.team_id = ${teamId} AND r.team_id = ${teamId}
          AND r.thread_id = ANY(${uuidArray(ids)})) AS events,
      (SELECT count(*) FROM thread_app_results a
        WHERE a.team_id = ${teamId} AND a.thread_id = ANY(${uuidArray(ids)})) AS app_results`);
  const row = res.rows[0];
  return {
    entries: num(row?.entries),
    runs: num(row?.runs),
    events: num(row?.events),
    appResults: num(row?.app_results),
  };
}

/**
 * Locks the forks of the picked sources (`FOR NO KEY UPDATE SKIP LOCKED`, the lock the source's
 * `ON DELETE SET NULL` would wait for) and returns the sources whose forks were not all locked.
 * Forks this batch picked itself are already its own rows. A new fork can't appear meanwhile: its
 * foreign-key check needs a share lock on the source, which this batch holds `FOR UPDATE`.
 */
async function sourcesWithBusyForks(
  tx: KaijuTx,
  teamId: string,
  sources: readonly string[],
): Promise<string[]> {
  if (sources.length === 0) return [];
  const res = await tx.execute<{ source: string }>(sql`
    WITH locked AS (
      SELECT f.id FROM threads f
       WHERE f.team_id = ${teamId} AND f.forked_from_thread_id = ANY(${uuidArray(sources)})
       ORDER BY f.id
       FOR NO KEY UPDATE SKIP LOCKED)
    SELECT f.forked_from_thread_id AS source FROM threads f
      LEFT JOIN locked l ON l.id = f.id
     WHERE f.team_id = ${teamId} AND f.forked_from_thread_id = ANY(${uuidArray(sources)})
     GROUP BY f.forked_from_thread_id
    HAVING count(l.id) < count(*)`);
  return res.rows.map((r) => r.source);
}

export interface PurgeBatchResult extends PurgeCounts {
  /** The threads purged (ids). */
  readonly threadIds: readonly string[];
  /** Picked sources left out because another transaction holds one of their forks. */
  readonly skipped: readonly string[];
  /** More candidates may remain (the batch was full). */
  readonly more: boolean;
  /** Candidates another transaction held (`SKIP LOCKED` passed them over): left for later. */
  readonly locked: number;
}

/** Threads the batch's query would have picked but for a lock (a plain read is not blocked). */
async function lockedCandidates(
  tx: KaijuTx,
  teamId: string,
  selection: PurgeSelection,
  retentionDays: number,
  seen: readonly string[],
): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    SELECT count(*) AS n FROM threads t
     WHERE t.team_id = ${teamId} AND ${predicate(selection, retentionDays)}
       ${seen.length > 0 ? sql`AND NOT (t.id = ANY(${uuidArray(seen)}))` : sql``}
       AND NOT public.legal_hold_covers(t.team_id, t.owner_user_id)
       AND NOT EXISTS (
         SELECT 1 FROM runs r
          WHERE r.team_id = t.team_id AND r.thread_id = t.id
            AND r.status IN (${PENDING_RUN_STATUSES}))`);
  return Number(res.rows[0]?.n ?? 0);
}

/**
 * One purge batch in the team's transaction. `record` writes the audit event (last write) when
 * something was purged. Throws on database errors; `isLegalHoldViolation(err)` means held.
 */
export async function purgeBatchInTx(
  tx: KaijuTx,
  teamId: string,
  selection: PurgeSelection,
  limits: BatchLimits,
  record: (tx: KaijuTx, counts: PurgeBatchResult) => Promise<void>,
  /** Sources an earlier batch of this loop left out (busy forks): not picked again. */
  exclude: readonly string[] = [],
): Promise<PurgeBatchResult> {
  // Before the hold lock: a pending hold approval must not make a purge wait without bound.
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
  // A batch's cascade may outlast the app role's default statement timeout (KOBE-732).
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${JOB_STATEMENT_TIMEOUT}'`));
  await lockLegalHolds(tx);
  let retentionDays = 0;
  if (selection.kind === "retention") {
    const days =
      PERIOD_DAYS[
        effectiveAt(await readTeamLayer(tx, teamId), await readMaximumLayer(tx), new Date())
      ];
    if (days === null) return { ...NO_PURGE, threadIds: [], skipped: [], more: false, locked: 0 };
    retentionDays = days;
  }
  const found = await tx.execute<Candidate>(sql`
    SELECT t.id, t.owner_user_id, t.last_entry_seq FROM threads t
     WHERE t.team_id = ${teamId} AND ${predicate(selection, retentionDays)}
       ${exclude.length > 0 ? sql`AND NOT (t.id = ANY(${uuidArray(exclude)}))` : sql``}
       AND NOT public.legal_hold_covers(t.team_id, t.owner_user_id)
       AND NOT EXISTS (
         SELECT 1 FROM runs r
          WHERE r.team_id = t.team_id AND r.thread_id = t.id
            AND r.status IN (${PENDING_RUN_STATUSES}))
     ORDER BY ${order(selection)}
     LIMIT ${limits.threads}
     FOR UPDATE OF t SKIP LOCKED`);
  // SKIP LOCKED passes over a thread another transaction holds without a word: count those when
  // the batch was not full, so a loop with nothing more to pick does not say done (KOBE-415).
  const locked =
    found.rows.length < limits.threads
      ? await lockedCandidates(tx, teamId, selection, retentionDays, [
          ...exclude,
          ...found.rows.map((r) => r.id),
        ])
      : 0;
  const picked = withinBudget(found.rows, limits);
  const skipped = await sourcesWithBusyForks(
    tx,
    teamId,
    picked.map((r) => r.id),
  );
  const ids = picked.map((r) => r.id).filter((id) => !skipped.includes(id));
  const more =
    found.rows.length >= limits.threads || picked.length < found.rows.length || skipped.length > 0;
  if (ids.length === 0) return { ...NO_PURGE, threadIds: [], skipped, more, locked };
  const owned = await countOwned(tx, teamId, ids);
  const blobs = await queueBlobs(tx, teamId, ids);
  // Cascades to entries, runs, run events, approvals and the wire's thread rows (all keyed on
  // (team_id, thread_id), so a cascade can never reach another team).
  await tx.execute(sql`
    DELETE FROM threads WHERE team_id = ${teamId} AND id = ANY(${uuidArray(ids)})`);
  // Evidence quotes drop with their source conversation (KOBE-386, SM28); the memory stays.
  // Held memories keep theirs until the sweep finds them released (retention/semantic-memory.ts).
  for (let n = 0; n < 20; n++) if ((await scrubEvidenceInTx(tx, teamId, ids)) < BATCH_SCRUB) break;
  const result: PurgeBatchResult = {
    threads: ids.length,
    ...owned,
    blobs,
    threadIds: ids,
    skipped,
    more,
    locked,
  };
  await auditTimeout(tx);
  await record(tx, result);
  return result;
}

export type PurgeOutcome =
  | { readonly status: "done"; readonly counts: PurgeCounts }
  /** A legal hold refused a delete (KH001): nothing more was purged for this selection. */
  | { readonly status: "held"; readonly counts: PurgeCounts }
  /** The time or batch budget ran out; the next pass continues. */
  | { readonly status: "budget"; readonly counts: PurgeCounts }
  /** A batch timed out on a lock or deadlocked (55P03, 40P01): rolled back, the next pass retries. */
  | { readonly status: "busy"; readonly counts: PurgeCounts }
  /**
   * Not complete: `skipped` sources were left out because a fork of theirs was busy (KOBE-216);
   * everything else the selection matched was purged. The next pass retries them.
   */
  | { readonly status: "partial"; readonly counts: PurgeCounts; readonly skipped: number };

export interface PurgeLoopOptions {
  readonly limits?: BatchLimits;
  /** Batches before stopping (the next pass continues). */
  readonly maxBatches?: number;
  /** Stop starting batches once this says so (pass budget spent, job lock lost). */
  readonly stop?: () => boolean;
}

function add(a: PurgeCounts, b: PurgeCounts): PurgeCounts {
  return {
    threads: a.threads + b.threads,
    entries: a.entries + b.entries,
    runs: a.runs + b.runs,
    events: a.events + b.events,
    blobs: a.blobs + b.blobs,
    appResults: a.appResults + b.appResults,
  };
}

/**
 * Purges every thread `selection` matches in the team, batch by batch (each its own transaction),
 * until none is left, a hold refuses a delete, or the budget runs out.
 */
export async function purgeThreads(
  db: KaijuDb,
  teamId: string,
  selection: PurgeSelection,
  record: (tx: KaijuTx, counts: PurgeBatchResult) => Promise<void>,
  options: PurgeLoopOptions = {},
): Promise<PurgeOutcome> {
  const limits = options.limits ?? DEFAULT_BATCH;
  const maxBatches = options.maxBatches ?? 1000;
  let counts = NO_PURGE;
  let skipped: readonly string[] = [];
  for (let batch = 0; batch < maxBatches; batch++) {
    if (options.stop?.()) {
      return { status: "budget", counts };
    }
    let result: PurgeBatchResult;
    try {
      result = await withTeam(db, teamId, (tx) =>
        purgeBatchInTx(tx, teamId, selection, limits, record, skipped),
      );
    } catch (err) {
      if (isLegalHoldViolation(err)) return { status: "held", counts };
      if (isLockConflict(err)) return { status: "busy", counts };
      throw err;
    }
    counts = add(counts, result);
    skipped = [...skipped, ...result.skipped];
    if (!result.more) {
      // A thread another transaction held is still there: not done, the next call takes it.
      if (result.locked > 0) return { status: "busy", counts };
      return skipped.length > 0
        ? { status: "partial", counts, skipped: skipped.length }
        : { status: "done", counts };
    }
  }
  return { status: "budget", counts };
}
