import { EGRESS_CHANGES_CHANNEL } from "@kaiju/db";
import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { AllowlistCache } from "./allowlist.js";
import { ChangeListener } from "./change-listener.js";
import type { TunnelScope } from "./tunnel-registry.js";

/**
 * KOBE-967 ac-2: a switchover ends the listener's session (FATAL 57P01). It reconnects, LISTENs
 * again, flushes the allowlist cache and re-checks every tunnel (the catch-up for missed hints),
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
      WHERE application_name = 'kaiju-egress-proxy-listen' AND datname = current_database()`,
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

describe("egress change listener across a switchover (KOBE-967)", () => {
  it("reconnects, resubscribes and re-checks everything as its catch-up", async () => {
    let listening = false;
    let flushes = 0;
    const known: Record<string, unknown> = {
      invalidateAll: () => void flushes++,
      setListening: (on: boolean) => void (listening = on),
    };
    // Every other invalidation a hint may call is a no-op here.
    const cache = new Proxy(known, {
      get: (target, key) => target[key as string] ?? (() => undefined),
    }) as unknown as AllowlistCache;
    const scopes: TunnelScope[] = [];
    const listener = new ChangeListener({
      connectionString: inject("appUrl"),
      cache,
      logger: pino({ level: "silent" }),
      reconnectMinMs: 50,
      onChange: (scope) => void scopes.push(scope),
    });
    listener.start();
    try {
      await waitFor(() => listening);
      const [before] = await listenerPids();
      const rechecks = scopes.filter((s) => s.kind === "all").length;

      await admin.query("SELECT pg_terminate_backend($1)", [before]);
      await waitFor(() => !listening);
      await waitFor(() => listening);
      const [after] = await listenerPids();
      expect(after).not.toBe(before);
      expect(scopes.filter((s) => s.kind === "all").length).toBeGreaterThan(rechecks);

      const seen = scopes.length;
      await admin.query("SELECT pg_notify($1, $2)", [EGRESS_CHANGES_CHANNEL, "ceiling"]);
      await waitFor(() => scopes.length > seen);
    } finally {
      await listener.close();
    }
  });
});
