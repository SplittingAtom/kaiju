import { AsyncLocalStorage } from "node:async_hooks";
import type pg from "pg";

/**
 * Connections held for a session-level advisory lock (KOBE-908).
 *
 * Every lock-guarded job (the reconcile locks, retention, rescans, …) holds one pooled connection
 * for its lock while its pass queries on others. With as many lock holders as the pool has
 * connections, every pass waited for a connection nobody would release until the pool's acquire
 * timeout (10 s) failed them, and a stop that ran meanwhile closed the pool under the pending
 * connects. So at most half of a pool's connections (at least one) may be held for locks at once;
 * a further lock holder waits here, in the process, for a slot (at most the pool's own acquire
 * timeout, then it fails like a pool timeout).
 *
 * A lock taken inside another lock's work (the connector refresh pass, then each connector's own
 * lock) needs no slot of its own: the outer holder already has one, and waiting for a second slot
 * while holding the first could wait forever.
 */

/** Pool size and acquire timeout assumed when the pool does not say (`createDb`'s defaults). */
const DEFAULT_POOL_MAX = 10;
const DEFAULT_ACQUIRE_TIMEOUT_MS = 10_000;
/** pg-pool's own acquire-timeout message: callers and `isRetryableConnectError` know it. */
export const LOCK_SLOT_TIMEOUT_MESSAGE = "timeout exceeded when trying to connect";

type LockPool = Pick<pg.Pool, "connect">;

/** A pooled connection held for an advisory lock; `release` returns it and frees the slot. */
export interface LockConnection {
  readonly client: pg.PoolClient;
  /** Returns the connection to the pool (`destroy`: close it instead). Idempotent. */
  release(destroy?: boolean): void;
}

class Slots {
  #held = 0;
  readonly #waiting = new Set<() => void>();

  constructor(
    readonly limit: number,
    readonly timeoutMs: number,
  ) {}

  get held(): number {
    return this.#held;
  }

  /** A slot, or a pool-style timeout error after `timeoutMs` (0: wait as long as it takes). */
  acquire(): Promise<void> {
    if (this.#held < this.limit) {
      this.#held += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      this.#waiting.add(grant);
      if (this.timeoutMs > 0) {
        timer = setTimeout(() => {
          this.#waiting.delete(grant);
          reject(new Error(LOCK_SLOT_TIMEOUT_MESSAGE));
        }, this.timeoutMs);
        timer.unref();
      }
    });
  }

  /** Hands the slot to the next waiter, or frees it. */
  release(): void {
    const next = this.#waiting.values().next();
    if (next.done) {
      this.#held -= 1;
      return;
    }
    this.#waiting.delete(next.value);
    next.value();
  }
}

const slotsByPool = new WeakMap<LockPool, Slots>();
/** The pools whose lock slot the current async context holds. */
const heldSlots = new AsyncLocalStorage<ReadonlySet<Slots>>();

interface PoolOptions {
  readonly max?: unknown;
  readonly connectionTimeoutMillis?: unknown;
}

function optionsOf(pool: LockPool): PoolOptions {
  return (pool as { options?: PoolOptions }).options ?? {};
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** How many of a pool's connections may be held for locks at once. */
export function lockSlotLimit(pool: LockPool): number {
  const max = nonNegativeInt(optionsOf(pool).max);
  return Math.max(1, Math.floor((max || DEFAULT_POOL_MAX) / 2));
}

function slotsOf(pool: LockPool): Slots {
  const existing = slotsByPool.get(pool);
  if (existing) return existing;
  const timeoutMs =
    nonNegativeInt(optionsOf(pool).connectionTimeoutMillis) ?? DEFAULT_ACQUIRE_TIMEOUT_MS;
  const created = new Slots(lockSlotLimit(pool), timeoutMs);
  slotsByPool.set(pool, created);
  return created;
}

/** Connections of `pool` held for locks right now (tests). */
export function lockConnectionsHeld(pool: LockPool): number {
  return slotsByPool.get(pool)?.held ?? 0;
}

/**
 * Runs `work` with a pooled connection to take a session advisory lock on, once a lock slot of
 * the pool is free (none needed when this context already holds one). The connection is released
 * when `work` settles, unless `work` released it first (e.g. to destroy it).
 */
export async function withLockConnection<T>(
  pool: LockPool,
  work: (lock: LockConnection) => Promise<T>,
): Promise<T> {
  const slots = slotsOf(pool);
  const held = heldSlots.getStore();
  const nested = held?.has(slots) === true;
  if (!nested) await slots.acquire();
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    if (!nested) slots.release();
    throw err;
  }
  let released = false;
  const lock: LockConnection = {
    client,
    release(destroy = false) {
      if (released) return;
      released = true;
      try {
        client.release(destroy);
      } finally {
        if (!nested) slots.release();
      }
    },
  };
  try {
    return await heldSlots.run(new Set([...(held ?? []), slots]), () => work(lock));
  } finally {
    lock.release();
  }
}
