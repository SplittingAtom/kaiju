import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPgReconcileLock } from "../sandbox/reconcile-lock.js";
import { CHECK_CARDS, FAST_INTERVAL_MS, SYSTEM_CHECKS } from "../system-health/checks.js";
import { pgConnectionsCheck } from "../system-health/checks/data/postgres.js";
import type { SystemCheckDef } from "../system-health/checks.js";
import { SystemHealthHandle } from "../system-health/handle.js";
import { SYSTEM_HEALTH_LOCK, SystemHealthRunner } from "../system-health/runner.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-931 (System health SH-4, ac-1, ac-5): the page's API. Site admins only; the page reads the
 * runner's record (cards, rows worst first, thresholds in force, the 24 h strip); Refresh runs
 * the fast checks at most once per 30 s for the Site; the test-only threshold override exists
 * only when the chart turns it on, forces a row red at once, expires and is audited.
 */
const URL = "/v1/site/system-health";
let h: Harness;
let handle: SystemHealthHandle;
let admin: TestBrowser;
let user: TestBrowser;
let runner: SystemHealthRunner;
const runs: string[] = [];

/** A fast check that only counts its runs (Refresh's target). */
const counter: SystemCheckDef = {
  id: "postgres",
  title: "Postgres",
  card: "database",
  intervalMs: FAST_INTERVAL_MS,
  href: null,
  docs: "/docs/admin/system-health#postgres",
  threshold: () => null,
  run: async () => {
    runs.push("postgres");
    return { status: "green", label: "Reachable", value: "1 ms" };
  },
};

beforeAll(async () => {
  h = await openHarness({}, (deps) => {
    handle = new SystemHealthHandle({ db: deps.database.db, testOverrides: true });
    return { systemHealth: handle };
  });
  runner = new SystemHealthRunner({
    db: h.deps.database.db,
    lock: createPgReconcileLock(h.deps.database.pool, () => undefined, SYSTEM_HEALTH_LOCK),
    log: { warn: () => undefined, debug: () => undefined },
    checks: [counter, pgConnectionsCheck],
    thresholdsNow: (now) => handle.thresholds(now),
    expiredOverride: (now) => handle.expireTestOverride(now),
    providerCalls: async () => ({ calls: 0, errors: 0 }),
  });
  handle.attach(runner, {});
  await h.createUser("owner@health.test", "owner");
  await h.createUser("user@health.test");
  admin = await h.signIn("owner@health.test");
  user = await h.signIn("user@health.test");
});

afterAll(async () => {
  await h?.close();
});

beforeEach(async () => {
  await h.admin.query(`DELETE FROM system_health_latest`);
  await h.admin.query(`DELETE FROM system_health_transitions`);
  await h.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE '%system-health-refresh%'`);
  await h.admin.query(`DELETE FROM site_settings WHERE key = 'system_health.test_override'`);
  runs.length = 0;
});

interface Row {
  id: string;
  card: string;
  status: string;
  label: string;
  threshold: string | null;
  href: string | null;
  docs: string;
  history: (string | null)[];
}
interface Body {
  status: string;
  cards: { id: string; title: string; status: string; summary: string }[];
  checks: Row[];
  history: { cellMinutes: number };
  testOverride?: { checks: string[]; expiresAt: string } | null;
  refreshed?: boolean;
}

const latest = (id: string, status: string, label: string, ageMs = 1_000) =>
  h.admin.query(
    `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
     VALUES ($1, $2, $3, now() - $4 * interval '1 millisecond', now() - interval '1 hour')`,
    [id, status, label, ageMs],
  );

describe("GET /v1/site/system-health", () => {
  it("is for Site admins only", async () => {
    expect((await user.get(URL)).status).toBe(403);
    expect((await user.get(`${URL}/details`)).status).toBe(403);
    expect((await user.post(`${URL}/refresh`)).status).toBe(403);
  });

  it("shows five cards and every check, worst first in each card, not configured last", async () => {
    await latest("nodes", "green", "2 of 2 nodes ready");
    await latest("deployments", "red", "web not running");
    await latest("node_disk", "not_configured", "Prometheus not configured");
    await latest("postgres", "yellow", "Reachable, slow (1200 ms)");
    const res = await admin.get(URL);
    expect(res.status).toBe(200);
    const body = res.json as Body;
    expect(body.cards.map((c) => c.id)).toEqual([...CHECK_CARDS]);
    expect(body.status).toBe("red");
    expect(body.cards.find((c) => c.id === "compute")).toMatchObject({
      status: "red",
      summary: "Kaiju services: web not running",
    });
    expect(body.checks.map((c) => c.id).sort()).toEqual(SYSTEM_CHECKS.map((c) => c.id).sort());
    const compute = body.checks.filter((c) => c.card === "compute");
    expect(compute[0]?.id).toBe("deployments");
    const storage = body.checks.filter((c) => c.card === "storage");
    expect(storage.at(-1)).toMatchObject({ id: "node_disk", status: "not_configured" });
    // A check the runner has not written yet reads unknown, never green.
    expect(body.checks.find((c) => c.id === "pg_size")).toMatchObject({
      status: "unknown",
      label: "Not checked yet",
    });
    // The threshold text in force, the fix link and the guide anchor.
    expect(body.checks.find((c) => c.id === "postgres")).toMatchObject({
      threshold: "Problem: not reachable; warning: slower than 1000 ms",
      docs: "/docs/admin/system-health#postgres",
    });
    expect(body.testOverride).toBeNull();
  });

  it("draws the 24 h strip from the transitions", async () => {
    await h.admin.query(
      `INSERT INTO system_health_transitions (check_id, from_status, to_status, at) VALUES
         ('nodes', NULL, 'green', now() - interval '30 hours'),
         ('nodes', 'green', 'red', now() - interval '2 hours'),
         ('nodes', 'red', 'green', now() - interval '100 minutes')`,
    );
    const body = (await admin.get(URL)).json as Body;
    expect(body.history.cellMinutes).toBe(15);
    const cells = body.checks.find((c) => c.id === "nodes")?.history ?? [];
    expect(cells).toHaveLength(96);
    expect(cells[0]).toBe("green");
    expect(cells.filter((c) => c === "red").length).toBeGreaterThanOrEqual(1);
    expect(cells.at(-1)).toBe("green");
    const none = body.checks.find((c) => c.id === "pg_size")?.history;
    expect(none?.every((c) => c === null)).toBe(true);
  });
});

describe("POST /v1/site/system-health/refresh", () => {
  it("re-runs the fast checks once per 30 s for the whole Site", async () => {
    const first = (await admin.post(`${URL}/refresh`)).json as Body;
    expect(first.refreshed).toBe(true);
    expect(runs).toEqual(["postgres"]);
    expect(first.checks.find((c) => c.id === "postgres")?.status).toBe("green");
    // A second click (any admin, any replica) inside the window answers the latest result.
    const second = await admin.post(`${URL}/refresh`);
    expect(second.status).toBe(200);
    expect((second.json as Body).refreshed).toBe(false);
    expect(runs).toEqual(["postgres"]);
  });

  it("uses the window only when a pass runs (KOBE-951 ac-3)", async () => {
    // Another replica holds the runner lock: nothing runs here, and the window stays open.
    handle.attach({ refresh: async () => ({ ran: false }) }, {});
    try {
      const busy = (await admin.post(`${URL}/refresh`)).json as Body;
      expect(busy.refreshed).toBe(false);
    } finally {
      handle.attach(runner, {});
    }
    const next = (await admin.post(`${URL}/refresh`)).json as Body;
    expect(next.refreshed).toBe(true);
    expect(runs).toEqual(["postgres"]);
    expect(((await admin.post(`${URL}/refresh`)).json as Body).refreshed).toBe(false);
  });
});

describe("the test-only threshold override (ac-5)", () => {
  it("forces a row red at once, shows the threshold in force, and clears", async () => {
    const put = await admin.put(`${URL}/test-override`, {
      thresholds: { pg_connections: { shareYellow: 0.0001, shareRed: 0.0001 } },
      minutes: 5,
    });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    const body = put.json as Body;
    expect(body.testOverride?.checks).toEqual(["pg_connections"]);
    expect(body.checks.find((c) => c.id === "pg_connections")).toMatchObject({
      status: "red",
      threshold: "Problem: 0 % of max_connections in use; warning: 0 %",
      href: null,
      docs: "/docs/admin/system-health#pg-connections",
    });
    expect(body.cards.find((c) => c.id === "database")?.status).toBe("red");
    const cleared = (await admin.delete(`${URL}/test-override`)).json as Body;
    expect(cleared.testOverride).toBeNull();
    expect(cleared.checks.find((c) => c.id === "pg_connections")?.status).toBe("green");
    const audit = await h.admin.query<{ target: { checks: string[]; minutes: number } }>(
      `SELECT target FROM audit_log WHERE action = 'site.system_health.test_override' ORDER BY seq`,
    );
    expect(audit.rows.map((r) => r.target)).toEqual([
      { checks: ["pg_connections"], minutes: 5 },
      { checks: ["pg_connections"], minutes: 0 },
    ]);
  });

  it("refuses what the Helm override would refuse, and longer than 15 minutes", async () => {
    for (const bad of [
      { thresholds: { pg_connections: { shareYellow: 0.9, shareRed: 0.5 } } },
      { thresholds: { no_such_check: { x: 1 } } },
      { thresholds: { pg_connections: { shareRed: 0.1 } }, minutes: 60 },
      // KOBE-951: at least one threshold (ac-1), and only toward red (ac-4).
      { thresholds: {} },
      { thresholds: { pg_connections: {} } },
      { thresholds: { pg_connections: { shareRed: 0.99 } } },
    ]) {
      expect((await admin.put(`${URL}/test-override`, bad)).status).toBe(400);
    }
    expect((await user.put(`${URL}/test-override`, {})).status).toBe(403);
  });

  it("expires on its own", async () => {
    await h.admin.query(
      `INSERT INTO site_settings (key, value) VALUES ('system_health.test_override', $1)`,
      [
        JSON.stringify({
          thresholds: { pg_connections: { shareYellow: 0.0001, shareRed: 0.0001 } },
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        }),
      ],
    );
    const body = (await admin.get(URL)).json as Body;
    expect(body.testOverride).toBeNull();
    expect((await handle.thresholds()).pg_connections.shareRed).toBe(0.9);
  });

  it("re-runs the checks it named when it expires, and audits that (KOBE-951 ac-2)", async () => {
    await latest("pg_connections", "red", "Forced red", 0);
    await h.admin.query(
      `INSERT INTO site_settings (key, value) VALUES ('system_health.test_override', $1)`,
      [
        JSON.stringify({
          thresholds: { pg_connections: { shareYellow: 0.0001, shareRed: 0.0001 } },
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        }),
      ],
    );
    const tick = await runner.tick();
    expect(tick.ran && tick.checked).toContain("pg_connections");
    const body = (await admin.get(URL)).json as Body;
    expect(body.checks.find((c) => c.id === "pg_connections")?.status).toBe("green");
    const left = await h.admin.query(
      `SELECT 1 FROM site_settings WHERE key = 'system_health.test_override'`,
    );
    expect(left.rowCount).toBe(0);
    const audit = await h.admin.query<{ target: unknown; actor_kind: string }>(
      `SELECT target, actor_kind FROM audit_log
        WHERE action = 'site.system_health.test_override' ORDER BY seq DESC LIMIT 1`,
    );
    expect(audit.rows[0]).toEqual({
      target: { checks: ["pg_connections"], minutes: 0, expired: true },
      actor_kind: "system",
    });
    // Once only: the next pass finds nothing to expire.
    expect(await handle.expireTestOverride(new Date())).toEqual([]);
  });

  it("leaves an override in force alone", async () => {
    await admin.put(`${URL}/test-override`, {
      thresholds: { pg_connections: { shareYellow: 0.4, shareRed: 0.5 } },
    });
    expect(await handle.expireTestOverride(new Date())).toEqual([]);
    expect((await handle.thresholds()).pg_connections.shareRed).toBe(0.5);
  });

  it("does not exist unless the chart turns it on", async () => {
    const off = new SystemHealthHandle({ db: h.deps.database.db });
    const { siteSystemHealthRoutes } = await import("./site-system-health.js");
    const { Hono } = await import("hono");
    const app = new Hono<{ Variables: { siteRole: "owner" } }>();
    app.use(async (c, next) => {
      c.set("siteRole", "owner");
      await next();
    });
    app.route(URL, siteSystemHealthRoutes(h.deps.database.db, off) as never);
    const res = await app.request(`${URL}/test-override`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thresholds: { pg_connections: { shareRed: 0.1 } } }),
    });
    expect(res.status).toBe(404);
    const body = (await (await app.request(URL)).json()) as Body;
    expect("testOverride" in body).toBe(false);
  });
});
