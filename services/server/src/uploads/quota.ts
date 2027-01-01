import { sql, type KaijuTx } from "@kaiju/db";

/**
 * Team storage quota (D26, KOBE-143): bytes in `files` plus the live bytes of the team's
 * workspaces. Serialized per team by a transaction-scoped advisory lock: the check and the
 * `files` insert happen under it, so two uploads that each fit alone can't both commit past the
 * limit. (Volume sizes are not counted: they are provisioned per sandbox, not stored by Kaiju.)
 *
 * The last lock of a transaction (KOBE-1219; the whole order is at `lockMarkedSizes`): whoever
 * holds it must not go on to wait for a row others hold or write an audit row, which takes the
 * audit log's site-wide lock. So write and audit first, then {@link checkTeamStorage}.
 */
export async function lockTeamStorage(tx: KaijuTx, teamId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kobe.storage:${teamId}`}, 0))`,
  );
}

/** The team's limit: its own `max_bytes`, else the site default. */
export async function storageLimit(
  tx: KaijuTx,
  teamId: string,
  defaultBytes: number,
): Promise<number> {
  const res = await tx.execute<{ max_bytes: string | null }>(
    sql`SELECT max_bytes FROM team_storage_quotas WHERE team_id = ${teamId}`,
  );
  const own = res.rows[0]?.max_bytes;
  return own === null || own === undefined ? defaultBytes : Number(own);
}

/** The team's storage quota is used up; thrown so that the write's transaction rolls back. */
export class StorageFull extends Error {
  constructor() {
    super("over the team's storage quota");
  }
}

/**
 * Checks the quota after a write, as the last step of its transaction (KOBE-1219): throws
 * {@link StorageFull} when the team now holds more than it may, so the caller's rows and audit row
 * roll back. `uncounted`: bytes the write added that {@link storageUsed} does not count.
 */
export async function checkTeamStorage(
  tx: KaijuTx,
  teamId: string,
  defaultBytes: number,
  uncounted = 0,
): Promise<void> {
  await lockTeamStorage(tx, teamId);
  const limit = await storageLimit(tx, teamId, defaultBytes);
  if ((await storageUsed(tx, teamId)) + uncounted > limit) throw new StorageFull();
}

/**
 * Bytes the team holds. An upload attached to a message (`run_id` set, KOBE-144) is also synced
 * into the workspace (`workspace_sync.live_bytes`), so it counts there only: unattached `files`
 * rows plus all live workspace bytes plus each project's objects, head and history, once each
 * (`projects.live_bytes + history_bytes`, KOBE-579 GV2; members' mounts of them are not counted
 * in `live_bytes`, KOBE-162). The thread copy of an attached file stays in S3 until the
 * thread is purged but is not counted again. MCP Apps results (KOBE-438) count when stored.
 */
export async function storageUsed(tx: KaijuTx, teamId: string): Promise<number> {
  const res = await tx.execute<{ used: string }>(sql`
    SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM files WHERE team_id = ${teamId} AND run_id IS NULL)
         + (SELECT COALESCE(SUM(live_bytes), 0) FROM workspace_sync WHERE team_id = ${teamId})
         + (SELECT COALESCE(SUM(live_bytes + history_bytes), 0) FROM projects WHERE team_id = ${teamId})
         + (SELECT COALESCE(SUM(bytes), 0) FROM thread_app_results
             WHERE team_id = ${teamId} AND storage <> 'too_large')
           AS used`);
  return Number(res.rows[0]?.used ?? 0);
}

/**
 * Objects the team holds in the object store (Workspaces GV2, KOBE-579): each scratchspace's
 * distinct blobs plus its uploads in flight (`workspace_sync.blob_count + pending_blobs`), each
 * stored upload without a thread (`files`), each project's objects, head and history.
 */
export async function objectsUsed(tx: KaijuTx, teamId: string): Promise<number> {
  const res = await tx.execute<{ used: string }>(sql`
    SELECT (SELECT COALESCE(SUM(blob_count + pending_blobs), 0) FROM workspace_sync
             WHERE team_id = ${teamId})
         + (SELECT count(*) FROM files WHERE team_id = ${teamId} AND run_id IS NULL)
         + (SELECT COALESCE(SUM(live_objects + history_objects), 0) FROM projects
             WHERE team_id = ${teamId})
           AS used`);
  return Number(res.rows[0]?.used ?? 0);
}

/** The team's object budget: its own `max_objects`, else the site default. */
export async function objectLimit(
  tx: KaijuTx,
  teamId: string,
  defaultObjects: number,
): Promise<number> {
  const res = await tx.execute<{ max_objects: string | null }>(
    sql`SELECT max_objects FROM team_storage_quotas WHERE team_id = ${teamId}`,
  );
  const own = res.rows[0]?.max_objects;
  return own === null || own === undefined ? defaultObjects : Number(own);
}

/**
 * Whether `delta` more objects fit the team's object budget (GV2): a sync push's new blob, a
 * scratchspace upload or save of new content. A soft check (no lock): concurrent writers of one
 * team can pass the budget by the uploads in flight at that moment; commits check under the team
 * storage lock.
 */
export async function teamObjectsAllow(
  tx: KaijuTx,
  teamId: string,
  defaultObjects: number,
  delta = 1,
): Promise<boolean> {
  const limit = await objectLimit(tx, teamId, defaultObjects);
  return (await objectsUsed(tx, teamId)) + delta <= limit;
}

/**
 * The team-quota check before a write, for writers that go on without the bytes when they do not
 * fit (workspace sync, app results) and audit nothing after it; others write first and call
 * {@link checkTeamStorage}. Takes the team's storage lock, then says whether `deltaBytes` more fits
 * under the limit. The lock is held to the end of the caller's transaction, so the caller must
 * write (the workspace state, the result's row) in it.
 * A delta of zero or less (a shrinking write) is always allowed, even when the team is over.
 */
export async function teamStorageAllows(
  tx: KaijuTx,
  teamId: string,
  defaultBytes: number,
  deltaBytes: number,
): Promise<boolean> {
  await lockTeamStorage(tx, teamId);
  if (deltaBytes <= 0) return true;
  const limit = await storageLimit(tx, teamId, defaultBytes);
  return (await storageUsed(tx, teamId)) + deltaBytes <= limit;
}
