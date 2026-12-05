import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lockConnectionsHeld,
  lockSlotLimit,
  withLockConnection,
  type LockConnection,
} from "./lock-connections.js";

/** A pool whose connect hands out fake clients (or fails while `failing`). */
function fakePool(options: { max?: number; connectionTimeoutMillis?: number } = {}) {
  const released: boolean[] = [];
  const pool = {
    options,
    failing: false,
    connect: vi.fn(() => {
      if (pool.failing) return Promise.reject(new Error("no connection"));
      return Promise.resolve({
        release: (destroy?: boolean) => released.push(destroy ?? false),
      } as unknown as pg.PoolClient);
    }),
  };
  return { pool: pool as typeof pool & Pick<pg.Pool, "connect">, released };
}

/** A promise and its resolver. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => vi.useRealTimers());

describe("withLockConnection (KOBE-908)", () => {
  it("holds at most half the pool for locks, at least one connection", () => {
    expect(lockSlotLimit(fakePool({ max: 10 }).pool)).toBe(5);
    expect(lockSlotLimit(fakePool({ max: 3 }).pool)).toBe(1);
    expect(lockSlotLimit(fakePool({ max: 1 }).pool)).toBe(1);
    expect(lockSlotLimit(fakePool().pool)).toBe(5);
  });

  it("makes a further lock holder wait for a released slot", async () => {
    const { pool, released } = fakePool({ max: 4 });
    const first = gate();
    const second = gate();
    const a = withLockConnection(pool, () => first.opened);
    const b = withLockConnection(pool, async (lock) => {
      await second.opened;
      lock.release(true);
    });
    let thirdRan = false;
    const c = withLockConnection(pool, () => {
      thirdRan = true;
      return Promise.resolve();
    });
    await settle();
    expect(thirdRan).toBe(false);
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(lockConnectionsHeld(pool)).toBe(2);

    first.open();
    await a;
    await c;
    expect(thirdRan).toBe(true);
    second.open();
    await b;
    // Released by the work (destroyed) once, not again when the work settled.
    expect(released).toEqual([false, false, true]);
    expect(lockConnectionsHeld(pool)).toBe(0);
  });

  it("lets a lock taken inside a lock's work go ahead without a second slot", async () => {
    const { pool } = fakePool({ max: 2 }); // one slot
    let inner: LockConnection | undefined;
    const outer = await withLockConnection(pool, async () => {
      // Without the bypass this waited for the slot its own outer lock holds.
      await withLockConnection(pool, (lock) => {
        inner = lock;
        return Promise.resolve();
      });
      return "outer";
    });
    expect(outer).toBe("outer");
    expect(inner).toBeDefined();
    expect(lockConnectionsHeld(pool)).toBe(0);
  });

  it("does not let an unrelated holder skip the queue", async () => {
    const { pool } = fakePool({ max: 2 });
    const held = gate();
    const outer = withLockConnection(pool, () => held.opened);
    let otherRan = false;
    const other = withLockConnection(pool, () => {
      otherRan = true;
      return Promise.resolve();
    });
    await settle();
    expect(otherRan).toBe(false);
    held.open();
    await Promise.all([outer, other]);
    expect(otherRan).toBe(true);
  });

  it("fails like a pool acquire timeout when no slot frees in time", async () => {
    vi.useFakeTimers();
    const { pool } = fakePool({ max: 2, connectionTimeoutMillis: 10_000 });
    const held = gate();
    const outer = withLockConnection(pool, () => held.opened);
    const late = withLockConnection(pool, () => Promise.resolve("never"));
    // pg-pool's own acquire-timeout error: callers and isRetryableConnectError already know it.
    const failed = expect(late).rejects.toThrow(/^timeout exceeded when trying to connect$/);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(pool.connect).toHaveBeenCalledTimes(1);
    // The timed-out waiter is gone: the next release frees the slot instead of granting it.
    held.open();
    await outer;
    expect(lockConnectionsHeld(pool)).toBe(0);
  });

  it("frees the slot when the connect or the work fails", async () => {
    const { pool, released } = fakePool({ max: 2 });
    pool.failing = true;
    await expect(withLockConnection(pool, () => Promise.resolve())).rejects.toThrow(
      "no connection",
    );
    expect(lockConnectionsHeld(pool)).toBe(0);

    pool.failing = false;
    await expect(withLockConnection(pool, () => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    expect(released).toEqual([false]);
    expect(lockConnectionsHeld(pool)).toBe(0);
  });
});
