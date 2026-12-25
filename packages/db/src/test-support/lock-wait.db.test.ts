import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockWaiters, waitForLockWaiters } from "./lock-wait.js";

// KOBE-1104: the lock-wait helper counts only sessions of its own database that wait on a lock.

const base = process.env.KAIJU_TEST_DATABASE_URL ?? "";
const ours = `kaiju_test_${randomBytes(4).toString("hex")}_lockwait`;

describe("waitForLockWaiters (KOBE-1104)", () => {
  const admin = new pg.Client({ connectionString: base });
  const clients: pg.Client[] = [];
  const session = async () => {
    const url = new URL(base);
    url.pathname = `/${ours}`;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    clients.push(c);
    return c;
  };

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${ours}`);
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.end()));
    await admin.query(`DROP DATABASE IF EXISTS ${ours} WITH (FORCE)`);
    await admin.end();
  });

  it("sees a session blocked on an advisory lock, then none once it is granted", async () => {
    const [holder, waiter, observer] = [await session(), await session(), await session()];
    expect(await lockWaiters(observer)).toBe(0);
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(1104)");
    const blocked = waiter.query("SELECT pg_advisory_lock(1104)");
    expect(await waitForLockWaiters(observer)).toBe(1);
    await holder.query("COMMIT");
    await blocked;
    expect(await lockWaiters(observer)).toBe(0);
    await waiter.query("SELECT pg_advisory_unlock(1104)");
  });

  it("names what it waited for on timeout", async () => {
    const observer = await session();
    await expect(waitForLockWaiters(observer, { count: 1, timeout: 50 })).rejects.toThrow(
      /waiting for 1 session\(s\) waiting on a lock/,
    );
  });
});
