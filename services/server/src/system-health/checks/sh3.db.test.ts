import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { periodStarts, sql, withTeam, type KaijuDb } from "@kaiju/db";
import { runWithAuditContext } from "../../audit/context.js";
import { createPgReconcileLock } from "../../sandbox/reconcile-lock.js";
import { createTeamWithAdmin } from "../../teams/members.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import type { SystemCheckContext, SystemCheckDef } from "../checks.js";
import { SYSTEM_HEALTH_LOCK, SystemHealthRunner } from "../runner.js";
import { parseThresholds } from "../thresholds.js";
import {
  migrationsCheck,
  PG_SIZE_SAMPLES_KEY,
  pgConnectionsCheck,
  pgLongTxCheck,
  pgSizeCheck,
} from "./data/postgres.js";
import { ACTIVE_BREAK_GLASS_QUERY, breakGlassCheck } from "./security/index.js";
import { embeddingsCheck, schedulerCheck, workspaceSyncCheck } from "./services/activity.js";
import { mailCheck, readMail } from "./services/mail.js";
import { connectorsCheck, siteBudgetCheck } from "./services/site.js";
import {
  embedCallsQuery,
  embedCalls,
  overdueScheduleQuery,
  pendingSyncQuery,
  providerCallsQuery,
  providerDetails,
} from "./services/team-scans.js";

/**
 * KOBE-930 (SH-3 ac-1, ac-2, ac-3) against a real Postgres: the database checks as the app role
 * (with and without `pg_read_all_stats`), the Site and team-table reads (through `scanTeams()`),
 * their query plans, and the runner never recording a transition twice.
 */
let h: Harness;
let db: KaijuDb;
let owner: string;
let team: string;
let appRole: string;

beforeAll(async () => {
  h = await openHarness();
  db = h.deps.database.db;
  appRole = decodeURIComponent(new URL(h.appUrl).username);
  owner = await h.createUser(`sh3-owner-${randomUUID()}@example.test`, "owner");
  team = (
    await runWithAuditContext(
      { actor: { kind: "user", id: owner }, ip: null, userAgent: null },
      () => createTeamWithAdmin(db, { slug: `sh3-${Date.now()}`, name: "SH3" }, owner),
    )
  ).id;
});
afterAll(async () => {
  await h?.close();
});

const NOW = () => new Date();
const ctx = (over: Partial<SystemCheckContext> = {}): SystemCheckContext => ({
  db,
  now: NOW(),
  ...over,
});

async function asReplica(text: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

describe("database checks as the app role (ac-1)", () => {
  it("pg_connections counts client connections against max_connections", async () => {
    const r = await pgConnectionsCheck.run(ctx());
    expect(r.status).not.toBe("unknown");
    expect(r.label).toMatch(/^\d+ of \d+ connections in use$/);
  });

  it("pg_long_tx is unknown without pg_read_all_stats and sees another role's transaction with it", async () => {
    await h.admin.query(`REVOKE pg_read_all_stats FROM ${appRole}`);
    expect(await pgLongTxCheck.run(ctx())).toEqual({
      status: "unknown",
      label: "Needs pg_read_all_stats",
    });
    const other = new pg.Client({ connectionString: h.adminUrl });
    await other.connect();
    try {
      await other.query(`BEGIN`);
      await other.query(`SELECT 1`);
      await new Promise((r) => setTimeout(r, 1_200));
      await h.admin.query(`GRANT pg_read_all_stats TO ${appRole}`);
      const t = parseThresholds('{"pg_long_tx":{"minutesYellow":0.01,"minutesRed":60}}');
      const r = await pgLongTxCheck.run(ctx({ thresholds: t }));
      expect(r.status).toBe("yellow");
      expect(r.label).toMatch(/^Oldest open transaction: \d+ s$/);
    } finally {
      await other.query(`ROLLBACK`).catch(() => undefined);
      await other.end();
      await h.admin.query(`REVOKE pg_read_all_stats FROM ${appRole}`);
    }
  });

  it("migrations compares the applied head with the bundled one", async () => {
    expect(await migrationsCheck.run(ctx())).toMatchObject({ status: "green" });
    const applied = Number(
      (
        await h.admin.query(
          `SELECT max(migration_when)::text AS w FROM drizzle.kobe_grants_applied`,
        )
      ).rows[0].w,
    );
    expect((await migrationsCheck.run(ctx({ bundledMigration: () => applied + 1 }))).status).toBe(
      "red",
    );
    expect((await migrationsCheck.run(ctx({ bundledMigration: () => applied - 1 }))).status).toBe(
      "yellow",
    );
  });

  it("pg_size records a sample a day and rates the weekly growth", async () => {
    await h.admin.query(`DELETE FROM site_settings WHERE key = $1`, [PG_SIZE_SAMPLES_KEY]);
    const first = await pgSizeCheck.run(ctx());
    expect(first).toMatchObject({
      status: "green",
      label: expect.stringMatching(/not known yet$/),
    });
    // A week later the database is "twice" its size: the stored sample says it was half.
    await h.admin.query(`UPDATE site_settings SET value = $2 WHERE key = $1`, [
      PG_SIZE_SAMPLES_KEY,
      JSON.stringify([{ day: new Date().toISOString().slice(0, 10), bytes: 1_000 }]),
    ]);
    const later = await pgSizeCheck.run(ctx({ now: new Date(Date.now() + 8 * 86_400_000) }));
    expect(later.status).toBe("yellow");
    expect(later.label).toMatch(/in 7 days$/);
    const stored = JSON.parse(
      (await h.admin.query(`SELECT value FROM site_settings WHERE key = $1`, [PG_SIZE_SAMPLES_KEY]))
        .rows[0].value,
    ) as unknown[];
    expect(stored).toHaveLength(2);
  });
});

describe("Site and team reads (ac-2, ac-3)", () => {
  beforeEach(async () => {
    await h.admin.query(`DELETE FROM system_health_latest`);
    await h.admin.query(`DELETE FROM system_health_transitions`);
  });

  it("site_budget follows the Site budget alerts of the current period", async () => {
    await h.admin.query(`DELETE FROM budget_alerts`);
    expect((await siteBudgetCheck.run(ctx())).status).toBe("green");
    const month = periodStarts(new Date()).month;
    const alert = (threshold: number) =>
      asReplica(
        `INSERT INTO budget_alerts (scope, period, period_start, threshold, unit, limit_amount, spent_amount)
         VALUES ('site', 'month', $1, $2::smallint, 'usd', 100, $3::numeric)`,
        [month, threshold, threshold],
      );
    await alert(80);
    expect((await siteBudgetCheck.run(ctx())).status).toBe("yellow");
    await alert(100);
    expect((await siteBudgetCheck.run(ctx())).status).toBe("red");
    await h.admin.query(`DELETE FROM budget_alerts`);
  });

  it("connectors turns red when failing outlasts its threshold, from its own record", async () => {
    const name = `sh3-${Date.now()}`;
    await h.admin.query(
      `INSERT INTO connectors (name, url, refresh_skipped) VALUES ($1, 'https://mcp.example.test/mcp', 'probe_failed')`,
      [name],
    );
    try {
      expect((await connectorsCheck.run(ctx())).status).toBe("yellow");
      await h.admin.query(
        `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
         VALUES ('connectors', 'yellow', 'x', now(), now() - interval '2 hours')`,
      );
      const r = await connectorsCheck.run(ctx());
      expect(r.status).toBe("red");
      expect(r.label).not.toContain("example.test");
    } finally {
      await h.admin.query(`DELETE FROM connectors WHERE name = $1`, [name]);
    }
  });

  it("break_glass counts open approved grants, never red", async () => {
    expect((await breakGlassCheck.run(ctx())).status).toBe("green");
    const id = randomUUID();
    await asReplica(
      `INSERT INTO break_glass_grants (id, team_id, admin_id, approver_id, reason, status,
         self_approved, request_expires_at, decided_at, decided_by, starts_at, expires_at)
       VALUES ($1, $2, $3, $3, 'probe', 'approved', true, now() + interval '1 day', now(), $3,
               now(), now() + interval '1 hour')`,
      [id, team, owner],
    );
    try {
      expect(await breakGlassCheck.run(ctx())).toEqual({
        status: "yellow",
        label: "1 break-glass grant open",
        value: "1",
      });
    } finally {
      await asReplica(`DELETE FROM break_glass_grants WHERE id = $1`, [id]);
    }
  });

  it("scheduler and workspace_sync see the oldest waiting item across Workspaces", async () => {
    await h.admin.query(
      `INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
       VALUES ($1, $2, $3, 'p', '{"kind":"daily","at":"09:00"}', 'UTC', true, now() - interval '10 minutes')`,
      [team, owner, randomUUID()],
    );
    await h.admin.query(
      `INSERT INTO workspace_sync (team_id, user_id, pending_blobs, pending_bytes, pending_since)
       VALUES ($1, $2, 1, 10, now() - interval '3 hours')
       ON CONFLICT (team_id, user_id) DO UPDATE SET pending_blobs = 1, pending_bytes = 10,
         pending_since = excluded.pending_since`,
      [team, owner],
    );
    try {
      expect(await schedulerCheck.run(ctx())).toMatchObject({
        status: "yellow",
        label: expect.stringMatching(/^Oldest due schedule waiting (10|11) min$/),
      });
      expect((await workspaceSyncCheck.run(ctx())).status).toBe("red");
    } finally {
      await h.admin.query(`DELETE FROM schedules WHERE team_id = $1`, [team]);
      await h.admin.query(
        `UPDATE workspace_sync SET pending_blobs = 0, pending_bytes = 0, pending_since = NULL WHERE team_id = $1`,
        [team],
      );
    }
  });

  it("embeddings and the per-provider Details count the last hour's calls", async () => {
    const usage = (kind: string, model: string, status: number) =>
      h.admin.query(
        `INSERT INTO run_usage (team_id, user_id, kind, sandbox_id, run_id, route, model, status,
                                usage_source, duration_ms)
         VALUES ($1, $2, $3, CASE WHEN $3 = 'run' THEN gen_random_uuid() END,
                 CASE WHEN $3 = 'run' THEN NULL ELSE gen_random_uuid() END, 'openai', $4, $5,
                 'reported', 5)`,
        [team, owner, kind, model, status],
      );
    await usage("memory_embed", "local/embed", 200);
    await usage("memory_embed", "local/embed", 502);
    await usage("run", "alpha/m1", 500);
    await usage("run", "alpha/m1", 200);
    await usage("run", "beta/m2", 200);
    try {
      expect(await embedCalls(db, new Date(Date.now() - 3_600_000))).toEqual({
        calls: 2,
        failed: 1,
      });
      // No embedding model set: nothing to rate.
      expect((await embeddingsCheck.run(ctx())).label).toBe("No embedding model set");
      const details = await providerDetails(db, new Date());
      expect(details.find((d) => d.provider === "alpha")).toEqual({
        provider: "alpha",
        calls: 2,
        errors: 1,
      });
      // Most errors first, then most calls, then by name.
      expect(details.map((d) => d.provider)).toEqual(["alpha", "local", "beta"]);
      expect(details.find((d) => d.provider === "beta")).toMatchObject({ errors: 0 });
    } finally {
      // Append-only outside the retention sweep: removed as a replica (no triggers).
      await asReplica(`DELETE FROM run_usage WHERE team_id = $1`, [team]);
    }
  });

  it("mail reads the Site outbox's recent failures; not configured without SMTP", async () => {
    expect((await mailCheck.run(ctx())).status).toBe("not_configured");
    await h.admin.query(`DELETE FROM budget_alerts`);
    // Past periods: the guard trigger takes only the current one, so the rows go in as a replica.
    await asReplica(
      `WITH a AS (
         INSERT INTO budget_alerts (scope, period, period_start, threshold, unit, limit_amount, spent_amount)
         SELECT 'site', 'day', DATE '2000-01-01' + g, 100, 'usd', 10, 10 FROM generate_series(1, 6) g
         RETURNING id)
       INSERT INTO budget_alert_emails (alert_id, recipient_id, status, attempts, last_error, next_attempt_at)
       SELECT id, $1, 'failed', 3, 'smtp_refused', now() - interval '5 minutes' FROM a`,
      [owner],
    );
    try {
      expect(await readMail(db, new Date(), 5)).toEqual({
        failedLastHour: 6,
        recent: [true, true, true, true, true],
      });
      expect((await mailCheck.run(ctx({ mailConfigured: true }))).status).toBe("red");
    } finally {
      await h.admin.query(`DELETE FROM budget_alerts`);
    }
  });
});

describe("query plans (spec §5.3: indexes or catalog views)", () => {
  const plan = async (q: ReturnType<typeof sql>) =>
    withTeam(db, team, async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const res = await tx.execute<{ "QUERY PLAN": string }>(sql`EXPLAIN ${q}`);
      return res.rows.map((r) => r["QUERY PLAN"]).join("\n");
    });

  it("reads each team table through an index", async () => {
    const hour = new Date(Date.now() - 3_600_000).toISOString();
    for (const [q, index] of [
      [overdueScheduleQuery(team), /schedules_due_idx/],
      [pendingSyncQuery(team), /workspace_sync_team_id_user_id_pk/],
      // Either time-bounded index (on a near-empty table the planner may take the per-user one).
      [embedCallsQuery(team, hour), /run_usage_(team|user)_at_idx/],
      [providerCallsQuery(team, hour), /run_usage_(team|user)_at_idx/],
    ] as const) {
      const p = await plan(q);
      expect(p, p).toMatch(index);
      expect(p, p).not.toMatch(/Seq Scan/);
    }
  });

  it("counts open break-glass grants through their open-grant indexes", async () => {
    const res = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      return tx.execute<{ "QUERY PLAN": string }>(sql`EXPLAIN ${ACTIVE_BREAK_GLASS_QUERY}`);
    });
    const p = res.rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(p, p).toMatch(/break_glass_grants_open_idx/);
    expect(p, p).toMatch(/site_break_glass_grants_open_idx/);
  });
});

describe("runner transitions (review of KOBE-928)", () => {
  it("judges a status change against the row as written, so a concurrent write is not repeated", async () => {
    await h.admin.query(`DELETE FROM system_health_latest`);
    await h.admin.query(`DELETE FROM system_health_transitions`);
    // The check stands in for another replica that wrote the same result mid-pass.
    const racing: SystemCheckDef = {
      id: "racing",
      title: "Racing",
      card: "services",
      intervalMs: 60_000,
      href: null,
      docs: "/docs/admin/system-health#racing",
      threshold: () => null,
      run: async () => {
        await h.admin.query(
          `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
           VALUES ('racing', 'red', 'down', now(), now())`,
        );
        await h.admin.query(
          `INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
           VALUES ('racing', NULL, 'red', now())`,
        );
        return { status: "red", label: "down" };
      },
    };
    const runner = new SystemHealthRunner({
      db,
      lock: createPgReconcileLock(h.deps.database.pool, () => undefined, SYSTEM_HEALTH_LOCK),
      log: { warn: () => undefined, debug: () => undefined },
      checks: [racing],
      providerCalls: async () => ({ calls: 0, errors: 0 }),
    });
    await runner.tick();
    const t = await h.admin.query(
      `SELECT to_status FROM system_health_transitions WHERE check_id = 'racing'`,
    );
    expect(t.rows).toEqual([{ to_status: "red" }]);
  });
});
