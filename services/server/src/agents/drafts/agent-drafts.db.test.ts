import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { createApp } from "../../app.js";
import { createServerDeps, type ServerDeps } from "../../deps.js";
import { delegationEnv } from "../../kaiju-mcp/delegation.js";
import { waitForAppSessionsToClose } from "../../testing/app-sessions.js";
import { TestBrowser } from "../../testing/browser.js";
import { MemoryMailer } from "../../testing/mailer.js";
import { fakeIsolation } from "../../testing/isolation.js";
import { findAgent, type AgentLocation } from "../store.js";
import { readAgentDraftChange } from "./change-stream.js";
import { releaseAgentDraftsOfRun } from "./turn-end.js";
import { applyAgentDraftEdit, type AgentEdit } from "./widening.js";

/**
 * Agent builder AGB-1 (KOBE-1030) over HTTP and the service: revisions with author and summary,
 * rev-checked writes from two sessions (stale refused with the current draft), Undo and restore,
 * member edits held during an agent turn and applied after it as one member revision, widenings
 * held for a member's Confirm (never from an agent caller; an admin for a Dangerous agent), and
 * Make team-owned (one transaction, refused after a publish). Own throwaway database.
 */
const PUBLIC_URL = "http://kaiju.test";
const PASSWORD = "a long enough password";

type Person = "owner" | "alice" | "bob" | "carol";
// Finance: alice team_admin, bob contributor, carol member.
const PEOPLE: readonly Person[] = ["owner", "alice", "bob", "carol"];
const ids = {} as Record<Person, string>;
const as = {} as Record<Person, TestBrowser>;
const finance = randomUUID();

let database: TestDatabase;
let deps: ServerDeps;
let app: ReturnType<typeof createApp>;
let admin: pg.Client;

const definition = (name: string, prompt = `You are ${name}.`, extra = {}) => ({
  frontmatter: { name, starters: ["Hello"], ...extra },
  prompt,
});

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  deps = createServerDeps({
    isolation: fakeIsolation().probe,
    databaseUrl: database.appUrl,
    publicUrl: PUBLIC_URL,
    authSecret: "t".repeat(48),
    setupToken: "setup-token-for-agent-draft-tests",
    trustedProxies: ["127.0.0.1/32"],
    mailer: new MemoryMailer(),
  });
  app = createApp(deps);
  for (const who of PEOPLE) {
    const user = await deps.createUserWithPassword(
      { email: `${who}@drafts.test`, name: who, password: PASSWORD },
      who === "owner" ? { siteRole: "owner" } : {},
    );
    ids[who] = user.id;
  }
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'finance', 'Finance')`, [
    finance,
  ]);
  for (const [who, role] of [
    ["alice", "team_admin"],
    ["bob", "contributor"],
    ["carol", "member"],
  ] as const) {
    await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      finance,
      ids[who],
      role,
    ]);
  }
  for (const who of PEOPLE) {
    const b = new TestBrowser(app, PUBLIC_URL);
    const res = await b.post("/api/auth/sign-in/email", {
      email: `${who}@drafts.test`,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    as[who] = b;
    if (who === "owner") continue;
    const active = await b.put("/v1/me/teams/active", { teamId: finance });
    expect(active.status).toBe(200);
    b.team = finance;
  }
});

afterAll(async () => {
  await admin?.end();
  await deps?.close();
  if (database) {
    await waitForAppSessionsToClose(database.appRole);
    await database.drop();
  }
});

const TEAM: AgentLocation = { scope: "team", teamId: finance };

async function createAgent(who: Person, scope: "team" | "personal", name: string, extra = {}) {
  const res = await as[who].post("/v1/agents", { scope, ...definition(name, undefined, extra) });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.agent as { id: string; revision: number };
}

const tag = (rev: number) => ({ "if-match": `"${rev}"` });

/** An active run of `who` in Finance (the agent turn holding a draft). */
async function activeRun(who: Person): Promise<string> {
  return (await activeRunIn(who)).run;
}

async function activeRunIn(who: Person): Promise<{ run: string; thread: string }> {
  const thread = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 'Build') RETURNING id`,
    [finance, ids[who]],
  );
  const run = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
     VALUES ($1, $2, 'user', 'running', now(), 'build it') RETURNING id`,
    [finance, thread.rows[0]?.id],
  );
  return { run: run.rows[0]?.id ?? "", thread: thread.rows[0]?.id ?? "" };
}

async function endRun(runId: string) {
  await admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
    runId,
  ]);
}

const UNIVERSE = {
  connectorTools: ["mcp__jira__search"],
  defaultApprovalMode: "ask-on-write" as const,
};

function agentEdit(
  who: Person,
  runId: string,
  expectedRevision: number,
  changes: Record<string, unknown>,
): AgentEdit {
  return {
    userId: ids[who],
    runId,
    runTeamId: finance,
    expectedRevision,
    changes: new Map(Object.entries(changes)) as AgentEdit["changes"],
    summary: "Kaiju changed the draft",
    universe: UNIVERSE,
    actor: { kind: "user", id: ids[who] },
  };
}

const actions = async (agentId: string) =>
  (
    await admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE target->>'agentId' = $1 ORDER BY id`,
      [agentId],
    )
  ).rows.map((r) => r.action);

describe("revisions, rev checks and Undo (5.2, AB-15)", () => {
  it("records each member save as a revision and coalesces quick saves", async () => {
    const agent = await createAgent("bob", "team", "Writer");
    const first = await as.bob.put(`/v1/agents/${agent.id}`, definition("Writer", "One."), tag(1));
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const second = await as.bob.put(
      `/v1/agents/${agent.id}`,
      { ...definition("Writer", "Two."), memory: "notes_only" },
      tag(2),
    );
    expect(second.json.agent).toMatchObject({ revision: 3, draftMemory: "notes_only" });
    const list = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(list.status).toBe(200);
    // The baseline (rev 1) and one coalesced member revision for both saves.
    expect(list.json.revisions).toMatchObject([
      {
        rev: 3,
        author: { kind: "member", userId: ids.bob, name: "bob" },
        fields: ["prompt", "memory"],
        summary: "Changed Instructions, Memory",
      },
      { rev: 1, summary: "Created", fields: [] },
    ]);
    const old = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions/1`);
    expect(old.json).toMatchObject({ rev: 1, prompt: "You are Writer.", memory: null });
    expect(await actions(agent.id)).toContain("agent.draft.revised");
  });

  it("refuses a stale save from a second session with the current draft (409)", async () => {
    const agent = await createAgent("bob", "team", "Shared Draft");
    const byAdmin = await as.alice.put(
      `/v1/agents/${agent.id}`,
      definition("Shared Draft", "Admin."),
      tag(1),
    );
    expect(byAdmin.status).toBe(200);
    const stale = await as.bob.put(
      `/v1/agents/${agent.id}`,
      definition("Shared Draft", "Mine."),
      tag(1),
    );
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({
      code: "stale_revision",
      agent: { id: agent.id, revision: 2, prompt: "Admin." },
    });
    expect(stale.headers.get("etag")).toBe('"2"');
  });

  it("undoes one step at a time and restores a kept revision", async () => {
    const agent = await createAgent("bob", "team", "Undo Me");
    await as.bob.put(`/v1/agents/${agent.id}`, definition("Undo Me", "Edited."), tag(1));
    const undo = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(2));
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    expect(undo.json).toMatchObject({
      restoredFrom: 1,
      agent: { prompt: "You are Undo Me.", revision: 3 },
    });
    const stale = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(2));
    expect(stale).toMatchObject({ status: 409, json: { code: "stale_revision" } });
    const again = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(3));
    expect(again).toMatchObject({ status: 409, json: { code: "nothing_to_undo" } });
    const restore = await as.bob.request(
      "POST",
      `/v1/agents/${agent.id}/draft/revisions/2/restore`,
      {},
      tag(3),
    );
    expect(restore.json).toMatchObject({ restoredFrom: 2, agent: { prompt: "Edited." } });
    expect(await actions(agent.id)).toContain("agent.draft.restored");
    // Someone who can't edit the agent sees nothing of it.
    expect((await as.carol.get(`/v1/agents/${agent.id}/draft/revisions`)).status).toBe(404);
  });
});

describe("held member edits during an agent turn (5.2)", () => {
  it("holds a member's edit while the turn lasts and applies it after as one member revision", async () => {
    const agent = await createAgent("bob", "team", "Turn Taker");
    const run = await activeRun("bob");
    const edit = await applyAgentDraftEdit(
      deps.database.db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 1, { prompt: "Agent wrote this.", description: "From the chat" }),
    );
    expect(edit).toMatchObject({ ok: true, applied: ["description", "prompt"], pending: [] });
    // A second edit in the same turn is the same revision.
    const more = await applyAgentDraftEdit(
      deps.database.db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 2, { role: "Helper" }),
    );
    expect(more.ok).toBe(true);

    const held = await as.bob.put(
      `/v1/agents/${agent.id}`,
      definition("Turn Taker", "You are Turn Taker.", { starters: ["Go"] }),
      tag(1),
    );
    expect(held.status, JSON.stringify(held.json)).toBe(202);
    expect(held.json).toMatchObject({ held: ["starters"], agent: { revision: 3 } });
    const during = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(during.json.agentTurn).toBe(true);
    expect(during.json.held).toMatchObject([
      { field: "starters", kind: "queued", value: ["Go"], author: { userId: ids.bob } },
    ]);
    expect(during.json.revisions[0]).toMatchObject({
      rev: 3,
      author: { kind: "agent" },
      runId: run,
      fields: ["description", "prompt", "role"],
    });

    await endRun(run);
    expect(await releaseAgentDraftsOfRun(deps.database.db, finance, run)).toBe(1);
    const after = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(after.json.agentTurn).toBe(false);
    expect(after.json.held).toEqual([]);
    expect(after.json.agent).toMatchObject({
      revision: 4,
      prompt: "Agent wrote this.",
      starters: ["Go"],
    });
    expect(after.json.revisions[0]).toMatchObject({
      rev: 4,
      author: { kind: "member", userId: ids.bob },
      fields: ["starters"],
      summary: "Applied 1 edit made during the agent's turn",
    });
  });

  it("refuses Undo while the turn holds the draft", async () => {
    const agent = await createAgent("bob", "team", "Busy");
    const run = await activeRun("bob");
    await applyAgentDraftEdit(
      deps.database.db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 1, { role: "R" }),
    );
    const undo = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(2));
    expect(undo).toMatchObject({ status: 409, json: { code: "agent_turn" } });
    await endRun(run);
  });
});

describe("widenings held for the member's Confirm (5.5, AB-3)", () => {
  it("applies narrowing at once, holds widening, refuses Dangerous from the chat", async () => {
    const agent = await createAgent("bob", "team", "Careful", { connectors: ["jira", "github"] });
    const run = await activeRun("bob");
    const db = deps.database.db;
    const narrowed = await applyAgentDraftEdit(
      db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 1, { connectors: ["jira"], memory: "off" }),
    );
    expect(narrowed).toMatchObject({ ok: true, applied: ["connectors", "memory"], pending: [] });
    const widened = await applyAgentDraftEdit(
      db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 2, { connectors: ["jira", "slack"], approval_mode: "auto" }),
    );
    expect(widened).toMatchObject({
      ok: true,
      applied: [],
      pending: ["connectors", "approval_mode"],
    });
    const dangerous = await applyAgentDraftEdit(
      db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 2, { approval_mode: "dangerous" }),
    );
    expect(dangerous).toMatchObject({ ok: false, error: "dangerous_from_chat" });
    await endRun(run);

    const list = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(list.json.held).toMatchObject([
      {
        field: "connectors",
        kind: "widening",
        value: ["jira", "slack"],
        runId: run,
        classification: { direction: "widened", added: ["slack"] },
      },
      { field: "approval_mode", kind: "widening", value: "auto" },
    ]);
    expect(list.json.agent.frontmatter.connectors).toEqual(["jira"]);
    expect(await actions(agent.id)).toContain("agent.draft.widening_proposed");

    // An agent (Kaiju MCP) caller can't decide: only the member, in a session.
    const live = await activeRunIn("bob");
    const viaAgent = await app.request(
      `${PUBLIC_URL}/v1/agents/${agent.id}/draft/held/connectors/confirm`,
      { method: "POST" },
      delegationEnv({
        userId: ids.bob,
        teamId: finance,
        runId: live.run,
        threadId: live.thread,
        toolCallId: "call-1",
      }),
    );
    expect(viaAgent.status).toBe(403);
    expect(((await viaAgent.json()) as { code: string }).code).toBe("member_session_required");
    await endRun(live.run);

    const confirm = await as.bob.post(`/v1/agents/${agent.id}/draft/held/connectors/confirm`);
    expect(confirm.status, JSON.stringify(confirm.json)).toBe(200);
    expect(confirm.json.agent.frontmatter.connectors).toEqual(["jira", "slack"]);
    const dismiss = await as.bob.post(`/v1/agents/${agent.id}/draft/held/approval_mode/dismiss`);
    expect(dismiss.status).toBe(200);
    expect(dismiss.json.agent.frontmatter).not.toHaveProperty("approval_mode");
    const gone = await as.bob.post(`/v1/agents/${agent.id}/draft/held/approval_mode/confirm`);
    expect(gone).toMatchObject({ status: 404, json: { code: "no_such_change" } });
    const audited = await actions(agent.id);
    expect(audited).toContain("agent.draft.widening_confirmed");
    expect(audited).toContain("agent.draft.widening_dismissed");
  });

  it("needs a team or site admin to confirm a widening on a Dangerous agent", async () => {
    const agent = await createAgent("bob", "team", "Risky");
    const made = await as.alice.put(
      `/v1/agents/${agent.id}`,
      definition("Risky", "Careful.", { approval_mode: "dangerous", tools: { allow: ["read"] } }),
      tag(1),
    );
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const run = await activeRun("bob");
    const edit = await applyAgentDraftEdit(
      deps.database.db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 2, { connectors: ["jira"] }),
    );
    expect(edit).toMatchObject({ ok: true, pending: ["connectors"] });
    await endRun(run);
    const byBuilder = await as.bob.post(`/v1/agents/${agent.id}/draft/held/connectors/confirm`);
    expect(byBuilder).toMatchObject({ status: 403, json: { code: "admin_required" } });
    const byAdmin = await as.alice.post(`/v1/agents/${agent.id}/draft/held/connectors/confirm`);
    expect(byAdmin.status, JSON.stringify(byAdmin.json)).toBe(200);
  });
});

describe("Make team-owned (5.12, AB-10)", () => {
  it("moves a personal draft and all its state into the team, keeping its id", async () => {
    const agent = await createAgent("bob", "personal", "Mine First");
    await as.bob.put(`/v1/agents/${agent.id}`, definition("Mine First", "Edited."), tag(1));
    const run = await activeRun("bob");
    await applyAgentDraftEdit(
      deps.database.db,
      { scope: "personal", ownerUserId: ids.bob },
      agent.id,
      agentEdit("bob", run, 2, { connectors: ["jira"] }),
    );
    await endRun(run);
    expect((await as.carol.post(`/v1/agents/${agent.id}/make-team-owned`)).status).toBe(404);

    const moved = await as.bob.post(`/v1/agents/${agent.id}/make-team-owned`);
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect(moved.json.agent).toMatchObject({ id: agent.id, scope: "team", ownerUserId: ids.bob });
    const list = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(list.json.revisions.map((r: { rev: number }) => r.rev)).toEqual([2, 1]);
    expect(list.json.held).toMatchObject([{ field: "connectors", kind: "widening" }]);
    const site = await admin.query(
      `SELECT (SELECT count(*) FROM site_agents WHERE id = $1)
            + (SELECT count(*) FROM site_agent_draft_revisions WHERE agent_id = $1)
            + (SELECT count(*) FROM site_agent_draft_held_changes WHERE agent_id = $1) AS n`,
      [agent.id],
    );
    expect(Number(site.rows[0].n)).toBe(0);
    expect(await actions(agent.id)).toContain("agent.draft.owner_switched");
    // One way: it is no longer a personal draft.
    expect((await as.bob.post(`/v1/agents/${agent.id}/make-team-owned`)).status).toBe(404);
  });

  it("is refused after the first publish and for a member who can't build team agents", async () => {
    const agent = await createAgent("bob", "personal", "Already Out");
    const published = await as.bob.request("POST", `/v1/agents/${agent.id}/publish`, {}, tag(1));
    expect(published.status, JSON.stringify(published.json)).toBe(201);
    const refused = await as.bob.post(`/v1/agents/${agent.id}/make-team-owned`);
    expect(refused).toMatchObject({ status: 409, json: { code: "published" } });
    const carols = await createAgent("carol", "personal", "Carol Draft");
    const byMember = await as.carol.post(`/v1/agents/${carols.id}/make-team-owned`);
    expect(byMember.status).toBe(403);
  });
});

describe("scenarios in the draft history (KOBE-1032, spec 11 choice 2)", () => {
  const addScenario = async (who: Person, agentId: string, title: string) => {
    const res = await as[who].post(`/v1/agents/${agentId}/scenarios`, {
      title,
      prompt: `${title}?`,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json as { scenario: { id: string }; revision: number };
  };
  const scenarioIds = async (who: Person, agentId: string) =>
    (await as[who].get(`/v1/agents/${agentId}/scenarios`)).json.scenarios.map(
      (s: { id: string }) => s.id,
    );

  it("makes each scenario change a revision that Undo and restore put back", async () => {
    const agent = await createAgent("bob", "team", "Scenario History");
    const added = await addScenario("bob", agent.id, "Greets");
    expect(added.revision).toBe(2);
    const list = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(list.json.revisions).toMatchObject([
      { rev: 2, author: { kind: "member", userId: ids.bob }, summary: "Added scenario “Greets”" },
      { rev: 1, summary: "Created" },
    ]);
    // The scenario change moved the draft on: a save of the old revision is stale.
    const stale = await as.alice.put(`/v1/agents/${agent.id}`, definition("X", "Old."), tag(1));
    expect(stale.status).toBe(409);
    // Open editors hear of it like any other revision.
    const resolve = async () => {
      const found = await findAgent(deps.database.db, TEAM, agent.id);
      return found ? { agent: found, location: TEAM } : null;
    };
    expect(await readAgentDraftChange(deps.database.db, agent.id, resolve)).toMatchObject({
      rev: 2,
    });
    const undo = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(2));
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    expect(await scenarioIds("bob", agent.id)).toEqual([]);
    const restore = await as.bob.request(
      "POST",
      `/v1/agents/${agent.id}/draft/revisions/2/restore`,
      {},
      tag(3),
    );
    expect(restore.status, JSON.stringify(restore.json)).toBe(200);
    // The same scenario, under its own id.
    expect(await scenarioIds("bob", agent.id)).toEqual([added.scenario.id]);
    const removed = await as.bob.delete(`/v1/agents/${agent.id}/scenarios/${added.scenario.id}`);
    expect(removed.status).toBe(204);
    const after = await as.bob.get(`/v1/agents/${agent.id}/draft/revisions`);
    expect(after.json.revisions[0]).toMatchObject({ rev: 5, summary: "Removed scenario “Greets”" });
    expect(await actions(agent.id)).toEqual(
      expect.arrayContaining(["agent.scenarios.changed", "agent.draft.revised"]),
    );
  });

  it("refuses a scenario change while an agent turn holds the draft", async () => {
    const agent = await createAgent("bob", "team", "Scenario Turn");
    const run = await activeRun("bob");
    await applyAgentDraftEdit(
      deps.database.db,
      TEAM,
      agent.id,
      agentEdit("bob", run, 1, { role: "Helper" }),
    );
    const refused = await as.bob.post(`/v1/agents/${agent.id}/scenarios`, {
      title: "T",
      prompt: "P",
    });
    expect(refused).toMatchObject({ status: 409, json: { code: "agent_turn" } });
    await endRun(run);
  });

  it("Make team-owned moves the agent's scenarios with their ids, never drops them", async () => {
    const agent = await createAgent("bob", "personal", "Scenarios Move");
    const a = await addScenario("bob", agent.id, "First");
    const b = await addScenario("bob", agent.id, "Second");
    const moved = await as.bob.post(`/v1/agents/${agent.id}/make-team-owned`);
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect(await scenarioIds("bob", agent.id)).toEqual([a.scenario.id, b.scenario.id]);
    const rows = await admin.query<{ site: string; team: string }>(
      `SELECT (SELECT count(*) FROM site_agent_scenarios WHERE agent_id = $1) AS site,
              (SELECT count(*) FROM team_agent_scenarios WHERE agent_id = $1 AND team_id = $2) AS team`,
      [agent.id, finance],
    );
    expect(rows.rows[0]).toMatchObject({ site: "0", team: "2" });
    // The history came along: Undo in the team still puts the scenario set back.
    const head = (await as.bob.get(`/v1/agents/${agent.id}`)).json.agent.revision as number;
    const undo = await as.bob.request("POST", `/v1/agents/${agent.id}/draft/undo`, {}, tag(head));
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    expect(await scenarioIds("bob", agent.id)).toEqual([]);
  });
});

describe("the live change stream (5.2)", () => {
  it("reads the newest revision, the turn and the held counts; gone when no longer editable", async () => {
    const agent = await createAgent("bob", "team", "Live");
    await as.bob.put(`/v1/agents/${agent.id}`, definition("Live", "Now."), tag(1));
    const db = deps.database.db;
    const resolve = async () => {
      const found = await findAgent(db, TEAM, agent.id);
      return found ? { agent: found, location: TEAM } : null;
    };
    const change = await readAgentDraftChange(db, agent.id, resolve);
    expect(change).toMatchObject({
      agent_id: agent.id,
      rev: 2,
      revision: { rev: 2, author: { kind: "member", name: "bob" }, fields: ["prompt"] },
      agent_turn: false,
      held_changes: 0,
      pending_widenings: 0,
      gone: false,
    });
    expect(await readAgentDraftChange(db, agent.id, async () => null)).toMatchObject({
      gone: true,
    });
  });
});

describe("kept revisions (5.2, SB-D4)", () => {
  it("keeps the last 100 and squashes older ones into the oldest kept", async () => {
    const agent = await createAgent("bob", "team", "Many Turns");
    const db = deps.database.db;
    for (let i = 0; i < 102; i += 1) {
      // A new (ended) run each time: one revision per turn.
      const result = await applyAgentDraftEdit(
        db,
        TEAM,
        agent.id,
        agentEdit("bob", randomUUID(), i + 1, { role: `Role ${i}` }),
      );
      expect(result.ok, JSON.stringify(result)).toBe(true);
    }
    const kept = await admin.query<{ rev: number; squashed: number }>(
      `SELECT rev, squashed FROM team_agent_draft_revisions WHERE agent_id = $1 ORDER BY rev`,
      [agent.id],
    );
    expect(kept.rows).toHaveLength(100);
    // 103 revisions in all (the baseline and 102 turns): the oldest kept stands for 4.
    expect(kept.rows[0]).toEqual({ rev: 4, squashed: 3 });
    expect(kept.rows.at(-1)?.rev).toBe(103);
  });
});
