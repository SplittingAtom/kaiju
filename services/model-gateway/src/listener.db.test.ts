import { MODELS_CHANNEL, MODELS_CONFIG_CHANGED } from "@kaiju/db";
import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ModelsListener } from "./listener.js";
import type { PrincipalCache } from "./principals.js";

/**
 * KOBE-967 ac-2: a switchover ends the listener's session (FATAL 57P01). It reconnects, LISTENs
 * again, drops every cached principal and budget (hints sent meanwhile were missed: the catch-up)
 * and applies hints sent after it is back.
 */
let admin: pg.Client;

beforeAll(async () => {
  // Same role as the listener: a role may end its own sessions.
  admin = new pg.Client({ connectionString: inject("appUrl") });
  await admin.connect();
});
afterAll(async () => {
  await admin.end();
});

async function listenerPids(): Promise<number[]> {
  const { rows } = await admin.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity
      WHERE application_name = 'kaiju-gateway-listen' AND datname = current_database()`,
  );
  return rows.map((r) => r.pid);
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("models listener across a switchover (KOBE-967)", () => {
  it("reconnects, resubscribes and drops the caches as its catch-up", async () => {
    let flushes = 0;
    let budgetFlushes = 0;
    const cache = { invalidateAll: () => void flushes++ } as unknown as PrincipalCache;
    const budgets = { invalidateAll: () => void budgetFlushes++, invalidateTeam: () => undefined };
    const listener = new ModelsListener({
      connectionString: inject("appUrl"),
      cache,
      budgets,
      logger: pino({ level: "silent" }),
    });
    listener.start();
    try {
      await waitFor(async () => (await listenerPids()).length === 1 && flushes >= 1);
      const [before] = await listenerPids();
      const afterStart = flushes;

      await admin.query("SELECT pg_terminate_backend($1)", [before]);
      await waitFor(async () => {
        const pids = await listenerPids();
        return pids.length === 1 && pids[0] !== before;
      });
      // Dropped on the loss and again once listening (hints in between were missed).
      await waitFor(() => flushes >= afterStart + 2);
      expect(budgetFlushes).toBeGreaterThanOrEqual(2);

      const reconnected = flushes;
      await admin.query("SELECT pg_notify($1, $2)", [MODELS_CHANNEL, MODELS_CONFIG_CHANGED]);
      await waitFor(() => flushes > reconnected);
    } finally {
      await listener.close();
    }
  });
});
