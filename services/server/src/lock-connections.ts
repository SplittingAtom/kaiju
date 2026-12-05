import type pg from "pg";

/**
 * Connections held for a session-level advisory lock (KOBE-908).
 *
 * Every lock-guarded job (the reconcile locks, retention, rescans, …) holds one pooled connection
 * for its lock while its pass queries on others. With as many lock holders as the pool has
 * connections, every pass waited for a connection nobody would release until the pool's acquire
 * timeout (10 s) failed them, and a stop that ran meanwhile closed the pool under the pending
 * connects. So at most half of a pool's connections (at least one) may be held for locks at once;
 * a further lock holder waits here, in the process, for a slot.
 */

/** Pool size assumed when the pool does not say (`createDb`'s default). */
const DEFAULT_POOL_MAX = 10;

type LockPool = Pick<pg.Pool, "connect">;

/** A pooled connection held for an advisory lock; `release` returns it and frees the slot. */
export interface LockConnection {
  readonly client: pg.PoolClient;
  /** Returns the connection to the pool (`destroy`: close it instead). Idempotent. */
  release(destroy?: boolean): void;
}

class Slots {
  #held = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(readonly limit: number) {}

  get held(): number {
    return this.#held;
  }

  acquire(): Promise<void> {
    if (this.#held < this.limit) {
      this.#held += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  /** Hands the slot to the next waiter, or frees it. */
  release(): void {
    const next = this.#waiting.shift();
    if (next) next();
    else this.#held -= 1;
  }
}

const slotsByPool = new WeakMap<LockPool, Slots>();

/** How many of a pool's connections may be held for locks at once. */
export function lockSlotLimit(pool: LockPool): number {
  const max = (pool as { options?: { max?: unknown } }).options?.max;
  const size = typeof max === "number" && Number.isInteger(max) && max > 0 ? max : DEFAULT_POOL_MAX;
  return Math.max(1, Math.floor(size / 2));
}

function slotsOf(pool: LockPool): Slots {
  const existing = slotsByPool.get(pool);
  if (existing) return existing;
  const created = new Slots(lockSlotLimit(pool));
  slotsByPool.set(pool, created);
  return created;
}

/** Connections of `pool` held for locks right now (tests). */
export function lockConnectionsHeld(pool: LockPool): number {
  return slotsByPool.get(pool)?.held ?? 0;
}

/**
 * A pooled connection to take a session advisory lock on, once a lock slot of the pool is free.
 * Always `release` it (in a `finally`).
 */
export async function connectForLock(pool: LockPool): Promise<LockConnection> {
  const slots = slotsOf(pool);
  await slots.acquire();
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    slots.release();
    throw err;
  }
  let released = false;
  return {
    client,
    release(destroy = false) {
      if (released) return;
      released = true;
      try {
        client.release(destroy);
      } finally {
        slots.release();
      }
    },
  };
}
