import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { createApp } from "../../app.js";
import { createServerDeps, type ServerDeps } from "../../deps.js";
import { createDbMcpCatalog } from "../../mcp/catalog.js";
import { createPolicyEngine } from "../../policy/engine.js";
import { createToolRegistry } from "../../policy/registry.js";
import { createDbRuleSource, createDbSettingsSource } from "../../policy/rule-store.js";
import { waitForAppSessionsToClose } from "../../testing/app-sessions.js";
import { TestBrowser } from "../../testing/browser.js";
import { fakeIsolation } from "../../testing/isolation.js";
import { MemoryMailer } from "../../testing/mailer.js";
import {
  createAgentDraftAgentTools,
  type AgentDraftAgentTools,
} from "../drafts/agent-tools/index.js";
import { createScenarioAgentTools } from "./agent-tools.js";

/**
 * `edit_agent_scenarios` (KOBE-1040, spec agent-builder 5.2, 5.6, 5.7, AB-13, AB-21): the chat
 * agent creates, replaces and deletes an agent's scenarios at the revision it read, all or nothing,
 * as part of its turn's one revision (diff and Undo), the draft held by the turn meanwhile; stale
 * revisions, unknown scenarios, the 25 cap and agents the member cannot edit change nothing.
 * Own throwaway database.
 */
const PUBLIC_URL = "http://kaiju.test";
const PASSWORD = "a long enough password";

type Person = "owner" | "dana" | "erin";
const PEOPLE: readonly Person[] = ["owner", "dana", "erin"];
const ids = {} as Record<Person, string>;
const as = {} as Record<"dana" | "erin", TestBrowser>;
const ops = randomUUID();

let database: TestDatabase;
let deps: ServerDeps;
let admin: pg.Client;
let tools: AgentDraftAgentTools;

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  deps = createServerDeps({
    isolation: fakeIsolation().probe,
    databaseUrl: database.appUrl,
    publicUrl: PUBLIC_URL,
    authSecret: "t".repeat(48),
    setupToken: "setup-token-for-scenario-agent-tool-tests",
    trustedProxies: ["127.0.0.1/32"],
    mailer: new MemoryMailer(),
  });
  const app = createApp(deps);
  for (const who of PEOPLE) {
    const user = await deps.createUserWithPassword(
      { email: `${who}@scenario-tools.test`, name: who, password: PASSWORD },
      who === "owner" ? { siteRole: "owner" } : {},
    );
    ids[who] = user.id;
  }
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'ops', 'Ops')`, [ops]);
  for (const [who, role] of [
    ["dana", "contributor"],
    ["erin", "contributor"],
  ] as const)
    await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      ops,
      ids[who],
      role,
    ]);
  for (const who of ["dana", "erin"] as const) {
    const b = new TestBrowser(app, PUBLIC_URL);
    const res = await b.post("/api/auth/sign-in/email", {
      email: `${who}@scenario-tools.test`,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect((await b.put("/v1/me/teams/active", { teamId: ops })).status).toBe(200);
    b.team = ops;
    as[who] = b;
  }
  const catalog = createDbMcpCatalog(deps.database.db);
  const registry = createToolRegistry(catalog);
  tools = createAgentDraftAgentTools(deps.database.db, {
    engine: createPolicyEngine({
      rules: createDbRuleSource(deps.database.db),
      settings: createDbSettingsSource(deps.database.db),
      registry,
      connectors: catalog,
    }),
    registry,
  });
});

afterAll(async () => {
  await admin?.end();
  await deps?.close();
  if (database) {
    await waitForAppSessionsToClose(database.appRole);
    await database.drop();
  }
});

interface Run {
  readonly run: string;
  readonly thread: string;
}

async function runOf(who: Person): Promise<Run> {
  const thread = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 'Build') RETURNING id`,
    [ops, ids[who]],
  );
  const run = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
     VALUES ($1, $2, 'user', 'running', now(), 'build it') RETURNING id`,
    [ops, thread.rows[0]?.id],
  );
  return { run: run.rows[0]?.id ?? "", thread: thread.rows[0]?.id ?? "" };
}

const endRun = (r: Run) =>
  admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [r.run]);

let n = 0;
type Out = Awaited<ReturnType<AgentDraftAgentTools["handle"]>>;
type Ok = Extract<Out, { ok: true }>["result"] & Record<string, any>;

function call(who: Person, r: Run, tool: string, input: Record<string, unknown>): Promise<Out> {
  return tools.handle({ teamId: ops, userId: ids[who] }, {
    v: 1,
    type: "agent.draft_tool",
    request_id: `r${n}`,
    run_id: r.run,
    thread_id: r.thread,
    tool_call_id: `tc${n++}`,
    tool,
    input,
  } as AgentDraftToolFrame);
}

async function ok(p: Promise<Out>): Promise<Ok> {
  const out = await p;
  expect(out.ok, JSON.stringify(out)).toBe(true);
  return (out as Extract<Out, { ok: true }>).result as Ok;
}

async function code(p: Promise<Out>): Promise<string> {
  const out = await p;
  expect(out.ok, JSON.stringify(out)).toBe(false);
  return (out as Extract<Out, { ok: false }>).code;
}

async function newDraft(r: Run, name: string): Promise<{ id: string; rev: number }> {
  const made = await ok(
    call("dana", r, "edit_agent_draft", {
      source: "interview",
      changes: { name, prompt: { replace: `You are ${name}.` } },
    }),
  );
  return { id: made.agent_id as string, rev: made.rev as number };
}

const scenarioRows = async (agentId: string) =>
  (
    await admin.query<{ id: string; title: string; prompt: string; expected: string | null }>(
      `SELECT id, title, prompt, expected FROM site_agent_scenarios WHERE agent_id = $1
        ORDER BY position, created_at, id`,
      [agentId],
    )
  ).rows;

const agentRevisions = async (agentId: string) =>
  (
    await admin.query<{ rev: number; run_id: string | null; summary: string; scenarios: object }>(
      `SELECT rev, run_id, summary, scenarios FROM site_agent_draft_revisions
        WHERE agent_id = $1 AND author_kind = 'agent' ORDER BY rev`,
      [agentId],
    )
  ).rows;

describe("edit_agent_scenarios (KOBE-1040)", () => {
  it("answers unavailable until scenarios are wired", async () => {
    const r = await runOf("dana");
    const draft = await newDraft(r, "Unwired");
    expect(
      await code(
        call("dana", r, "edit_agent_scenarios", {
          agent_id: draft.id,
          rev: draft.rev,
          changes: [{ op: "create", title: "Hi", prompt: "Say hi" }],
        }),
      ),
    ).toBe("unavailable");
    await endRun(r);
    tools.use({ scenarios: createScenarioAgentTools(deps.database.db) });
  });

  it("adds scenarios in the turn's one revision; the member waits for the turn, then Undo puts them back", async () => {
    const r = await runOf("dana");
    const draft = await newDraft(r, "Reporter");
    const added = await ok(
      call("dana", r, "edit_agent_scenarios", {
        agent_id: draft.id,
        rev: draft.rev,
        changes: [
          { op: "create", title: "Weekly", prompt: "Write this week's report", expected: "Short" },
          { op: "create", title: "Empty week", prompt: "Nothing happened this week" },
        ],
      }),
    );
    expect(added).toMatchObject({ applied: true, agent_id: draft.id, rev: draft.rev + 1 });
    expect(added.changed.created).toHaveLength(2);
    expect(added.scenarios).toEqual([
      expect.objectContaining({ title: "Weekly", expected: "Short" }),
      expect.objectContaining({ title: "Empty week", expected: null }),
    ]);
    expect(await scenarioRows(draft.id)).toHaveLength(2);

    // One agent revision for the whole turn, snapshotting the scenario set.
    const revs = await agentRevisions(draft.id);
    expect(revs).toHaveLength(1);
    expect(revs[0]).toMatchObject({ run_id: r.run, rev: draft.rev + 1 });
    expect(revs[0]?.summary).toMatch(/Scenarios: added 2/);
    expect(Object.keys(revs[0]?.scenarios ?? {})).toHaveLength(2);
    const audit = await admin.query<{ target: Record<string, unknown>; actor_id: string }>(
      `SELECT target, actor_id FROM audit_log WHERE action = 'agent.scenarios.changed'
          AND target ->> 'agentId' = $1`,
      [draft.id],
    );
    expect(audit.rows).toEqual([
      {
        actor_id: ids.dana,
        target: expect.objectContaining({ change: "created", runId: r.run }),
      },
    ]);

    // The turn holds the draft: the member's own scenario edit waits for its end.
    const held = await as.dana.post(`/v1/agents/${draft.id}/scenarios`, {
      title: "Mine",
      prompt: "My own request",
    });
    expect(held).toMatchObject({ status: 409, json: { code: "agent_turn" } });

    // The read the builder's Test section and the agent both see.
    const read = await ok(
      call("dana", r, "read_agent_draft", { agent_id: draft.id, include: ["scenarios"] }),
    );
    expect(read.scenarios.map((s: { title: string }) => s.title)).toEqual(["Weekly", "Empty week"]);
    await endRun(r);

    // Undo (History) restores the revision before the turn: no scenarios.
    const undo = await as.dana.request(
      "POST",
      `/v1/agents/${draft.id}/draft/undo`,
      {},
      { "if-match": `"${added.rev as number}"` },
    );
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    expect(await scenarioRows(draft.id)).toEqual([]);
  });

  it("replaces and deletes all or nothing; refuses stale revisions, unknown scenarios and the 26th", async () => {
    const r = await runOf("dana");
    const draft = await newDraft(r, "Editor");
    const first = await ok(
      call("dana", r, "edit_agent_scenarios", {
        agent_id: draft.id,
        rev: draft.rev,
        changes: [
          { op: "create", title: "A", prompt: "a", expected: "ok" },
          { op: "create", title: "B", prompt: "b" },
        ],
      }),
    );
    const [a, b] = first.scenarios as { scenario_id: string }[];

    // An unknown scenario refuses the whole batch: the replace before it is rolled back.
    expect(
      await code(
        call("dana", r, "edit_agent_scenarios", {
          agent_id: draft.id,
          rev: first.rev,
          changes: [
            { op: "replace", scenario_id: a?.scenario_id, title: "A2" },
            { op: "delete", scenario_id: randomUUID() },
          ],
        }),
      ),
    ).toBe("scenario_not_found");
    expect((await scenarioRows(draft.id)).map((s) => s.title)).toEqual(["A", "B"]);

    // A replace needs something to change.
    expect(
      await code(
        call("dana", r, "edit_agent_scenarios", {
          agent_id: draft.id,
          rev: first.rev,
          changes: [{ op: "replace", scenario_id: a?.scenario_id }],
        }),
      ),
    ).toBe("invalid_input");

    const second = await ok(
      call("dana", r, "edit_agent_scenarios", {
        agent_id: draft.id,
        rev: first.rev,
        summary: "Sharpened the scenarios",
        changes: [
          { op: "replace", scenario_id: a?.scenario_id, title: "A2", expected: "" },
          { op: "delete", scenario_id: b?.scenario_id },
        ],
      }),
    );
    expect(second.changed).toEqual({
      created: [],
      replaced: [a?.scenario_id],
      deleted: [b?.scenario_id],
    });
    expect(await scenarioRows(draft.id)).toEqual([
      { id: a?.scenario_id, title: "A2", prompt: "a", expected: null },
    ]);
    const revs = await agentRevisions(draft.id);
    expect(revs).toHaveLength(1);
    expect(revs[0]?.summary).toMatch(/Sharpened the scenarios/);

    // A stale rev changes nothing and answers the current draft.
    const stale = await ok(
      call("dana", r, "edit_agent_scenarios", {
        agent_id: draft.id,
        rev: first.rev,
        changes: [{ op: "create", title: "C", prompt: "c" }],
      }),
    );
    expect(stale).toMatchObject({ applied: false, status: "stale_revision" });
    expect(stale.draft.rev).toBe(second.rev);
    expect(await scenarioRows(draft.id)).toHaveLength(1);

    // 25 at most: 24 more fit, the 26th refuses the batch.
    const many = Array.from({ length: 25 }, (_, i) => ({
      op: "create",
      title: `S${i}`,
      prompt: `p${i}`,
    }));
    expect(
      await code(
        call("dana", r, "edit_agent_scenarios", {
          agent_id: draft.id,
          rev: second.rev,
          changes: many,
        }),
      ),
    ).toBe("scenario_limit");
    expect(await scenarioRows(draft.id)).toHaveLength(1);
    await endRun(r);
  });

  it("never reaches an agent the member may not edit", async () => {
    const r = await runOf("dana");
    const draft = await newDraft(r, "Private");
    await endRun(r);
    const other = await runOf("erin");
    expect(
      await code(
        call("erin", other, "edit_agent_scenarios", {
          agent_id: draft.id,
          rev: draft.rev,
          changes: [{ op: "create", title: "X", prompt: "x" }],
        }),
      ),
    ).toBe("not_found");
    expect(await scenarioRows(draft.id)).toEqual([]);
    await endRun(other);
  });
});
