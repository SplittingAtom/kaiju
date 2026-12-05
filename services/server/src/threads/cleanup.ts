import { z } from "zod";
import { timestampSchema } from "@kaiju/protocol";
import { and, asc, eq, isLockTimeout, runs, sql, threads, type KaijuTx } from "@kaiju/db";

type SQL = ReturnType<typeof sql>;
import { recordAudit } from "../audit/record.js";
import type { ActivityCursor } from "./cursor.js";
import { findThreads, moveToTrash, PENDING_RUN_STATUSES } from "./repository.js";
import type { ThreadError, Viewer } from "./queries.js";
import { uuidSchema } from "./schemas.js";

/**
 * Clean up dormant threads (KOBE-902): the caller's own threads idle since a cutoff, in one place
 * of the Threads panel (Current, Archived or a folder), and the bulk move to Trash of the ones
 * they ticked. "Idle" is `last_activity_at` (the last message or run, never a pin, archive or
 * filing) before `now() - idle_days`. The move is Delete's own (`moveToTrash`): restorable for
 * 30 days, ends remembered approvals, refused while a run is queued or going.
 */

/** Most ids one bulk call takes (the client sends more in several calls). */
export const BULK_TRASH_MAX = 500;
/** Longest idle period one may ask for (ten years). */
export const IDLE_DAYS_MAX = 3650;
const IDLE_PAGE_MAX = 500;

const flag = z
  .enum(["true", "false"])
  .optional()
  .transform((v) => v === "true");

/** `GET /v1/threads/idle`. `place`: `current` (own, unfiled, unarchived), `archived`, or a folder id. */
export const idleThreadsQuerySchema = z.strictObject({
  idle_days: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(IDLE_DAYS_MAX)),
  place: z.union([z.enum(["current", "archived"]), uuidSchema]),
  /** Pinned threads match too (default: they don't). Archived threads are never pinned. */
  include_pinned: flag,
  cursor: z.string().max(256).optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(IDLE_PAGE_MAX))
    .optional()
    .transform((n) => n ?? IDLE_PAGE_MAX),
});
export type IdleThreadsQuery = z.infer<typeof idleThreadsQuerySchema>;

export const idleThreadSchema = z.object({
  thread_id: z.uuid(),
  title: z.string().nullable(),
  last_activity_at: timestampSchema,
  pinned: z.boolean(),
  project_id: z.uuid().nullable(),
  folder_id: z.uuid().nullable(),
});
export type IdleThread = z.infer<typeof idleThreadSchema>;

export const idleThreadPageSchema = z.object({
  threads: z.array(idleThreadSchema),
  /** Oldest activity first; null on the last page. */
  next_cursor: z.string().nullable(),
});

/** `POST /v1/threads/trash`: the threads to move to Trash, 1 to 500 ids (duplicates count once). */
export const bulkTrashBodySchema = z.strictObject({
  thread_ids: z.array(uuidSchema).min(1).max(BULK_TRASH_MAX),
});

export const BULK_SKIP_REASONS = [
  "thread_not_found",
  "read_only",
  "thread_busy",
  "test_thread",
] as const;
type SkipReason = (typeof BULK_SKIP_REASONS)[number];

export const bulkTrashResultSchema = z.object({
  /** Now in Trash: moved by this call or already there (a retry answers the same). */
  trashed: z.array(z.uuid()),
  skipped: z.array(z.object({ thread_id: z.uuid(), reason: z.enum(BULK_SKIP_REASONS) })),
});
export type BulkTrashResult = z.infer<typeof bulkTrashResultSchema>;

function placeFilter(place: IdleThreadsQuery["place"]): SQL {
  if (place === "archived") return sql`${threads.archivedAt} IS NOT NULL`;
  const unarchived = sql`${threads.archivedAt} IS NULL`;
  if (place === "current") return sql`${unarchived} AND ${threads.folderId} IS NULL`;
  return sql`${unarchived} AND ${threads.folderId} = ${place}`;
}

/**
 * One page of the caller's own idle threads in `place`, oldest activity first. Never Trash, test
 * or eval threads, nor a thread with a queued, running or waiting run; pinned ones only when asked.
 * `team_id` stated (break-glass policy); inside `withTeam`.
 */
export async function listIdleThreads(
  tx: KaijuTx,
  viewer: Viewer,
  query: Omit<IdleThreadsQuery, "cursor"> & { readonly cursor: ActivityCursor | null },
): Promise<{ items: IdleThread[]; next: ActivityCursor | null }> {
  const busy = sql`EXISTS (SELECT 1 FROM ${runs} r WHERE r.team_id = ${viewer.teamId}
    AND r.thread_id = ${threads.id}
    AND r.status IN (${sql.join(
      PENDING_RUN_STATUSES.map((s) => sql`${s}`),
      sql`, `,
    )}))`;
  const position = sql<string>`(extract(epoch from ${threads.lastActivityAt}) * 1000000)::bigint::text`;
  const rows = await tx
    .select({
      id: threads.id,
      title: threads.title,
      lastActivityAt: threads.lastActivityAt,
      pinnedAt: threads.pinnedAt,
      projectId: threads.projectId,
      folderId: threads.folderId,
      position,
    })
    .from(threads)
    .where(
      and(
        eq(threads.teamId, viewer.teamId),
        eq(threads.ownerUserId, viewer.userId),
        sql`${threads.deletedAt} IS NULL AND NOT ${threads.isTest} AND NOT ${threads.skillEval}`,
        sql`${threads.lastActivityAt} < now() - make_interval(days => ${query.idle_days})`,
        placeFilter(query.place),
        query.include_pinned ? undefined : sql`${threads.pinnedAt} IS NULL`,
        sql`NOT ${busy}`,
        query.cursor
          ? sql`(${threads.lastActivityAt}, ${threads.id}) > (timestamptz 'epoch' + ${query.cursor.micros}::bigint * interval '1 microsecond', ${query.cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(threads.lastActivityAt), asc(threads.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      thread_id: r.id,
      title: r.title,
      last_activity_at: r.lastActivityAt.toISOString(),
      pinned: r.pinnedAt !== null,
      project_id: r.projectId,
      folder_id: r.folderId,
    })),
    next: rows.length > query.limit && last ? { micros: last.position, id: last.id } : null,
  };
}

function skipReason(error: ThreadError): SkipReason {
  if (error === "read_only" || error === "thread_busy" || error === "test_thread") return error;
  return "thread_not_found";
}

/**
 * Moves the caller's own threads among `ids` to Trash in one transaction (the caller's
 * `withTeam`): each through Delete's `moveToTrash` in its own savepoint, so a thread whose row is
 * held elsewhere is skipped as busy instead of failing the rest. Others' threads (read-only or
 * unreadable), unknown ids, busy threads and test or eval threads are skipped with a reason. One
 * `thread.bulk_trashed` audit event holds the count and ids of the threads this call moved (none
 * when a retry moved nothing). Returns which ids are now in Trash and which were skipped.
 */
export async function bulkTrash(
  tx: KaijuTx,
  viewer: Viewer,
  ids: readonly string[],
): Promise<BulkTrashResult & { moved: number }> {
  // Sorted, so two overlapping calls lock rows in the same order and cannot deadlock (review LOW).
  const unique = [...new Set(ids)].slice(0, BULK_TRASH_MAX).sort();
  const readable = await findThreads(tx, viewer, unique);
  const trashed: string[] = [];
  const moved: string[] = [];
  const skipped: BulkTrashResult["skipped"] = [];
  for (const id of unique) {
    const row = readable.get(id);
    if (!row) skipped.push({ thread_id: id, reason: "thread_not_found" });
    else if (row.ownerUserId !== viewer.userId)
      skipped.push({ thread_id: id, reason: "read_only" });
    else if (row.isTest || row.skillEval) skipped.push({ thread_id: id, reason: "test_thread" });
    else {
      const result = await trashInSavepoint(tx, viewer, id);
      if (!result.ok) skipped.push({ thread_id: id, reason: skipReason(result.error) });
      else {
        trashed.push(id);
        if (result.trashed) moved.push(id);
      }
    }
  }
  if (moved.length > 0) {
    await recordAudit(tx, {
      action: "thread.bulk_trashed",
      teamId: viewer.teamId,
      target: { count: moved.length, threadIds: moved },
    });
  }
  return { trashed, skipped, moved: moved.length };
}

async function trashInSavepoint(
  tx: KaijuTx,
  viewer: Viewer,
  id: string,
): Promise<{ ok: true; trashed: boolean } | { ok: false; error: ThreadError }> {
  try {
    return await tx.transaction(async (sp) => {
      const result = await moveToTrash(sp, viewer, id);
      return result.ok ? { ok: true as const, trashed: result.trashed } : result;
    });
  } catch (err) {
    if (isLockTimeout(err)) return { ok: false, error: "thread_busy" };
    throw err;
  }
}
