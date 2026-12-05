import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { connectForLock, lockConnectionsHeld, lockSlotLimit } from "./lock-connections.js";

/** A pool whose connect hands out fake clients (or fails while `failing`). */
function fakePool(max?: number) {
  const released: boolean[] = [];
  const pool = {
    options: max === undefined ? {} : { max },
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

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("connectForLock (KOBE-908)", () => {
  it("holds at most half the pool for locks, at least one connection", () => {
    expect(lockSlotLimit(fakePool(10).pool)).toBe(5);
    expect(lockSlotLimit(fakePool(3).pool)).toBe(1);
    expect(lockSlotLimit(fakePool(1).pool)).toBe(1);
    expect(lockSlotLimit(fakePool().pool)).toBe(5);
  });

  it("makes a further lock holder wait for a released slot", async () => {
    const { pool, released } = fakePool(4);
    const first = await connectForLock(pool);
    const second = await connectForLock(pool);
    let third: Awaited<ReturnType<typeof connectForLock>> | undefined;
    void connectForLock(pool).then((c) => (third = c));
    await settle();
    expect(third).toBeUndefined();
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(lockConnectionsHeld(pool)).toBe(2);

    first.release();
    await settle();
    expect(third).toBeDefined();
    expect(pool.connect).toHaveBeenCalledTimes(3);
    expect(lockConnectionsHeld(pool)).toBe(2);

    second.release(true);
    third?.release();
    expect(released).toEqual([false, true, false]);
    expect(lockConnectionsHeld(pool)).toBe(0);
  });

  it("frees the slot when the connect fails, and counts a double release once", async () => {
    const { pool, released } = fakePool(2);
    pool.failing = true;
    await expect(connectForLock(pool)).rejects.toThrow("no connection");
    expect(lockConnectionsHeld(pool)).toBe(0);

    pool.failing = false;
    const held = await connectForLock(pool);
    held.release();
    held.release();
    expect(released).toEqual([false]);
    expect(lockConnectionsHeld(pool)).toBe(0);
    await connectForLock(pool).then((c) => c.release());
    expect(lockConnectionsHeld(pool)).toBe(0);
  });
});
