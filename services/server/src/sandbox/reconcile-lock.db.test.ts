import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { waitForAppSessionsToClose } from "../testing/app-sessions.js";
import { createPgReconcileLock } from "./reconcile-lock.js";

/** The team-namespace reconcile lock against real Postgres (KOBE-115). */
let database: TestDatabase;
let pool: pg.Pool;
beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  pool = new pg.Pool({ connectionString: database.appUrl, max: 4 });
});
afterAll(async () => {
  await pool.end();
  await waitForAppSessionsToClose(database.appRole);
  await database.drop();
});

describe("createPgReconcileLock", () => {
  it("lets one replica work at a time and frees the lock afterwards", async () => {
    const a = createPgReconcileLock(pool);
    const b = createPgReconcileLock(pool);
    let inner: unknown;
    const first = await a.runExclusive(async () => {
      inner = await b.runExclusive(() => Promise.resolve("never"));
      return "a";
    });
    expect(first).toEqual({ ran: true, value: "a" });
    expect(inner).toEqual({ ran: false });
    await expect(b.runExclusive(() => Promise.resolve("b"))).resolves.toEqual({
      ran: true,
      value: "b",
    });
  });

  it("releases the lock when the work throws", async () => {
    const lock = createPgReconcileLock(pool);
    await expect(lock.runExclusive(() => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    await expect(lock.runExclusive(() => Promise.resolve(1))).resolves.toEqual({
      ran: true,
      value: 1,
    });
  });
  it("takes a lock inside another lock's work on a pool with one lock slot (KOBE-908)", async () => {
    // Like the connector refresh pass (its own lock, then each connector's): the outer lock's
    // connection, the inner lock's, and one for the inner work's query. With three connections
    // there is one lock slot; the inner lock must not wait for the slot its outer lock holds.
    const small = new pg.Pool({ connectionString: database.appUrl, max: 3 });
    try {
      const outer = createPgReconcileLock(small, undefined, "kaiju.test-outer");
      const inner = createPgReconcileLock(small, undefined, "kaiju.test-inner");
      const result = await outer.runExclusive(() =>
        inner.runExclusive(
          async () => (await small.query<{ one: number }>("SELECT 1 AS one")).rows,
        ),
      );
      expect(result).toEqual({ ran: true, value: { ran: true, value: [{ one: 1 }] } });
    } finally {
      await small.end();
    }
  });
});
