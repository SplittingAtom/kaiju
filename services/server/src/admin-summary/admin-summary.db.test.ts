import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import { recordTeamReconcile } from "../admin-attention/reconcile-state.js";
import { teamPermissionsFor } from "../authz/permissions.js";
import { createMetricsReader } from "../session-usage/metrics.js";
import { createDeploymentReader } from "../system-health/deployments.js";
import type { TestBrowser } from "../testing/browser.js";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import { openHarness, type Harness } from "../testing/harness.js";
import {
  approvalFigures,
  approvalsQuery,
  providerErrorsQuery,
  runFigures,
  runsQuery,
  toolCallFigures,
  toolCallsQuery,
  topSkills,
  topSkillsQuery,
  usageFigures,
  usageQuery,
  windowsAt,
} from "./queries.js";
import { SUMMARY_RATE_LIMIT } from "../routes/admin-summary.js";
import { teamSummary } from "./team.js";
import { approvalTrendQuery, runTrendQuery, trendWindow, usageTrendQuery } from "./trends.js";
import { SYSTEM_CHECKS, teamReconcileCheck } from "../system-health/checks.js";
import { SystemHealthRunner } from "../system-health/runner.js";
import { createPgReconcileLock } from "../sandbox/reconcile-lock.js";

/**
 * KOBE-852 (AO-3): the console homes' summary tiles. Figures per Workspace over 24 h and 7 d from
 * runs, run events, run_usage, approvals and budgets; never another team's rows (RLS); Site
 * roll-ups through scanTeams(); the system health summary; aggregate queries on indexes.
 */
const TEAM_URL = "/v1/team/summary";
const SITE_URL = "/v1/site/summary";

let h: Harness;
let kube: FakeKube;
const ids = { owner: "", alice: "", bob: "", dave: "" };
let owner: TestBrowser;
let alice: TestBrowser;
let bob: TestBrowser;
let dave: TestBrowser;
let finance = "";
let marketing = "";

const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000);
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000);

interface Tile {
  kind: string;
  href: string | null;
  data?: Record<string, unknown>;
  error?: true;
}

async function tiles(who: TestBrowser, url: string): Promise<Tile[]> {
  const res = await who.get(url);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { tiles: Tile[] }).tiles;
}
const data = (ts: Tile[], kind: string) => {
  const t = ts.find((x) => x.kind === kind);
  expect(t, kind).toBeDefined();
  expect(t?.error, kind).toBeUndefined();
  // The daily series (KOBE-978) are checked in trends.db.test.ts.
  const { trend: _trend, ...figures } = (t?.data ?? {}) as Record<string, never>;
  return figures as Record<string, never>;
};

async function activate(b: TestBrowser, teamId: string): Promise<void> {
  const res = await b.put("/v1/me/teams/active", { teamId });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  b.team = teamId;
}

async function thread(team: string, user: string): Promise<string> {
  const t = await h.admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 't') RETURNING id`,
    [team, user],
  );
  return t.rows[0]?.id as string;
}

async function run(
  team: string,
  threadId: string,
  status: "completed" | "failed",
  at: Date,
  skills: { name: string; source: string }[] = [],
): Promise<string> {
  const id = randomUUID();
  await h.admin.query(
    `INSERT INTO runs (team_id, id, thread_id, trigger, status, started_at, ended_at, created_at,
                       skills_used)
     VALUES ($1, $2, $3, 'user', $4, $5, $5, $5, $6)`,
    [
      team,
      id,
      threadId,
      status,
      at,
      JSON.stringify(skills.map((s, i) => ({ tool_call_id: `s${i}`, ...s }))),
    ],
  );
  return id;
}

let seq = 0;
async function toolResult(team: string, runId: string, isError: boolean): Promise<void> {
  seq += 1;
  await h.admin.query(
    `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.result', $3)`,
    [
      team,
      runId,
      JSON.stringify({ tool_call_id: `c${seq}`, tool: "bash", is_error: isError, preview: "" }),
    ],
  );
}

async function usage(
  team: string,
  user: string,
  at: Date,
  o: { model?: string; status?: number; cost?: number | null; input?: number; output?: number },
): Promise<void> {
  await h.admin.query(
    `INSERT INTO run_usage (team_id, user_id, sandbox_id, at, route, model, status, input_tokens,
                            output_tokens, usage_source, cost_usd, duration_ms)
     VALUES ($1, $2, gen_random_uuid(), $3, 'openai', $4, $5, $6, $7, 'reported', $8, 100)`,
    [
      team,
      user,
      at,
      o.model ?? "openai/gpt",
      o.status ?? 200,
      o.input ?? 0,
      o.output ?? 0,
      o.cost === undefined ? 0 : o.cost,
    ],
  );
}

async function approval(
  team: string,
  runId: string,
  threadId: string,
  user: string,
  at: Date,
  answer: { afterSeconds: number } | "pending" | "expired",
): Promise<void> {
  const answered = typeof answer === "object";
  await h.admin.query(
    `INSERT INTO approvals (team_id, run_id, thread_id, connection_id, user_id, tool_call_id, tool,
                            input_canonical, risk, reasons, status, cause, decided_by, decided_at,
                            expires_at, created_at)
     VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, 'bash', '{}', 'write', '[]', $6, $7, $8, $9,
             $10, $11)`,
    [
      team,
      runId,
      threadId,
      user,
      randomUUID(),
      answered ? "denied" : answer,
      answered ? "user" : answer === "expired" ? "ttl" : null,
      answered ? user : null,
      answered
        ? new Date(at.getTime() + answer.afterSeconds * 1000)
        : answer === "expired"
          ? at
          : null,
      new Date(at.getTime() + 3_600_000),
      at,
    ],
  );
}

beforeAll(async () => {
  kube = createFakeKube();
  const node = (name: string, ready: boolean) =>
    kube.seed({
      apiVersion: "v1",
      kind: "Node",
      metadata: { name },
      status: { conditions: [{ type: "Ready", status: ready ? "True" : "False" }] },
    } as never);
  node("n1", true);
  node("n2", true);
  for (const [component, desired, available] of [
    ["server", 2, 2],
    ["web", 2, 1],
  ] as const) {
    kube.seed({
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name: `kaiju-${component}`,
        namespace: "kaiju",
        labels: { "helm.sh/chart": "kaiju-1.0.0", "app.kubernetes.io/component": component },
      },
      spec: { replicas: desired },
      status: { availableReplicas: available },
    } as never);
  }
  h = await openHarness();
  ids.owner = await h.createUser("owner@sum.test", "owner");
  ids.alice = await h.createUser("alice@sum.test");
  ids.bob = await h.createUser("bob@sum.test");
  ids.dave = await h.createUser("dave@sum.test");
  owner = await h.signIn("owner@sum.test");
  alice = await h.signIn("alice@sum.test");
  bob = await h.signIn("bob@sum.test");
  dave = await h.signIn("dave@sum.test");
  const create = async (slug: string, name: string, adminUserId: string) => {
    const res = await owner.post("/v1/site/teams", { slug, name, adminUserId });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.team.id as string;
  };
  finance = await create("finance", "Finance", ids.alice);
  marketing = await create("marketing", "Marketing", ids.dave);
  await activate(alice, finance);
  const invite = await alice.post("/v1/team/invites", { email: "bob@sum.test", role: "member" });
  expect(invite.status, JSON.stringify(invite.json)).toBe(202);
  expect((await bob.post(`/v1/me/invites/${finance}/accept`)).status).toBe(200);
  await activate(bob, finance);
  await activate(dave, marketing);

  // Finance. Runs: three today (one failed) in two threads, two three days ago (one failed), one
  // ten days ago (outside every window).
  const t1 = await thread(finance, ids.bob);
  const t2 = await thread(finance, ids.bob);
  const t3 = await thread(finance, ids.bob);
  const r1 = await run(finance, t1, "completed", minutesAgo(30), [
    { name: "xlsx", source: "team" },
    { name: "pdf", source: "catalog" },
  ]);
  await run(finance, t1, "failed", minutesAgo(20), [{ name: "secret-notes", source: "personal" }]);
  await run(finance, t2, "completed", minutesAgo(10));
  const r4 = await run(finance, t3, "failed", daysAgo(3), [{ name: "xlsx", source: "team" }]);
  await run(finance, t3, "completed", daysAgo(3));
  await run(finance, t3, "completed", daysAgo(10));
  // Tool results: two today (one failed), one failed three days ago.
  await toolResult(finance, r1, false);
  await toolResult(finance, r1, true);
  await toolResult(finance, r4, true);
  // Model calls: today two answered ($0.50, 100 tokens each) and one 503; three days ago a 429
  // that still cost $2 and 1000 tokens (a retried stream).
  await usage(finance, ids.bob, minutesAgo(10), { cost: 0.5, input: 60, output: 40 });
  await usage(finance, ids.bob, minutesAgo(10), { cost: 0.5, input: 60, output: 40 });
  await usage(finance, ids.bob, minutesAgo(10), { model: "anthropic/claude", status: 503 });
  await usage(finance, ids.bob, daysAgo(3), { status: 429, cost: 2, input: 1000 });
  await h.admin.query(
    `INSERT INTO team_budgets (team_id, monthly_usd, updated_by) VALUES ($1, 10, $2)`,
    [finance, ids.alice],
  );
  // Approvals: today one answered after 60 s and one pending; three days ago one answered after
  // 120 s and one that expired.
  await approval(finance, r1, t1, ids.bob, minutesAgo(30), { afterSeconds: 60 });
  await approval(finance, r1, t1, ids.bob, minutesAgo(25), "pending");
  await approval(finance, r4, t3, ids.bob, daysAgo(3), { afterSeconds: 120 });
  await approval(finance, r4, t3, ids.bob, daysAgo(3), "expired");

  // Marketing: six runs today, three failed; $7 of calls.
  const m1 = await thread(marketing, ids.dave);
  for (let i = 0; i < 6; i++)
    await run(marketing, m1, i < 3 ? "failed" : "completed", minutesAgo(5));
  await usage(marketing, ids.dave, minutesAgo(5), { cost: 7, input: 500 });

  await recordTeamReconcile(h.deps.database.db, { namespaces: 2, failed: 0 }, 300);
  // The model gateway applied the current provider settings a moment ago.
  await h.admin.query(
    `UPDATE model_gateway_state
        SET synced_version = desired_version, last_synced_at = now(), last_attempt_at = now()`,
  );
});

afterAll(async () => {
  await h?.close();
});

const monthOf = (d: Date) => d.toISOString().slice(0, 7);

describe("Workspace console home tiles", () => {
  it("shows runs, failures, usage vs budget, approvals, provider errors and top skills", async () => {
    const res = await alice.get(TEAM_URL);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = res.json as { tiles: Tile[]; windows: { day: string; week: string } };
    expect(body.tiles.map((t) => t.kind)).toEqual([
      "runs",
      "failures",
      "usage",
      "approvals",
      "provider_errors",
      "top_skills",
    ]);
    expect(Date.parse(body.windows.week)).toBeLessThan(Date.parse(body.windows.day));
    const ts = body.tiles;
    for (const kind of ["runs", "failures", "usage", "approvals", "provider_errors"]) {
      const trend = ts.find((t) => t.kind === kind)?.data?.trend as { points: unknown[] };
      expect(trend.points, kind).toHaveLength(7);
    }
    expect(ts.find((t) => t.kind === "top_skills")?.data?.trend).toBeUndefined();
    expect(data(ts, "runs")).toEqual({
      day: { runs: 3, conversations: 2, failedRuns: 1 },
      week: { runs: 5, conversations: 3, failedRuns: 2 },
    });
    expect(data(ts, "failures")).toEqual({
      day: { runs: 3, conversations: 2, failedRuns: 1, toolCalls: 2, failedToolCalls: 1 },
      week: { runs: 5, conversations: 3, failedRuns: 2, toolCalls: 3, failedToolCalls: 2 },
    });
    const sameMonth = monthOf(daysAgo(3)) === monthOf(new Date());
    expect(data(ts, "usage")).toEqual({
      day: { calls: 3, tokens: 200, costUsd: 1 },
      week: { calls: 4, tokens: 1200, costUsd: 3 },
      budget: {
        monthlyUsd: 10,
        monthlyTokens: null,
        monthUsd: sameMonth ? 3 : 1,
        monthTokens: sameMonth ? 1200 : 200,
      },
    });
    expect(data(ts, "approvals")).toEqual({
      day: { asked: 2, answered: 1, medianAnswerSeconds: 60 },
      week: { asked: 4, answered: 2, medianAnswerSeconds: 90 },
    });
    expect(data(ts, "provider_errors")).toEqual({
      day: { calls: 3, errors: 1 },
      week: { calls: 4, errors: 2 },
      providers: [
        { provider: "anthropic", day: 1, week: 1 },
        { provider: "openai", day: 0, week: 1 },
      ],
    });
    // Personal skills are their owner's: never named to the admin.
    expect(data(ts, "top_skills")).toEqual({
      skills: [
        { name: "xlsx", source: "team", day: 1, week: 2 },
        { name: "pdf", source: "catalog", day: 1, week: 1 },
      ],
    });
    expect(ts.find((t) => t.kind === "approvals")?.href).toBe(
      "/admin/team/audit?category=approval",
    );
    expect(ts.find((t) => t.kind === "top_skills")?.href).toBe("/admin/team/skills");
  });

  it("counts only the team's own rows: queries for another team see nothing under RLS", async () => {
    const db = h.deps.database.db;
    const w = windowsAt(new Date());
    const asked = await withTeam(db, finance, async (tx) => ({
      runs: await runFigures(tx, marketing, w),
      calls: await toolCallFigures(tx, marketing, w),
      usage: await usageFigures(tx, marketing, w),
      approvals: await approvalFigures(tx, marketing, w),
      skills: await topSkills(tx, marketing, w),
    }));
    expect(asked.runs.day.runs).toBe(0);
    expect(asked.calls.week.toolCalls).toBe(0);
    expect(asked.usage.week.calls).toBe(0);
    expect(asked.approvals.week.asked).toBe(0);
    expect(asked.skills).toEqual([]);
    // And Marketing's admin sees only Marketing.
    expect(data(await tiles(dave, TEAM_URL), "runs")).toMatchObject({
      day: { runs: 6, failedRuns: 3 },
    });
  });

  it("refuses members, and another Workspace by header", async () => {
    expect((await bob.get(TEAM_URL)).status).toBe(403);
    const other = await alice.get(TEAM_URL, { "x-kaiju-team": marketing });
    expect([403, 409]).toContain(other.status);
  });

  it("shows a tile whose query fails as an error and still loads the others", async () => {
    const db = h.deps.database.db;
    const role = await withTeam(db, finance, async (tx) => {
      const r = await tx.execute<{ u: string }>(sql`SELECT current_user AS u`);
      return r.rows[0]?.u as string;
    });
    await h.admin.query(`REVOKE SELECT ON approvals FROM "${role}"`);
    try {
      const failed: string[] = [];
      const ts = await teamSummary(
        db,
        finance,
        new Set(teamPermissionsFor("team_admin", { memorySteward: false })),
        (kind) => failed.push(kind),
        trendWindow(new Date(), 7, "UTC"),
      );
      expect(ts.find((t) => t.kind === "approvals")).toEqual({
        kind: "approvals",
        href: "/admin/team/audit?category=approval",
        error: true,
      });
      expect(failed).toEqual(["approvals"]);
      expect(ts.filter((t) => "data" in t).map((t) => t.kind)).toEqual([
        "runs",
        "failures",
        "usage",
        "provider_errors",
        "top_skills",
      ]);
    } finally {
      await h.admin.query(`GRANT SELECT ON approvals TO "${role}"`);
    }
  });
});

describe("Site console home tiles", () => {
  it("sums the Workspaces, ranks the top five and summarises system health", async () => {
    // KOBE-928: the tile reads what the System health runner recorded; one pass first.
    const runner = new SystemHealthRunner({
      db: h.deps.database.db,
      lock: createPgReconcileLock(h.deps.database.pool, () => undefined, "kaiju.system-health"),
      log: { warn: () => undefined, debug: () => undefined },
      // SH-1's checks only: SH-2/SH-3 test their own (KOBE-930).
      checks: SYSTEM_CHECKS.slice(0, 6),
      sources: {
        metrics: createMetricsReader({ kube, enabled: true, ttlMs: 0 }),
        deployments: createDeploymentReader({ kube, namespace: "kaiju", ttlMs: 0 }),
      },
    });
    expect((await runner.tick()).ran).toBe(true);
    const ts = await tiles(owner, SITE_URL);
    expect(ts.map((t) => t.kind)).toEqual([
      "runs",
      "failures",
      "usage",
      "approvals",
      "provider_errors",
      "workspaces",
      "system_health",
    ]);
    expect(data(ts, "runs")).toEqual({
      day: { runs: 9, conversations: 3, failedRuns: 4 },
      week: { runs: 11, conversations: 4, failedRuns: 5 },
    });
    expect(data(ts, "failures")).toMatchObject({ week: { toolCalls: null, failedRuns: 5 } });
    expect(data(ts, "usage")).toMatchObject({ week: { calls: 5, costUsd: 10 } });
    expect(data(ts, "approvals")).toEqual({
      day: { asked: 2, answered: 1, medianAnswerSeconds: null },
      week: { asked: 4, answered: 2, medianAnswerSeconds: null },
    });
    const ws = data(ts, "workspaces") as unknown as {
      bySpend: { name: string; costUsd: number }[];
      byFailureRate: { name: string; failureRate: number; teamId: string }[];
    };
    expect(ws.bySpend.map((r) => [r.name, r.costUsd])).toEqual([
      ["Marketing", 7],
      ["Finance", 3],
    ]);
    expect(ws.byFailureRate.map((r) => [r.name, r.failureRate])).toEqual([
      ["Marketing", 0.5],
      ["Finance", 0.4],
    ]);
    expect(ws.byFailureRate[0]?.teamId).toBe(marketing);
    const health = data(ts, "system_health") as unknown as {
      status: string;
      checks: { id: string; status: string; label: string }[];
    };
    // web is one replica short: yellow is the worst.
    expect(health.status).toBe("yellow");
    // KOBE-931: the tile links to the System health page.
    expect(ts.find((t) => t.kind === "system_health")?.href).toBe("/admin/site/health");
    expect(Object.keys(health.checks[0] ?? {})).not.toContain("changedAt");
    // KOBE-852's checks; SH-2 and SH-3 add more (their own tests).
    expect(Object.fromEntries(health.checks.map((c) => [c.id, [c.status, c.label]]))).toMatchObject(
      {
        nodes: ["green", "2 of 2 nodes ready"],
        deployments: ["yellow", "web below desired replicas"],
        postgres: ["green", "Reachable"],
        team_reconcile: ["green", "No reconcile failures"],
        // Four calls in the last hour are too few to judge the providers by.
        model_providers: ["green", "Gateway in sync; 4 calls in the last hour"],
        background_jobs: ["unknown", "No job runs recorded yet"],
      },
    );
  });

  it("reads the reconcile record only while reconciles fail, writing nothing itself", async () => {
    const db = h.deps.database.db;
    const ctx = { db, now: new Date() };
    await recordTeamReconcile(db, { namespaces: 4, failed: 1 }, 300);
    expect(await teamReconcileCheck.run(ctx)).toEqual({
      status: "red",
      label: "1 of 4 namespaces failed to reconcile",
    });
    await recordTeamReconcile(db, { namespaces: 4, failed: 0 }, 300);
    expect(await teamReconcileCheck.run(ctx)).toEqual({
      status: "green",
      label: "No reconcile failures",
    });
    // A fresh, healthy start leaves site_settings empty (kaiju restore needs that).
    const rows = await h.admin.query(`SELECT key FROM site_settings`);
    expect(rows.rows).toEqual([]);
  });

  it("refuses people without a Site role", async () => {
    expect((await alice.get(SITE_URL)).status).toBe(403);
  });
});

describe("summary queries stay on indexes (no sequential scan of run_usage)", () => {
  it("reads seeded large run_usage, runs, run_events and approvals through their indexes", async () => {
    const db = h.deps.database.db;
    const big: string[] = [];
    for (const slug of ["big-a", "big-b", "big-c"]) {
      const res = await owner.post("/v1/site/teams", { slug, name: slug, adminUserId: ids.owner });
      expect(res.status).toBe(201);
      big.push(res.json.team.id as string);
    }
    for (const team of big) {
      const t = await thread(team, ids.owner);
      await h.admin.query(
        `INSERT INTO run_usage (team_id, user_id, sandbox_id, at, route, model, status,
                                input_tokens, output_tokens, usage_source, cost_usd, duration_ms)
         SELECT $1, $2, gen_random_uuid(), now() - make_interval(mins => g), 'openai',
                CASE WHEN g % 7 = 0 THEN 'anthropic/claude' ELSE 'openai/gpt' END,
                CASE WHEN g % 50 = 0 THEN 503 ELSE 200 END, 100, 50, 'reported', 0.001, 100
           FROM generate_series(1, 40000) g`,
        [team, ids.owner],
      );
      await h.admin.query(
        `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, created_at)
         SELECT $1, $2, 'user', 'completed', now() - make_interval(mins => g),
                now() - make_interval(mins => g), now() - make_interval(mins => g)
           FROM generate_series(1, 20000) g`,
        [team, t],
      );
      // The last 3000 runs: 20 events each, mostly text deltas, every tenth a tool result (review
      // M1: the Failures tile must not read the deltas); a skill read on every 20th run; an
      // approval on every 4th, spread over four months.
      await h.admin.query(
        `INSERT INTO run_events (team_id, run_id, type, payload)
         SELECT r.team_id, r.id,
                CASE WHEN s % 10 = 0 THEN 'tool.result' ELSE 'text.delta' END,
                CASE WHEN s % 10 = 0
                     THEN jsonb_build_object('tool_call_id', 'c' || s, 'tool', 'bash',
                                             'is_error', s % 20 = 0, 'preview', '')
                     ELSE jsonb_build_object('delta', repeat('x', 40)) END
           FROM (SELECT team_id, id FROM runs WHERE team_id = $1
                  ORDER BY created_at DESC LIMIT 3000) r
          CROSS JOIN generate_series(1, 20) s`,
        [team],
      );
      await h.admin.query(
        `UPDATE runs SET skills_used = '[{"tool_call_id":"s","name":"xlsx","source":"team"}]'
          WHERE team_id = $1 AND extract(minute FROM created_at)::int % 20 = 0`,
        [team],
      );
      await h.admin.query(
        `INSERT INTO approvals (team_id, run_id, thread_id, connection_id, user_id, tool_call_id,
                                tool, input_canonical, risk, reasons, status, cause, decided_by,
                                decided_at, expires_at, created_at)
         SELECT r.team_id, r.id, r.thread_id, gen_random_uuid(), $2, 'a' || r.id, 'bash', '{}',
                'write', '[]', 'denied', 'user', $2, a.at + interval '1 minute',
                a.at + interval '1 hour', a.at
           FROM runs r
          -- Most approvals are older than the window (a team's history outgrows its last week).
          CROSS JOIN LATERAL (SELECT r.created_at - make_interval(
                                       days => (extract(minute FROM r.created_at)::int % 40) * 3)
                                     AS at) a
          WHERE r.team_id = $1 AND extract(minute FROM r.created_at)::int % 4 = 0`,
        [team, ids.owner],
      );
    }
    // KOBE-978: a Workspace's history outgrows the sparklines' 60 days (30 and the 30 before):
    // three more months of runs, model calls and approvals before the seeded fortnight.
    for (const team of big) {
      const t = await thread(team, ids.owner);
      await h.admin.query(
        `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, created_at)
         SELECT $1, $2, 'user', 'completed', a.at, a.at, a.at
           FROM generate_series(1, 40000) g
          CROSS JOIN LATERAL (SELECT now() - interval '61 days' - make_interval(mins => g * 3)
                                     AS at) a`,
        [team, t],
      );
      await h.admin.query(
        `INSERT INTO run_usage (team_id, user_id, sandbox_id, at, route, model, status,
                                input_tokens, output_tokens, usage_source, cost_usd, duration_ms)
         SELECT $1, $2, gen_random_uuid(), now() - interval '61 days' - make_interval(mins => g),
                'openai', 'openai/gpt', 200, 100, 50, 'reported', 0.001, 100
           FROM generate_series(1, 120000) g`,
        [team, ids.owner],
      );
    }
    await h.admin.query(`ANALYZE run_usage; ANALYZE runs; ANALYZE run_events; ANALYZE approvals`);
    const w = windowsAt(new Date());
    const plan = async (query: ReturnType<typeof sql>) =>
      withTeam(db, big[0] as string, async (tx) => {
        const res = await tx.execute<{ "QUERY PLAN": string }>(sql`EXPLAIN ${query}`);
        return res.rows.map((r) => r["QUERY PLAN"]).join("\n");
      });
    for (const q of [usageQuery(big[0] as string, w), providerErrorsQuery(big[0] as string, w)]) {
      const p = await plan(q);
      expect(p, p).not.toMatch(/Seq Scan on run_usage/);
      // Review L1: the time-bounded index, never the (team_id, id) key over all history.
      expect(p, p).toMatch(/run_usage_team_at_idx/);
    }
    const team = big[0] as string;
    const runsPlan = await plan(runsQuery(team, w));
    expect(runsPlan, runsPlan).not.toMatch(/Seq Scan on runs/);
    expect(runsPlan, runsPlan).toMatch(/runs_team_created_idx/);
    // Review M1: tool results through their partial index, never every event of a run.
    const toolPlan = await plan(toolCallsQuery(team, w));
    expect(toolPlan, toolPlan).not.toMatch(/Seq Scan on (runs|run_events)/);
    expect(toolPlan, toolPlan).not.toMatch(/run_events_pkey/);
    expect(toolPlan, toolPlan).toMatch(/run_events_tool_result_idx/);
    expect(toolPlan, toolPlan).toMatch(/runs_team_created_idx/);
    const approvalsPlan = await plan(approvalsQuery(team, w));
    expect(approvalsPlan, approvalsPlan).not.toMatch(/Seq Scan on approvals/);
    expect(approvalsPlan, approvalsPlan).toMatch(/approvals_team_created_idx/);
    const skillsPlan = await plan(topSkillsQuery(team, w));
    expect(skillsPlan, skillsPlan).not.toMatch(/Seq Scan on runs/);
    expect(skillsPlan, skillsPlan).toMatch(/runs_skill_uses_idx/);
    // KOBE-978: the sparklines' daily series (30 days and the 30 before) on the same indexes.
    const tw = trendWindow(new Date(), 30, "Europe/London");
    for (const [query, table, index] of [
      [runTrendQuery(team, tw), "runs", "runs_team_created_idx"],
      [usageTrendQuery(team, tw), "run_usage", "run_usage_team_at_idx"],
      // Most seeded approvals fall inside the 60 days, so the planner may take either team-led
      // index (team_id first) here; what matters is no sequential scan.
      [approvalTrendQuery(team, tw), "approvals", /approvals_(team_created|thread)_idx/],
    ] as const) {
      const p = await plan(query);
      expect(p, p).not.toMatch(new RegExp(`Seq Scan on ${table}`));
      expect(p, p).toMatch(index);
    }
    // And the figures still come out of it.
    const figures = await withTeam(db, team, (tx) => toolCallFigures(tx, team, w));
    expect(figures.week.toolCalls).toBeGreaterThan(0);
    expect(figures.week.failedToolCalls * 2).toBe(figures.week.toolCalls);
    // KOBE-978: the older history roughly doubles the seeding time.
  }, 180_000);
});

describe("rate limit", () => {
  it("limits refreshes per user", async () => {
    // The limiter reads the database clock, so a slow runner could cross its 60 s window while a
    // test sends 21 requests (KOBE-1028, KOBE-1029). Seed the counter one hit below the limit in
    // a window that starts an hour ahead: it cannot lapse while the test runs.
    const start = Date.now() + 3_600_000;
    await h.admin.query(
      `INSERT INTO kobe_rate_limits (key, count, window_start, expires_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO UPDATE SET count = $2, window_start = $3, expires_at = $4`,
      [`kobe:admin-summary:${ids.dave}`, SUMMARY_RATE_LIMIT.max - 1, start, start + 60_000],
    );
    expect((await dave.get(TEAM_URL)).status).not.toBe(429);
    expect((await dave.get(TEAM_URL)).status).toBe(429);
  });
});
