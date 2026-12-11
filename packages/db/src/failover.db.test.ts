import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CommitOutcomeUnknownError, createDb, type KaijuDatabase } from "./client.js";
import { isTransientDbError, retryTransient } from "./failover.js";
import { attachPoolErrorLogger } from "./test-support/pool-errors.js";
import { createTestDatabase, testServerUrl, type TestDatabase } from "./test-support/database.js";

/**
 * KOBE-967: a CloudNativePG switchover or failover ends every session on the old primary (FATAL
 * 57P01) and, for a moment, may route a new connection to an instance that is still or already a
 * standby (25006). Every app pool must survive that without crashing the process, drop the
 * broken or read-only connections, and tell a retryable failure from a COMMIT whose outcome is
 * unknown. pg_terminate_backend stands in for the switchover.
 */

let db: TestDatabase | undefined;
const database = (): TestDatabase => {
  if (!db) throw new Error("database not created");
  return db;
};
const opened: KaijuDatabase[] = [];
const open = (max = 1): KaijuDatabase => {
  const d = createDb(database().appUrl, {
    max,
    applicationName: "kaiju-failover-test",
    onConnectionError: () => undefined,
  });
  opened.push(d);
  return d;
};

beforeAll(async () => {
  db = await createTestDatabase(testServerUrl());
  const admin = new pg.Client({ connectionString: database().adminUrl });
  await admin.connect();
  try {
    // A deferred constraint trigger that sleeps at COMMIT: the window to cut the session in.
    await admin.query(`
      CREATE TABLE failover_probe (id serial PRIMARY KEY, note text NOT NULL);
      CREATE FUNCTION failover_probe_slow_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(1); RETURN NULL; END $$;
      CREATE CONSTRAINT TRIGGER failover_probe_commit AFTER INSERT ON failover_probe
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW.note = 'slow-commit') EXECUTE FUNCTION failover_probe_slow_commit();
      GRANT SELECT, INSERT ON failover_probe TO ${database().appRole};
      GRANT USAGE ON SEQUENCE failover_probe_id_seq TO ${database().appRole};`);
  } finally {
    await admin.end();
  }
}, 120_000);

afterAll(async () => {
  for (const d of opened) await d.close();
  await db?.drop();
});

async function pidOf(d: KaijuDatabase): Promise<number> {
  const { rows } = await d.pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  const pid = rows[0]?.pid;
  if (pid === undefined) throw new Error("no backend pid");
  return pid;
}

async function terminate(pid: number): Promise<void> {
  const admin = new pg.Client({ connectionString: database().adminUrl });
  await admin.connect();
  try {
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
  } finally {
    await admin.end();
  }
}

async function count(d: KaijuDatabase, note: string): Promise<number> {
  const { rows } = await d.pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM failover_probe WHERE note = $1",
    [note],
  );
  return rows[0]?.n ?? 0;
}

describe("app pools across a switchover (KOBE-967)", () => {
  it("drops a terminated idle connection without an unhandled pool error and reconnects", async () => {
    // The suite's own logger (db-setup) swallows 57P01 on pools with no listener; a second one
    // installed here sees any pool error that would have crashed a service.
    const unhandled = vi.fn();
    const uninstall = attachPoolErrorLogger(unhandled);
    try {
      const d = open();
      expect(d.pool.listenerCount("error")).toBeGreaterThan(0);
      const before = await pidOf(d);
      const removed = new Promise((resolve) => d.pool.once("remove", resolve));
      await terminate(before);
      await removed;
      expect(unhandled).not.toHaveBeenCalled();
      const after = await pidOf(d);
      expect(after).not.toBe(before);
    } finally {
      uninstall();
    }
  });

  it("fails a transaction cut before COMMIT as transient; a retry writes exactly once", async () => {
    const d = open();
    let attempts = 0;
    const errors: unknown[] = [];
    await retryTransient(
      () =>
        d.db.transaction(async (tx) => {
          attempts += 1;
          await tx.execute(sql`INSERT INTO failover_probe (note) VALUES ('retried')`);
          if (attempts === 1) {
            const { rows } = await tx.execute<{ pid: number }>(
              sql`SELECT pg_backend_pid() AS pid`,
            );
            await terminate(rows[0]?.pid ?? 0);
            await tx.execute(sql`SELECT 1`);
          }
        }),
      { delaysMs: [50, 50], onRetry: (err) => errors.push(err) },
    );
    expect(attempts).toBe(2);
    expect(errors).toHaveLength(1);
    expect(isTransientDbError(errors[0])).toBe(true);
    expect(await count(d, "retried")).toBe(1);
  });

  it("reports a connection lost during COMMIT as outcome unknown and never retries it", async () => {
    const d = open();
    let attempts = 0;
    const work = retryTransient(
      () =>
        d.db.transaction(async (tx) => {
          attempts += 1;
          const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          await tx.execute(sql`INSERT INTO failover_probe (note) VALUES ('slow-commit')`);
          // COMMIT runs the deferred trigger (1 s); the session is cut meanwhile.
          setTimeout(() => void terminate(rows[0]?.pid ?? 0), 300);
        }),
      { delaysMs: [50, 50] },
    );
    const err = await work.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(attempts).toBe(1);
    expect(chain(err).some((e) => e instanceof CommitOutcomeUnknownError)).toBe(true);
    expect(isTransientDbError(err)).toBe(false);
    // The pool still works afterwards.
    expect(await count(d, "slow-commit")).toBe(0);
  });

  it("discards a connection that turned out to be read-only (a standby) instead of reusing it", async () => {
    const d = open();
    const client = await d.pool.connect();
    let pid: number;
    try {
      // What a standby answers: a write in a read-only transaction fails with 25006.
      await client.query("SET default_transaction_read_only = on");
      pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    } finally {
      client.release();
    }
    const err = await d.db
      .execute(sql`INSERT INTO failover_probe (note) VALUES ('standby')`)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(isTransientDbError(err)).toBe(true);
    expect(chain(err).some((e) => (e as { code?: unknown }).code === "25006")).toBe(true);
    // The next statement gets a fresh connection, which can write.
    await retryTransient(() => d.db.execute(sql`INSERT INTO failover_probe (note) VALUES ('rw')`));
    expect(await pidOf(d)).not.toBe(pid);
    expect(await count(d, "rw")).toBe(1);
  });

  it("does the same inside a transaction: the ROLLBACK fails too, still transient, connection dropped", async () => {
    const d = open();
    const client = await d.pool.connect();
    let pid: number;
    try {
      await client.query("SET default_transaction_read_only = on");
      pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    } finally {
      client.release();
    }
    const err = await d.db
      .transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO failover_probe (note) VALUES ('standby-tx')`);
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(isTransientDbError(err)).toBe(true);
    expect(await pidOf(d)).not.toBe(pid);
  });
});

function chain(err: unknown): unknown[] {
  const out: unknown[] = [];
  let e = err;
  for (let i = 0; i < 8 && e !== undefined && e !== null; i++) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}
