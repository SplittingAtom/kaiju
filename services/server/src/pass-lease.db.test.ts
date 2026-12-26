import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { claimPassLease, withPassLease } from "./pass-lease.js";
import { createPgReconcileLock } from "./sandbox/reconcile-lock.js";
import { waitForAppSessionsToClose } from "./testing/app-sessions.js";

/** One pass per interval across replicas (KOBE-1086, KOBE-1087) against real Postgres. */
let database: TestDatabase;
let pool: pg.Pool;
const KEY = "test.pass_lease.last_pass_at";

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  pool = new pg.Pool({ connectionString: database.appUrl, max: 6 });
});
afterAll(async () => {
  await pool.end();
  await waitForAppSessionsToClose(database.appRole);
  await database.drop();
});
beforeEach(async () => {
  await pool.query("DELETE FROM site_settings WHERE key = $1", [KEY]);
});

/** Moves the stored last pass `seconds` into the past, as if that much time had gone by. */
const age = (seconds: number) =>
  pool.query(
    `UPDATE site_settings SET value = to_json(value::timestamptz - make_interval(secs => $2))#>>'{}'
      WHERE key = $1`,
    [KEY, seconds],
  );

describe("claimPassLease", () => {
  it("gives the interval to exactly one of two replicas claiming at once", async () => {
    const results = await Promise.all([
      claimPassLease(pool, KEY, 30_000),
      claimPassLease(pool, KEY, 30_000),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("refuses within the interval and grants once most of it has passed", async () => {
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(true);
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(false);
    await age(15);
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(false);
    // Timers drift: a tick a little early still counts (80 % of the interval).
    await age(10);
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(true);
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(false);
  });

  it("treats an unreadable stored value as no pass", async () => {
    await pool.query("INSERT INTO site_settings (key, value) VALUES ($1, 'garbage')", [KEY]);
    expect(await claimPassLease(pool, KEY, 30_000)).toBe(true);
  });
});

describe("withPassLease", () => {
  it("runs one pass per interval across two replicas, each with its own lock", async () => {
    const replica = () =>
      withPassLease(createPgReconcileLock(pool, undefined, "kaiju.test-pass-lease"), {
        pool,
        key: KEY,
        intervalMs: 30_000,
      });
    const a = replica();
    const b = replica();
    let passes = 0;
    const pass = () => Promise.resolve((passes += 1));
    // Ticks of both replicas within one interval: one pass.
    expect(await a.runExclusive(pass)).toEqual({ ran: true, value: 1 });
    expect(await b.runExclusive(pass)).toEqual({ ran: false });
    expect(await a.runExclusive(pass)).toEqual({ ran: false });
    // The next interval: whichever replica ticks first runs it, the other does not.
    await age(30);
    expect(await b.runExclusive(pass)).toEqual({ ran: true, value: 2 });
    expect(await a.runExclusive(pass)).toEqual({ ran: false });
    expect(passes).toBe(2);
  });

  it("does not take the interval while another replica's pass holds the lock", async () => {
    const lock = (name: string) => createPgReconcileLock(pool, undefined, name);
    const a = withPassLease(lock("kaiju.test-pass-lease-2"), {
      pool,
      key: KEY,
      intervalMs: 30_000,
    });
    const b = withPassLease(lock("kaiju.test-pass-lease-2"), {
      pool,
      key: KEY,
      intervalMs: 30_000,
    });
    const inner = await a.runExclusive(() => b.runExclusive(() => Promise.resolve("never")));
    expect(inner).toEqual({ ran: true, value: { ran: false } });
  });
});
