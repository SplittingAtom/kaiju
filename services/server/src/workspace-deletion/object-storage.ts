import {
  BLOB_REF_COLUMNS,
  SYSTEM_ACTOR,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { kaijuMetrics, secondsSince } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { deleteBlobBatchInTx, type BlobStore } from "../retention/blobs.js";
import { deleteBounded } from "../retention/bounded-delete.js";
import { auditTimeout } from "../retention/locks.js";
import { withTeamRecovering } from "../retention/recovering.js";
import { lockDeletingTeam, writeProgress, type LaterStepHandler } from "./deletion-job.js";
import { draftFolder } from "./table-steps.js";
import {
  StepError,
  advanceSweep,
  afterSuccess,
  initialObjects,
  parseProgress,
  type DeletionProgress,
  type ObjectsProgress,
} from "./progress.js";

/**
 * Step 12 of a Workspace's deletion (KOBE-794, spec delete-workspace §5.7, §5.8), the
 * `object-storage` hook of the deletion job:
 *
 * 0. **Draft test bundles** (`<prefix>skills/drafts/<id>/<draft>/`, a folder spec §2.3 missed;
 *    no row holds their keys): the `skill_drafts` table step queued each draft's folder
 *    ({@link draftFolder}, relative to the prefix, `thread_id` = the draft); each is listed and
 *    deleted page by page (exact folder, trailing slash), and its queue row goes with the last page.
 * 1. **Drain** the team's `retention_blob_deletions` with the retention pass's own batch
 *    (`deleteBlobBatchInTx`: reference checks, thread and project trees only).
 * 2. **Sweep** the two team prefixes, `<prefix>teams/<id>/` and `<prefix>skills/teams/<id>/`
 *    (`KAIJU_S3_PREFIX` included, the team id a UUID, each ending in a slash, so another team or
 *    any other key of a shared bucket is never listed): pages of {@link BATCH} keys, each deleted
 *    with `deleteBounded` in a team transaction that holds the legal-hold lock (shared) and the
 *    `teams` row, after checking that the team has no rows left in a `thread: true` blob column
 *    (else the step fails and is retried) and that no blob column references a listed key (a
 *    `site: true` one: personal skills, the catalog; or a team row left behind). A referenced key
 *    is left and reported (count and a sample of keys in the progress, a warning with the count).
 *    Passes repeat until one complete pass of both prefixes deletes nothing.
 * 3. **Finish**: the queue's leftovers (keys not due yet, now swept) are deleted, the step's
 *    `step_completed` audit row is written.
 *
 * Nothing outside those folders is listed or deleted.
 *
 * Every batch writes its cursor and counts to `deletion_progress` in the same transaction as its
 * work, so a crash or a new leader resumes at the same page; re-listing a page whose objects are
 * already gone is harmless. Logs carry ids and counts only.
 */
export const BATCH = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The two prefixes a Workspace's objects live under (§2.3). */
export function teamRoots(prefix: string, teamId: string): readonly [string, string] {
  if (!UUID.test(teamId)) throw new StepError("object storage: the team id is not a UUID");
  return [`${prefix}teams/${teamId}/`, `${prefix}skills/teams/${teamId}/`];
}

/** Whether `key` lies below `root` (no empty or dot segments, as the retention trees). */
export function inRoot(root: string, key: string): boolean {
  if (!key.startsWith(root) || key.length === root.length) return false;
  return !key
    .slice(root.length)
    .split("/")
    .some((p) => p === "" || p === "." || p === "..");
}

export interface ObjectStorageDeps {
  readonly db: KaijuDb;
  /** Undefined on a site without object storage: nothing can have been stored. */
  readonly blobs: BlobStore | undefined;
  readonly log: Pick<Logger, "info" | "warn">;
  /** Tests: runs inside a sweep batch's transaction, after its delete, before its progress. */
  readonly beforeCommit?: (o: ObjectsProgress) => void | Promise<void>;
}

const STEP = "object-storage";
const textArray = (keys: readonly string[]) =>
  sql`ARRAY[${sql.join(
    keys.map((k) => sql`${k}`),
    sql`, `,
  )}]::text[]`;

/** Keys among `keys` that a blob column references: site-wide ones, or the team's own. */
async function referenced(
  tx: KaijuTx,
  teamId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  const keep = new Set<string>();
  if (keys.length === 0) return keep;
  const list = textArray(keys);
  for (const ref of BLOB_REF_COLUMNS) {
    const column = sql.identifier(ref.column);
    const team = ref.site ? sql`` : sql`x.team_id = ${teamId} AND `;
    const res = await tx.execute<{ key: string }>(sql`
      SELECT DISTINCT x.${column} AS key FROM ${sql.identifier(ref.table)} x
       WHERE ${team}x.${column} = ANY(${list})`);
    for (const row of res.rows) keep.add(row.key);
  }
  return keep;
}

/** Whether any `thread: true` blob table still has a row of the team (an earlier step left it). */
async function threadRowsLeft(tx: KaijuTx, teamId: string): Promise<boolean> {
  const tables = [...new Set(BLOB_REF_COLUMNS.filter((r) => r.thread).map((r) => r.table))];
  for (const table of tables) {
    const res = await tx.execute(sql`
      SELECT 1 FROM ${sql.identifier(table)} WHERE team_id = ${teamId} LIMIT 1`);
    if ((res.rowCount ?? 0) > 0) return true;
  }
  return false;
}

const sameObjects = (a: ObjectsProgress, b: ObjectsProgress) =>
  a.phase === b.phase && a.root === b.root && a.cursor === b.cursor && a.pass === b.pass;

/** The progress this step works from, or undefined when another leader moved on (stale). */
function current(p: DeletionProgress, seen?: ObjectsProgress): ObjectsProgress | undefined {
  if (p.unit !== `step:${STEP}` || p.halted) return undefined;
  const o = p.objects ?? initialObjects();
  return seen === undefined || sameObjects(o, seen) ? o : undefined;
}

function next(p: DeletionProgress, objects: ObjectsProgress, queueRows = 0): DeletionProgress {
  return {
    ...afterSuccess(p),
    waiting: null,
    objects,
    rows: { ...p.rows, [STEP]: (p.rows[STEP] ?? 0) + queueRows },
  };
}

interface BatchOutcome {
  readonly objects: ObjectsProgress | undefined;
  readonly deleted: number;
  readonly queueRows: number;
}

/** The next queued draft folder of the team, if any (relative to the prefix). */
async function nextDraftFolder(
  db: KaijuDb,
  teamId: string,
): Promise<{ readonly key: string; readonly draftId: string } | undefined> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute<{ key: string; thread_id: string }>(sql`
      SELECT key, thread_id::text AS thread_id FROM retention_blob_deletions
       WHERE team_id = ${teamId} AND starts_with(key, ${`skills/drafts/${teamId}/`})
       ORDER BY key LIMIT 1`),
  );
  const row = res.rows[0];
  return row ? { key: row.key, draftId: row.thread_id } : undefined;
}

/**
 * One page of a queued draft folder: up to {@link BATCH} bundles deleted; the queue row goes with
 * the last page. A row whose key is not exactly its draft's folder is dropped, deleting nothing.
 * No blob column holds a bundle key, so there is no reference check; holds: the batch lock.
 */
async function draftsBatch(
  d: ObjectStorageDeps,
  store: BlobStore,
  teamId: string,
  seen: ObjectsProgress,
): Promise<BatchOutcome> {
  const queued = await nextDraftFolder(d.db, teamId);
  const valid =
    queued !== undefined &&
    UUID.test(queued.draftId) &&
    queued.key === draftFolder(teamId, queued.draftId);
  const root = valid ? `${store.prefix}${queued.key}` : undefined;
  const page = root ? await store.objects.list(root, { limit: BATCH }) : undefined;
  const keys = root && page ? page.objects.map((o) => o.key).filter((k) => inRoot(root, k)) : [];
  return withTeamRecovering(d.db, teamId, async (tx) => {
    const p = await lockDeletingTeam(tx, teamId);
    const o = current(p, seen);
    if (!o) return { objects: undefined, deleted: 0, queueRows: 0 };
    if (queued === undefined) {
      const objects: ObjectsProgress = { ...o, phase: "drain" };
      await writeProgress(tx, teamId, next(p, objects));
      return { objects, deleted: 0, queueRows: 0 };
    }
    if (keys.length > 0) await deleteBounded(store.objects, keys, store.deleteTimeoutMs);
    let queueRows = 0;
    if (page?.next === undefined) {
      const res = await tx.execute(sql`
        DELETE FROM retention_blob_deletions WHERE team_id = ${teamId} AND key = ${queued.key}`);
      queueRows = res.rowCount ?? 0;
    }
    const objects: ObjectsProgress = { ...o, drafts: o.drafts + keys.length };
    await writeProgress(tx, teamId, next(p, objects, queueRows));
    return { objects, deleted: keys.length, queueRows };
  });
}

/** One drain batch: up to {@link BATCH} queued keys, through the retention pass's own batch. */
async function drainBatch(
  d: ObjectStorageDeps,
  store: BlobStore,
  teamId: string,
  seen: ObjectsProgress,
): Promise<BatchOutcome> {
  return withTeamRecovering(d.db, teamId, async (tx) => {
    const p = await lockDeletingTeam(tx, teamId);
    const o = current(p, seen);
    if (!o) return { objects: undefined, deleted: 0, queueRows: 0 };
    // Its own audit row is not written: the step's `step_completed` carries the counts.
    const r = await deleteBlobBatchInTx(tx, teamId, store, BATCH, async () => {});
    const objects: ObjectsProgress = {
      ...o,
      drained: o.drained + r.blobs,
      phase: r.more ? "drain" : "sweep",
    };
    await writeProgress(tx, teamId, next(p, objects, r.blobs + r.kept));
    return { objects, deleted: r.blobs, queueRows: r.blobs + r.kept };
  });
}

/** One sweep page: listed outside the transaction, checked and deleted inside it. */
async function sweepBatch(
  d: ObjectStorageDeps,
  store: BlobStore,
  teamId: string,
  seen: ObjectsProgress,
): Promise<BatchOutcome> {
  const root = teamRoots(store.prefix, teamId)[seen.root];
  const page = await store.objects.list(root, {
    limit: BATCH,
    ...(seen.cursor === null ? {} : { cursor: seen.cursor }),
  });
  // The store lists by prefix already; never act on anything else it might return.
  const keys = page.objects.map((o) => o.key).filter((k) => inRoot(root, k));
  return withTeamRecovering(d.db, teamId, async (tx) => {
    const p = await lockDeletingTeam(tx, teamId);
    const o = current(p, seen);
    if (!o) return { objects: undefined, deleted: 0, queueRows: 0 };
    if (await threadRowsLeft(tx, teamId)) {
      throw new StepError("object storage: the team still has thread rows that name objects");
    }
    const keep = await referenced(tx, teamId, keys);
    const doomed = keys.filter((k) => !keep.has(k));
    if (doomed.length > 0) await deleteBounded(store.objects, doomed, store.deleteTimeoutMs);
    const objects = advanceSweep(o, {
      deleted: doomed.length,
      kept: keys.filter((k) => keep.has(k)),
      next: page.next,
    });
    await d.beforeCommit?.(objects);
    await writeProgress(tx, teamId, next(p, objects));
    return { objects, deleted: doomed.length, queueRows: 0 };
  });
}

/** The queue's leftovers go, the step is audited and marked done. */
async function finish(
  d: ObjectStorageDeps,
  teamId: string,
  seen: ObjectsProgress,
): Promise<BatchOutcome> {
  return withTeamRecovering(d.db, teamId, async (tx) => {
    const p = await lockDeletingTeam(tx, teamId);
    const o = current(p, seen);
    if (!o) return { objects: undefined, deleted: 0, queueRows: 0 };
    const res = await tx.execute(sql`
      DELETE FROM retention_blob_deletions WHERE team_id = ${teamId}`);
    const queueRows = res.rowCount ?? 0;
    const objects: ObjectsProgress = { ...o, phase: "done" };
    const progress = next(p, objects, queueRows);
    await auditTimeout(tx);
    await recordAudit(tx, {
      action: "governance.workspace_deletion.step_completed",
      actor: SYSTEM_ACTOR,
      teamId,
      target: {
        step: "object_storage",
        rows: progress.rows[STEP] ?? 0,
        objects: o.drafts + o.drained + o.deleted,
      },
    });
    await writeProgress(tx, teamId, progress);
    return { objects, deleted: 0, queueRows };
  });
}

/** Reads the step's progress outside a batch (where to start; batches re-check it). */
async function readObjects(db: KaijuDb, teamId: string): Promise<ObjectsProgress | undefined> {
  const res = await db.execute<{ deletion_progress: unknown }>(
    sql`SELECT deletion_progress FROM teams WHERE id = ${teamId} AND state = 'deleting'`,
  );
  const row = res.rows[0];
  if (!row) return undefined;
  return current(parseProgress(row.deletion_progress));
}

/**
 * The deletion job's `object-storage` hook: batches until the step is done, `stop()` says so, or
 * another leader moved on. Errors (the store unreachable, a timed-out delete, a hold: `HoldFound`)
 * reach the job, which retries with backoff or halts.
 */
export function objectStorageStep(d: ObjectStorageDeps): LaterStepHandler {
  return async (teamId, stop) => {
    teamRoots("", teamId);
    for (;;) {
      const o = await readObjects(d.db, teamId);
      if (!o) return { done: false };
      if (o.phase === "done") return { done: true };
      if (stop()) return { done: false };
      const startedAt = Date.now();
      const store = d.blobs;
      let outcome: BatchOutcome;
      if (store === undefined || o.phase === "finish") {
        if (store === undefined) {
          d.log.warn({ team_id: teamId }, "workspace deletion: no object storage configured");
        }
        outcome = await finish(d, teamId, o);
      } else if (o.phase === "drafts") {
        outcome = await draftsBatch(d, store, teamId, o);
      } else if (o.phase === "drain") {
        outcome = await drainBatch(d, store, teamId, o);
      } else {
        outcome = await sweepBatch(d, store, teamId, o);
      }
      if (!outcome.objects) return { done: false };
      kaijuMetrics.workspaceDeletionObjects.inc({ outcome: "deleted" }, outcome.deleted);
      kaijuMetrics.workspaceDeletionBatchDuration.observe({ phase: STEP }, secondsSince(startedAt));
      d.log.info(
        {
          team_id: teamId,
          step: STEP,
          table: null,
          rows: outcome.queueRows,
          objects: outcome.deleted,
          ms: Date.now() - startedAt,
        },
        "workspace deletion batch",
      );
      if (outcome.objects.phase === "finish" && outcome.objects.kept > 0) {
        kaijuMetrics.workspaceDeletionObjects.inc({ outcome: "kept" }, outcome.objects.kept);
        d.log.warn(
          { team_id: teamId, kept: outcome.objects.kept },
          "workspace deletion left objects that rows still reference",
        );
      }
    }
  };
}
