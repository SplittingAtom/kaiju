import type pg from "pg";
import type { ReconcileLock } from "./sandbox/reconcile-lock.js";

/**
 * One pass per interval across server replicas (KOBE-1086, KOBE-1087; perf P7, P8).
 *
 * The advisory try-lock of a periodic job only keeps two passes from overlapping: every replica's
 * timer still runs its own pass, so N replicas did the work N times per interval. A pass lease is
 * the job's last pass time in a `site_settings` key (like the retention job's
 * `retention.last_pass_at`): a replica takes the interval with one atomic upsert that succeeds
 * only when the last pass started at least {@link LEASE_SHARE} of the interval ago (by the
 * database clock), so two replicas ticking within one interval run one pass. The share allows
 * for timer drift; with replicas out of phase, passes stay at least that far apart. A replica that
 * dies leaves the lease to the next tick of another one. The key names only when, never what.
 */

/** A tick this far into the interval since the last pass may take it (timers drift). */
export const LEASE_SHARE = 0.8;

type QueryPool = Pick<pg.Pool, "query">;

/** Takes the interval for this replica: true if its pass should run now. */
export async function claimPassLease(
  pool: QueryPool,
  key: string,
  intervalMs: number,
): Promise<boolean> {
  const seconds = (intervalMs * LEASE_SHARE) / 1000;
  // ISO 8601 text of now(); a stored value that is not one counts as no pass.
  const res = await pool.query(
    `INSERT INTO site_settings (key, value) VALUES ($1, to_json(now())#>>'{}')
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
      WHERE CASE WHEN site_settings.value ~ '^\\d{4}-\\d{2}-\\d{2}T'
                 THEN site_settings.value::timestamptz <= now() - make_interval(secs => $2)
                 ELSE true END
     RETURNING key`,
    [key, seconds],
  );
  return (res.rowCount ?? 0) > 0;
}

export interface PassLeaseOptions {
  readonly pool: QueryPool;
  /** The `site_settings` key (listed in `JOB_SETTING_KEYS`). */
  readonly key: string;
  readonly intervalMs: number;
}

/**
 * `lock` with the pass lease: a pass runs under the lock and only if this replica takes the
 * interval; otherwise `{ ran: false }`, like a held lock (the job record counts it as skipped).
 */
export function withPassLease(lock: ReconcileLock, options: PassLeaseOptions): ReconcileLock {
  return {
    async runExclusive<T>(fn: () => Promise<T>) {
      let leased = false;
      const outcome = await lock.runExclusive(async () => {
        leased = await claimPassLease(options.pool, options.key, options.intervalMs);
        return leased ? await fn() : undefined;
      });
      return outcome.ran && leased
        ? { ran: true as const, value: outcome.value as T }
        : { ran: false as const };
    },
  };
}

/** A periodic sweep that claims work for this replica (the skill eval and scenario runners). */
export interface LeasedSweeper {
  /** This replica could start something now (not closed, below its own cap). */
  readonly canStart: boolean;
  sweep(): Promise<number>;
}

/**
 * The timer's sweep with the pass lease (KOBE-1089, perf P10): one replica walks the Workspaces
 * per interval instead of every replica. A replica with no room does not take the interval, so
 * one that has room sweeps on its next tick. Kicks (a new run, a settings change) sweep directly,
 * without the lease. Resolves with how many started, or undefined when this tick did not sweep.
 */
export async function sweepOnLease(
  pool: QueryPool,
  key: string,
  intervalMs: number,
  sweeper: LeasedSweeper,
): Promise<number | undefined> {
  if (!sweeper.canStart) return undefined;
  if (!(await claimPassLease(pool, key, intervalMs))) return undefined;
  return sweeper.sweep();
}
