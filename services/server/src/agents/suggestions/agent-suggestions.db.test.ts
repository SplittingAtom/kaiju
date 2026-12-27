import { randomUUID } from "node:crypto";
import pg from "pg";
import type { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { sql, withTeam, withUser } from "@kaiju/db";
import { createApp } from "../../app.js";
import { createServerDeps, type ServerDeps } from "../../deps.js";
import { delegationEnv } from "../../kaiju-mcp/delegation.js";
import { waitForAppSessionsToClose } from "../../testing/app-sessions.js";
import { TestBrowser } from "../../testing/browser.js";
import { fakeIsolation } from "../../testing/isolation.js";
import { MemoryMailer } from "../../testing/mailer.js";

/**
 * Agent suggestions from memory (KOBE-1036, Agent builder AGB-7, spec 5.13, AB-17) end to end
 * through `/v1/me/agent-suggestions`: the signal from the member's own memories only, the weekly
 * cap, Not now and Don't suggest again, the My memory switch, memory off (Site, Workspace, agent),
 * no offer for scheduled, test, eval or someone else's runs, Build it handing back only the
 * member's own notes, an audit without memory text, member sessions only, and the user table's row
 * security (KOBE-1097). Own throwaway database.
 */
const PUBLIC_URL = "http://kaiju.test";
const PASSWORD = "a long enough password";
const URL = "/v1/me/agent-suggestions";

type Person = "owner" | "erin" | "dana";
const PEOPLE: readonly Person[] = ["owner", "erin", "dana"];
const ids = {} as Record<Person, string>;
const as = {} as Record<Person, TestBrowser>;
const ops = randomUUID();
const STATEMENTS = [
  "Pull jira issues as a table with owner and due date",
  "In jira, always filter to my open bugs first",
  "Summarise jira sprints with a burndown line",
] as const;

let database: TestDatabase;
let deps: ServerDeps;
let app: Hono;
let admin: pg.Client;

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  deps = createServerDeps({
    isolation: fakeIsolation().probe,
    databaseUrl: database.appUrl,
    publicUrl: PUBLIC_URL,
    authSecret: "s".repeat(48),
    setupToken: "setup-token-for-agent-suggestion-tests",
    trustedProxies: ["127.0.0.1/32"],
    mailer: new MemoryMailer(),
  });
  app = createApp(deps);
  for (const who of PEOPLE) {
    const user = await deps.createUserWithPassword(
      { email: `${who}@suggest.test`, name: who, password: PASSWORD },
      who === "owner" ? { siteRole: "owner" } : {},
    );
    ids[who] = user.id;
  }
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'ops', 'Ops')`, [ops]);
  for (const [who, role] of [
    ["erin", "contributor"],
    ["dana", "member"],
    // KOBE-1033: the Site owner publishes team agents with an override (no Orbit evaluator here).
    ["owner", "team_admin"],
  ] as const)
    await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      ops,
      ids[who],
      role,
    ]);
  for (const who of PEOPLE) {
    const b = new TestBrowser(app, PUBLIC_URL);
    const res = await b.post("/api/auth/sign-in/email", {
      email: `${who}@suggest.test`,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect((await b.put("/v1/me/teams/active", { teamId: ops })).status).toBe(200);
    b.team = ops;
    as[who] = b;
  }
  // The Workspace's jira connector: a name members can use here.
  const c = await admin.query<{ id: string }>(
    `INSERT INTO connectors (name, url, created_by) VALUES ('jira', 'https://jira.example/mcp', $1)
     RETURNING id`,
    [ids.owner],
  );
  await admin.query(
    `INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`,
    [ops, c.rows[0]?.id, ids.owner],
  );
});

afterAll(async () => {
  await admin?.end();
  await deps?.close();
  if (database) {
    await waitForAppSessionsToClose(database.appRole);
    await database.drop();
  }
});

beforeEach(async () => {
  await admin.query(`DELETE FROM agent_suggestion_state`);
  await admin.query(`UPDATE semantic_memory_items SET status = 'archived' WHERE status = 'active'`);
  await admin.query(`DELETE FROM team_memory_settings`);
  await admin.query(`DELETE FROM site_settings WHERE key LIKE 'memory.%'`);
});

async function thread(who: Person, opts: { scheduled?: boolean; skillEval?: boolean } = {}) {
  let scheduleId: string | null = null;
  if (opts.scheduled) {
    const s = await admin.query<{ id: string }>(
      `INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
       VALUES ($1, $2, gen_random_uuid(), 'Daily', '{"kind":"daily","at":"08:00"}'::jsonb, 'UTC',
               true, now() + interval '1 day') RETURNING id`,
      [ops, ids[who]],
    );
    scheduleId = s.rows[0]?.id ?? null;
  }
  const t = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title, schedule_id, skill_eval)
     VALUES ($1, $2, 'Chat', $3, $4) RETURNING id`,
    [ops, ids[who], scheduleId, opts.skillEval ?? false],
  );
  return t.rows[0]?.id ?? "";
}

async function run(
  threadId: string,
  opts: { trigger?: "user" | "schedule"; status?: string; endedAgo?: string } = {},
) {
  const r = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, input)
     VALUES ($1, $2, $3, $4::run_status, now() - interval '1 minute',
             CASE WHEN $4::text IN ('running', 'queued') THEN NULL
                  ELSE now() - $5::interval END, 'hi')
     RETURNING id`,
    [ops, threadId, opts.trigger ?? "user", opts.status ?? "completed", opts.endedAgo ?? "5 s"],
  );
  return r.rows[0]?.id ?? "";
}

/** One of `who`'s own memories in Ops, first saved in `threadId`. */
async function memory(
  who: Person,
  statement: string,
  threadId: string | null,
  opts: { kind?: string; tags?: string[]; scope?: "user" | "team" } = {},
) {
  const id = randomUUID();
  const scope = opts.scope ?? "user";
  await admin.query("BEGIN");
  await admin.query(
    `INSERT INTO semantic_memory_items (team_id, id, scope, owner_user_id, kind, tags)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      ops,
      id,
      scope,
      scope === "user" ? ids[who] : null,
      opts.kind ?? "preference",
      opts.tags ?? ["reports"],
    ],
  );
  await admin.query(
    `INSERT INTO semantic_memory_item_versions
       (team_id, item_id, version, statement, actor_user_id, actor_kind, source_thread_id,
        source_entry_ids)
     VALUES ($1, $2, 1, $3, $4, 'user', $5, $6)`,
    [ops, id, statement, ids[who], threadId, threadId ? ["e1"] : null],
  );
  await admin.query("COMMIT");
  return id;
}

/** Three of `who`'s jira preferences from two conversations: a repeated setup. */
async function repeatedSetup(who: Person = "erin") {
  const [t1, t2] = [await thread(who), await thread(who)];
  return [
    await memory(who, STATEMENTS[0], t1),
    await memory(who, STATEMENTS[1], t1),
    await memory(who, STATEMENTS[2], t2),
  ];
}

interface Offer {
  text: string;
  topic: string;
  topicKind: string;
  itemIds: string[];
}

async function check(who: Person, runId: string): Promise<Offer | null> {
  const res = await as[who as "erin"].post(`${URL}/check`, { runId });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { offer: Offer | null }).offer;
}

const freshRun = async (who: Person = "erin") => run(await thread(who));

const auditRows = async (action: string) =>
  (
    await admin.query<{ target: Record<string, unknown>; team_id: string; actor_id: string }>(
      `SELECT target, team_id, actor_id FROM audit_log WHERE action = $1 ORDER BY seq`,
      [action],
    )
  ).rows;

describe("the signal", () => {
  it("offers after an interactive turn when the member's own memories repeat a setup", async () => {
    const items = await repeatedSetup();
    const offer = await check("erin", await freshRun());
    expect(offer).toEqual({
      text: "You set up jira the same way often. Build an agent for it?",
      topic: "jira",
      topicKind: "connector",
      itemIds: expect.arrayContaining(items) as unknown as string[],
    });
    // The audit has the kind and a count, never the name, tags or any memory text.
    const rows = await auditRows("agent.suggestion.offered");
    const last = rows.at(-1);
    expect(last).toMatchObject({ team_id: ops, actor_id: ids.erin });
    expect(last?.target).toMatchObject({ topicKind: "connector", itemCount: 3 });
    const text = JSON.stringify(last?.target);
    for (const s of [...STATEMENTS, "jira", "reports"]) expect(text).not.toContain(s);
  });

  it("needs three memories in two conversations sharing tags", async () => {
    const t1 = await thread("erin");
    await memory("erin", STATEMENTS[0], t1);
    await memory("erin", STATEMENTS[1], t1);
    expect(await check("erin", await freshRun())).toBeNull();
    await memory("erin", STATEMENTS[2], t1);
    expect(await check("erin", await freshRun()), "one conversation").toBeNull();
    await memory("erin", "jira boards by team", await thread("erin"), { tags: ["other"] });
    expect(await check("erin", await freshRun()), "other tags").toBeNull();
    await memory("erin", "jira: link the epic", await thread("erin"), { kind: "fact" });
    expect(await check("erin", await freshRun()), "a fact").toBeNull();
    await memory("erin", "jira: link the epic", await thread("erin"));
    expect(await check("erin", await freshRun())).not.toBeNull();
  });

  it("reads only the member's own memories, never another member's or the Workspace's", async () => {
    await repeatedSetup("dana");
    const t = await thread("erin");
    for (const s of STATEMENTS) await memory("erin", s, t, { scope: "team" });
    expect(await check("erin", await freshRun())).toBeNull();
    expect(await check("dana", await freshRun("dana"))).not.toBeNull();
  });

  it("skips a setup an agent the member owns already names", async () => {
    await repeatedSetup();
    const res = await as.erin.post("/v1/agents", {
      scope: "personal",
      frontmatter: { name: "Jira helper", connectors: ["jira"] },
      prompt: "Help with jira.",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const agentId = (res.json as { agent: { id: string } }).agent.id;
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(`UPDATE site_agents SET archived_at = now() WHERE id = $1`, [agentId]);
    expect(await check("erin", await freshRun())).not.toBeNull();
  });
});

describe("which turns", () => {
  it("never offers for a scheduled run, a test chat, an eval, a running or old run, or another member's", async () => {
    await repeatedSetup();
    const offers = (await auditRows("agent.suggestion.offered")).length;
    const scheduled = await thread("erin", { scheduled: true });
    expect(await check("erin", await run(scheduled, { trigger: "schedule" }))).toBeNull();
    expect(await check("erin", await run(scheduled))).toBeNull();
    const test = await thread("erin");
    await admin.query(`UPDATE threads SET skill_test = true WHERE id = $1`, [test]);
    expect(await check("erin", await run(test))).toBeNull();
    const evalThread = await thread("erin", { skillEval: true });
    expect(await check("erin", await run(evalThread))).toBeNull();
    expect(await check("erin", await run(await thread("erin"), { status: "running" }))).toBeNull();
    expect(await check("erin", await run(await thread("erin"), { status: "failed" }))).toBeNull();
    expect(await check("erin", await run(await thread("erin"), { endedAgo: "1 hour" }))).toBeNull();
    expect(await check("erin", await freshRun("dana"))).toBeNull();
    expect(await check("erin", randomUUID())).toBeNull();
    expect(await auditRows("agent.suggestion.offered")).toHaveLength(offers);
    expect(await check("erin", await freshRun())).not.toBeNull();
  });
});

describe("memory off", () => {
  it("never offers while the Site or Workspace turns memory or memories off", async () => {
    await repeatedSetup();
    await admin.query(`INSERT INTO site_settings (key, value) VALUES ('memory.enabled', 'false')`);
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(`DELETE FROM site_settings WHERE key LIKE 'memory.%'`);
    await admin.query(
      `INSERT INTO site_settings (key, value) VALUES ('memory.memories_enabled', 'false')`,
    );
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(`DELETE FROM site_settings WHERE key LIKE 'memory.%'`);
    await admin.query(
      `INSERT INTO team_memory_settings (team_id, memory_enabled, project_memory_enabled, updated_by)
       VALUES ($1, false, true, $2)`,
      [ops, ids.owner],
    );
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(`DELETE FROM team_memory_settings`);
    expect(await check("erin", await freshRun())).not.toBeNull();
  });

  it("never offers after a turn of an agent whose memory is Off", async () => {
    await repeatedSetup();
    const created = await as.erin.post("/v1/agents", {
      scope: "team",
      frontmatter: { name: "Quiet" },
      prompt: "You are quiet.",
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const agentId = (created.json as { agent: { id: string } }).agent.id;
    // A team agent needs an Orbit check (KOBE-1033): the Site owner overrides, as no evaluator runs here.
    const published = await as.owner.request(
      "POST",
      `/v1/agents/${agentId}/publish`,
      { override: { reason: "No Orbit evaluator in tests" } },
      { "if-match": "*" },
    );
    expect(published.status, JSON.stringify(published.json)).toBe(201);
    const set = await as.erin.post(`/v1/agents/${agentId}/memory`, { memory: "off" });
    expect(set.status, JSON.stringify(set.json)).toBe(201);
    const version = (set.json as { version: { version: number } }).version.version;
    const t = await thread("erin");
    await admin.query(
      `UPDATE threads SET agent_scope = 'team', agent_id = $2, agent_version = $3 WHERE id = $1`,
      [t, agentId, version],
    );
    expect(await check("erin", await run(t))).toBeNull();
  });
});

describe("throttle and answers", () => {
  it("offers at most once in 7 days, site-wide per member", async () => {
    await repeatedSetup();
    expect(await check("erin", await freshRun())).not.toBeNull();
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(
      `UPDATE agent_suggestion_state SET last_offered_at = now() - interval '6 days 23 hours'`,
    );
    expect(await check("erin", await freshRun())).toBeNull();
    await admin.query(
      `UPDATE agent_suggestion_state SET last_offered_at = now() - interval '7 days 1 minute'`,
    );
    expect(await check("erin", await freshRun())).not.toBeNull();
  });

  it("Not now records the answer and keeps suggestions on", async () => {
    await repeatedSetup();
    expect(await check("erin", await freshRun())).not.toBeNull();
    const res = await as.erin.post(`${URL}/answer`, { answer: "not_now" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ notes: [] });
    expect((await auditRows("agent.suggestion.answered")).at(-1)?.target).toEqual({
      answer: "not_now",
      via: "offer",
    });
    expect((await as.erin.get(`${URL}/settings`)).json).toEqual({ enabled: true });
  });

  it("Don't suggest again turns suggestions off until the My memory switch turns them on", async () => {
    await repeatedSetup();
    expect(await check("erin", await freshRun())).not.toBeNull();
    expect((await as.erin.post(`${URL}/answer`, { answer: "never" })).status).toBe(200);
    await admin.query(
      `UPDATE agent_suggestion_state SET last_offered_at = now() - interval '30 days'`,
    );
    expect(await check("erin", await freshRun())).toBeNull();
    expect((await as.erin.get(`${URL}/settings`)).json).toEqual({ enabled: false });
    const on = await as.erin.put(`${URL}/settings`, { enabled: true });
    expect(on.json).toEqual({ enabled: true });
    expect((await auditRows("agent.suggestion.answered")).at(-1)?.target).toEqual({
      answer: "turned_on",
      via: "settings",
    });
    expect(await check("erin", await freshRun())).not.toBeNull();
  });

  it("the switch works before any offer, and is audited only when it changes", async () => {
    const before = (await auditRows("agent.suggestion.answered")).length;
    expect((await as.dana.put(`${URL}/settings`, { enabled: false })).json).toEqual({
      enabled: false,
    });
    expect((await as.dana.put(`${URL}/settings`, { enabled: false })).status).toBe(200);
    expect((await auditRows("agent.suggestion.answered")).length).toBe(before + 1);
    await repeatedSetup("dana");
    expect(await check("dana", await freshRun("dana"))).toBeNull();
    expect((await as.dana.put(`${URL}/settings`, { enabled: true })).status).toBe(200);
    expect(await check("dana", await freshRun("dana"))).not.toBeNull();
  });

  it("Build it hands back only the member's own offered notes", async () => {
    const items = await repeatedSetup();
    const theirs = await memory("dana", "dana's secret jira rule", await thread("dana"));
    const offer = await check("erin", await freshRun());
    const res = await as.erin.post(`${URL}/answer`, {
      answer: "build",
      itemIds: [...(offer?.itemIds ?? []), theirs],
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect([...(res.json as { notes: string[] }).notes].sort()).toEqual([...STATEMENTS].sort());
    expect(items).toHaveLength(3);
    const answered = (await auditRows("agent.suggestion.answered")).at(-1)?.target;
    expect(answered).toEqual({ answer: "build", via: "offer" });
  });

  it("refuses an answer without an offer and a malformed body", async () => {
    expect((await as.erin.post(`${URL}/answer`, { answer: "not_now" })).status).toBe(409);
    expect((await as.erin.post(`${URL}/answer`, { answer: "maybe" })).status).toBe(400);
    expect((await as.erin.post(`${URL}/check`, { runId: "nope" })).status).toBe(400);
  });
});

describe("who may call", () => {
  it("refuses a Kaiju MCP (agent) caller", async () => {
    const threadId = await thread("erin");
    const runId = await run(threadId, { status: "running" });
    const res = await app.request(
      `${PUBLIC_URL}${URL}/settings`,
      {
        method: "PUT",
        body: JSON.stringify({ enabled: false }),
        headers: { "content-type": "application/json" },
      },
      delegationEnv({ userId: ids.erin, teamId: ops, runId, threadId, toolCallId: "call-1" }),
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("member_session_required");
  });

  it("refuses without a session", async () => {
    const anon = new TestBrowser(app, PUBLIC_URL);
    expect((await anon.get(`${URL}/settings`)).status).toBe(401);
  });
});

describe("agent_suggestion_state (a user table, KOBE-1097)", () => {
  it("shows the app role no member's row outside withUser, in a Workspace or another's scope", async () => {
    await repeatedSetup();
    expect(await check("erin", await freshRun())).not.toBeNull();
    expect((await as.dana.put(`${URL}/settings`, { enabled: false })).status).toBe(200);
    const stored = await admin.query(`SELECT count(*)::int AS n FROM agent_suggestion_state`);
    expect(stored.rows[0]).toEqual({ n: 2 });
    const bare = await deps.database.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM agent_suggestion_state`,
    );
    expect(bare.rows[0]).toEqual({ n: 0 });
    const inTeam = await withTeam(deps.database.db, ops, (tx) =>
      tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM agent_suggestion_state`),
    );
    expect(inTeam.rows[0]).toEqual({ n: 0 });
    const asDana = await withUser(deps.database.db, ids.dana, async (tx) => {
      const seen = await tx.execute<{ user_id: string }>(
        sql`SELECT user_id FROM agent_suggestion_state`,
      );
      const changed = await tx.execute(
        sql`UPDATE agent_suggestion_state SET opted_out_at = now() WHERE user_id = ${ids.erin}`,
      );
      const deleted = await tx.execute(
        sql`DELETE FROM agent_suggestion_state WHERE user_id = ${ids.erin}`,
      );
      return {
        seen: seen.rows.map((r) => r.user_id),
        changed: changed.rowCount,
        deleted: deleted.rowCount,
      };
    });
    expect(asDana).toEqual({ seen: [ids.dana], changed: 0, deleted: 0 });
    // Erin's state is untouched: still offered recently, still opted in.
    expect((await as.erin.get(`${URL}/settings`)).json).toEqual({ enabled: true });
    expect(await check("erin", await freshRun())).toBeNull();
  });

  it("refuses a row for another member, even from inside their own scope", async () => {
    const code = await withUser(deps.database.db, ids.dana, (tx) =>
      tx.execute(sql`INSERT INTO agent_suggestion_state (user_id) VALUES (${ids.erin})`),
    ).then(
      () => null,
      (err: unknown) => (err as { cause?: { code?: string } }).cause?.code,
    );
    expect(code).toBe("42501");
  });

  it("holds no text columns", async () => {
    const cols = await admin.query<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type FROM information_schema.columns
        WHERE table_name = 'agent_suggestion_state' ORDER BY ordinal_position`,
    );
    expect(cols.rows).toEqual([
      { column_name: "user_id", data_type: "uuid" },
      { column_name: "last_offered_at", data_type: "timestamp with time zone" },
      { column_name: "opted_out_at", data_type: "timestamp with time zone" },
      { column_name: "updated_at", data_type: "timestamp with time zone" },
    ]);
  });
});
