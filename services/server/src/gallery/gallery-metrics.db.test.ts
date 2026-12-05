import { randomUUID } from "node:crypto";
import { galleryMetricsResponseSchema } from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedGalleryAgents } from "./seed.js";
import type { GalleryDefinition } from "./definitions.js";
import { galleryMetrics } from "./metrics.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * Site-wide usage of gallery agents for the Agents page's Site tab (KOBE-891): totals over every
 * Workspace for the last 30 days, counts and timestamps only, for site admins.
 */
const finance = randomUUID();
const marketing = randomUUID();
const PATH = "/v1/site/gallery/agents/metrics";

const file = (name: string) =>
  `---\nname: ${name}\ndescription: A fixture for the metrics tests\nstarters: ["Hello"]\n---\nYou are ${name}.\n`;
const USED: GalleryDefinition = { key: "metrics-used", generation: 1, file: file("Metrics Used") };
const IDLE: GalleryDefinition = { key: "metrics-idle", generation: 1, file: file("Metrics Idle") };

let h: Harness;
let siteAdmin: TestBrowser;
let teamAdmin: TestBrowser;
let ownerId: string;
let used: string;
let idle: string;
let newestRun: string;

async function thread(team: string, agentId: string, extra = ""): Promise<string> {
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, agent_scope, agent_id, agent_version${extra ? ", is_test" : ""})
     VALUES ($1, $2, 'gallery', $3, 1${extra ? ", true" : ""}) RETURNING id`,
    [team, ownerId, agentId],
  );
  return rows[0]?.id as string;
}

async function run(team: string, threadId: string, age: string): Promise<string> {
  const { rows } = await h.admin.query<{ created_at: Date }>(
    `INSERT INTO runs (team_id, thread_id, trigger, created_at)
     VALUES ($1, $2, 'user', now() - $3::interval) RETURNING created_at`,
    [team, threadId, age],
  );
  return (rows[0]?.created_at as Date).toISOString();
}

async function usage(
  team: string,
  agentId: string,
  tokens: number,
  age: string,
  threadId: string | null = null,
): Promise<void> {
  await h.admin.query(
    `INSERT INTO run_usage (team_id, user_id, sandbox_id, kind, run_id, thread_id, agent_id, route,
       model, status, usage_source, duration_ms, input_tokens, output_tokens, at)
     VALUES ($1, $2, $3, 'run', $4, $5, $6, 'openai', 'p/m', 200, 'reported', 5, $7, $7,
       now() - $8::interval)`,
    [team, ownerId, randomUUID(), randomUUID(), threadId, agentId, tokens / 2, age],
  );
}

async function schedule(team: string, agentId: string, active: boolean): Promise<void> {
  await h.admin.query(
    `INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, paused_by)
     VALUES ($1, $2, $3, 'Daily', '{"kind":"daily","at":"08:00"}'::jsonb, 'UTC', $4, $5)`,
    [team, ownerId, agentId, active, active ? null : "team_admin"],
  );
}

beforeAll(async () => {
  h = await openHarness();
  ownerId = await h.createUser("owner@metrics.test", "owner");
  const adminId = await h.createUser("alice@metrics.test");
  for (const [id, slug] of [
    [finance, "finance"],
    [marketing, "marketing"],
  ] as const) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [id, slug]);
  }
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $3, 'team_admin'), ($2, $3, 'member'), ($1, $4, 'team_admin')`,
    [finance, marketing, ownerId, adminId],
  );
  await seedGalleryAgents(h.deps.database.db, [USED, IDLE]);
  const ids = await h.admin.query<{ id: string; gallery_key: string }>(
    `SELECT id, gallery_key FROM site_agents WHERE scope = 'gallery'`,
  );
  used = ids.rows.find((r) => r.gallery_key === USED.key)?.id as string;
  idle = ids.rows.find((r) => r.gallery_key === IDLE.key)?.id as string;

  // Finance: 2 runs in the window (one 40 days old does not count), 1000 tokens, 1 active schedule.
  const f = await thread(finance, used);
  await run(finance, f, "2 days");
  newestRun = await run(finance, f, "1 hour");
  await run(finance, f, "40 days");
  await usage(finance, used, 1000, "1 day");
  await usage(finance, used, 5000, "45 days");
  await schedule(finance, used, true);
  // A builder test pane's runs and tokens are not usage (review LOW: tokens matched runs).
  const testPane = await thread(finance, used, "test");
  await run(finance, testPane, "1 hour");
  await usage(finance, used, 7000, "1 hour", testPane);
  // Marketing: 1 run, 500 tokens, 1 paused schedule.
  const m = await thread(marketing, used);
  await run(marketing, m, "5 days");
  await usage(marketing, used, 500, "5 days");
  await schedule(marketing, used, false);

  siteAdmin = await h.signIn("owner@metrics.test");
  teamAdmin = await h.signIn("alice@metrics.test");
  for (const b of [siteAdmin, teamAdmin]) {
    expect((await b.put("/v1/me/teams/active", { teamId: finance })).status).toBe(200);
    b.team = finance;
  }
});

afterAll(async () => {
  await h?.close();
});

describe("gallery metrics (KOBE-891)", () => {
  it("adds up both Workspaces over the last 30 days", async () => {
    const res = await siteAdmin.get(PATH);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const body = galleryMetricsResponseSchema.parse(res.json);
    expect(body.windowDays).toBe(30);
    const one = body.agents.find((a) => a.agentId === used);
    expect(one).toMatchObject({
      runs: 3,
      tokens: 1500,
      workspaces: 2,
      schedules: { active: 1, paused: 1 },
    });
    // The test pane's later run is not the last run.
    expect(one?.lastRunAt).toBe(newestRun);
    expect(body.agents.find((a) => a.agentId === idle)).toEqual({
      agentId: idle,
      runs: 0,
      lastRunAt: null,
      tokens: 0,
      workspaces: 0,
      schedules: { active: 0, paused: 0 },
    });
  });

  it("names no Workspace", async () => {
    const text = JSON.stringify((await siteAdmin.get(PATH)).json);
    for (const leak of [finance, marketing, "finance", "marketing"]) {
      expect(text).not.toContain(leak);
    }
  });

  it("is for site admins only", async () => {
    expect((await teamAdmin.get(PATH)).status).toBe(403);
    expect((await h.browser().get(PATH)).status).toBe(401);
  });

  it("counts the window back from now", async () => {
    const t0 = new Date("2026-12-05T12:00:00Z");
    const first = await galleryMetrics(h.deps.database.db, { now: () => t0 });
    expect(first.since).toBe("2026-11-05T12:00:00.000Z");
    expect(first.generatedAt).toBe(t0.toISOString());
  });
});
