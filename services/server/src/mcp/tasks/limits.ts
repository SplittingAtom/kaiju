/**
 * Kaiju's bounds on a parked connector task (KOBE-987, TK-1): the connector's `pollIntervalMs`
 * and `ttlMs` are honoured within these.
 */

/** Never poll more often than this, whatever the connector asks. */
export const TASK_POLL_FLOOR_MS = 2_000;
/** Poll at least this often (a longer interval would leave the card stale). */
export const TASK_POLL_CAP_MS = 60_000;
/** When the connector gives no interval. */
export const TASK_POLL_DEFAULT_MS = 5_000;
/** The longest a task is waited for; also the time-to-live when the connector gives none. */
export const TASK_TTL_CAP_MS = 24 * 60 * 60_000;
/** The shortest time-to-live accepted (a smaller one would expire before the first poll). */
export const TASK_TTL_FLOOR_MS = 60_000;
/** Failed polls (or failed resumes) in a row before the task is given up. */
export const TASK_MAX_POLL_ERRORS = 8;
/** A claimed task belongs to one replica this long (longer than one poll and resume take). */
export const TASK_LEASE_MS = 2 * 60_000;
/** Tasks one tick claims per Workspace. */
export const TASK_CLAIM_BATCH = 20;
/** How often each replica looks for due tasks. */
export const TASK_TICK_MS = 2_000;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const pollIntervalOf = (ms: number | undefined): number =>
  clamp(ms ?? TASK_POLL_DEFAULT_MS, TASK_POLL_FLOOR_MS, TASK_POLL_CAP_MS);

export const ttlOf = (ms: number | null): number =>
  clamp(ms ?? TASK_TTL_CAP_MS, TASK_TTL_FLOOR_MS, TASK_TTL_CAP_MS);

/** After `errors` failures in a row: the interval doubled per failure, within the cap. */
export const backoffOf = (intervalMs: number, errors: number): number =>
  Math.min(TASK_POLL_CAP_MS, intervalMs * 2 ** Math.min(errors, 10));
