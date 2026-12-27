import { waitFor, type WaitForOptions } from "@kaiju/protocol/testing";

/** Anything with pg's `query` (a `pg.Client`, `pg.Pool` or `PoolClient`). */
export interface LockQueryable {
  query(text: string): Promise<{ rows: Array<Record<string, unknown>> }>;
}

// pg_locks and the pid/datname columns of pg_stat_activity are visible to every role, so this
// works from the app role too (wait_event is not, for other roles' sessions). A transaction-id
// wait has no database in pg_locks, hence the join.
const WAITERS = `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE NOT l.granted AND a.datname = current_database()`;

/** How many sessions in this test's database are waiting for a lock right now. */
export async function lockWaiters(db: LockQueryable): Promise<number> {
  const { rows } = await db.query(WAITERS);
  return Number(rows[0]?.n ?? 0);
}

/**
 * KOBE-1104: waits until at least `count` sessions in this test's database are blocked on a lock
 * (default 1): the observable effect behind "the second transaction is now waiting on the first",
 * which tests used to approximate with a fixed sleep. Each test file has its own database, so
 * other files' sessions are not counted.
 */
export async function waitForLockWaiters(
  db: LockQueryable,
  opts: WaitForOptions & { count?: number } = {},
): Promise<number> {
  const want = opts.count ?? 1;
  return waitFor(
    async () => {
      const n = await lockWaiters(db);
      return n >= want ? n : undefined;
    },
    {
      timeout: opts.timeout ?? 10_000,
      interval: opts.interval ?? 10,
      description: opts.description ?? `${want} session(s) waiting on a lock`,
    },
  );
}
