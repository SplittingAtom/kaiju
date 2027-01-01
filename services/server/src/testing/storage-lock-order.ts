import pg from "pg";
import { expect } from "vitest";

/** SQL that takes the audit log's lock, as writing an audit row does. */
export const AUDIT_LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('kobe.audit_log', 0))`;

/**
 * Waits until `n` transactions wait for a lock `holder`'s open one has. Only for its own: other
 * suites on the same server have waiters too.
 */
export const waitingFor = (holder: pg.Client, n = 1) =>
  expect
    .poll(
      async () =>
        (
          await holder.query(
            `SELECT DISTINCT pid FROM pg_locks
              WHERE NOT granted AND pg_backend_pid() = ANY (pg_blocking_pids(pid))`,
          )
        ).rowCount,
      { timeout: 5_000, message: `${n} waiting for the lock` },
    )
    .toBe(n);

/** Takes the Workspace's storage lock in `holder`'s open transaction, and ends it. */
export async function storageLast(holder: pg.Client, team: string): Promise<void> {
  await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `kobe.storage:${team}`,
  ]);
  await holder.query("COMMIT");
}

/**
 * Runs `write` against another transaction that holds a lock the write needs (`held`: SQL that
 * takes it, by default the audit log's) and then asks for the Workspace's storage lock, as a
 * project save does (KOBE-1219). A write that holds the storage lock while it waits deadlocks:
 * Postgres ends one of the two with 40P01, and either way the caller's test fails.
 */
export async function againstStorageLast<T>(
  adminUrl: string,
  team: string,
  write: () => Promise<T>,
  held: string = AUDIT_LOCK,
): Promise<T> {
  const other = new pg.Client({ connectionString: adminUrl });
  await other.connect();
  try {
    await other.query("BEGIN");
    await other.query(held);
    const writing = write();
    writing.catch(() => undefined); // awaited below
    await waitingFor(other);
    await storageLast(other, team);
    return await writing;
  } finally {
    await other.end();
  }
}
