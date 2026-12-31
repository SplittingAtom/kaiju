import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import type { AgentDraftSavedPayload } from "@kaiju/protocol";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { createApp } from "../../../app.js";
import { createServerDeps, type ServerDeps } from "../../../deps.js";
import { createDbMcpCatalog } from "../../../mcp/catalog.js";
import type { ServerCallClient, ServerCallInput } from "../../../models/gateway-client.js";
import { createPolicyEngine } from "../../../policy/engine.js";
import { createToolRegistry } from "../../../policy/registry.js";
import { createDbRuleSource, createDbSettingsSource } from "../../../policy/rule-store.js";
import { waitForAppSessionsToClose } from "../../../testing/app-sessions.js";
import { TestBrowser } from "../../../testing/browser.js";
import { fakeIsolation } from "../../../testing/isolation.js";
import { MemoryMailer } from "../../../testing/mailer.js";
import { createScenarioAgentTools } from "../../scenarios/agent-tools.js";
import { createAgentDraftAgentTools, type AgentDraftAgentTools } from "./index.js";
import { createOrbitAgentTools } from "../../eval/agent-tools.js";

/**
 * Agent draft tools (KOBE-1034, Agent builder AGB-5) on the server, as the wire hands a call over:
 * the run checks (only the member's own interactive run), the member's rights (only agents they
 * may edit today), widenings landing as pending changes while text and narrowings apply, Dangerous
 * refused, stale revisions answered with the current draft, one revision per turn, a draft-only
 * skill refused, the from-conversation proposal and its quoted-data screen, a test prompt in a
 * builder test chat, and the dry run's single model call that runs nothing. Own throwaway database.
 */
const PUBLIC_URL = "http://kaiju.test";
const PASSWORD = "a long enough password";

type Person = "owner" | "dana" | "erin";
// Ops: dana contributor, erin member.
const PEOPLE: readonly Person[] = ["owner", "dana", "erin"];
const ids = {} as Record<Person, string>;
const as = {} as Record<Person, TestBrowser>;
const ops = randomUUID();

let database: TestDatabase;
let deps: ServerDeps;
let admin: pg.Client;
let tools: AgentDraftAgentTools;
const modelCalls: ServerCallInput[] = [];
const modelReply =
  '{"calls":[{"tool":"read","input":{"path":"notes.md"}},{"tool":"bash","input":{"command":"rm -rf /tmp/x"}}]}';

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  deps = createServerDeps({
    isolation: fakeIsolation().probe,
    databaseUrl: database.appUrl,
    publicUrl: PUBLIC_URL,
    authSecret: "t".repeat(48),
    setupToken: "setup-token-for-agent-draft-tool-tests",
    trustedProxies: ["127.0.0.1/32"],
    mailer: new MemoryMailer(),
  });
  const app = createApp(deps);
  for (const who of PEOPLE) {
    const user = await deps.createUserWithPassword(
      { email: `${who}@agent-tools.test`, name: who, password: PASSWORD },
      who === "owner" ? { siteRole: "owner" } : {},
    );
    ids[who] = user.id;
  }
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'ops', 'Ops')`, [ops]);
  for (const [who, role] of [
    ["dana", "contributor"],
    ["erin", "member"],
  ] as const)
    await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      ops,
      ids[who],
      role,
    ]);
  for (const who of ["dana", "erin"] as const) {
    const b = new TestBrowser(app, PUBLIC_URL);
    const res = await b.post("/api/auth/sign-in/email", {
      email: `${who}@agent-tools.test`,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect((await b.put("/v1/me/teams/active", { teamId: ops })).status).toBe(200);
    b.team = ops;
    as[who] = b;
  }
  // The dry run's model call: a fake gateway client that records every call.
  const client: ServerCallClient = {
    complete(input) {
      modelCalls.push(input);
      return Promise.resolve(modelReply);
    },
  };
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
    serverCalls: client,
  });
  // KOBE-1038: Orbit's estimate tool as the app binds it (this harness has no evaluator).
  tools.use({ orbit: createOrbitAgentTools(deps.database.db, undefined) });
  tools.use({
    testWaitMs: 50,
    testPollMs: 10,
    submit: async (actor, command) => {
      const r = await admin.query<{ id: string }>(
        `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
         VALUES ($1, $2, 'user', 'queued', now(), $3) RETURNING id`,
        [actor.team_id, command.thread_id, command.content],
      );
      return { run_id: r.rows[0]?.id ?? "" };
    },
  });
  // The dry run's model: one enabled default model in Ops.
  await admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed', $1) ON CONFLICT (id) DO NOTHING`,
    [ids.owner],
  );
  await admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by)
     VALUES ('smart', 'openai', 'gpt-fake', $1)`,
    [ids.owner],
  );
  await admin.query(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'smart', true, $2)`,
    [ops, ids.owner],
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

interface Run {
  readonly run: string;
  readonly thread: string;
}

async function runOf(
  who: Person,
  opts: { trigger?: "user" | "schedule"; status?: string; threadId?: string } = {},
): Promise<Run> {
  const thread =
    opts.threadId ??
    (
      await admin.query<{ id: string }>(
        `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 'Build') RETURNING id`,
        [ops, ids[who]],
      )
    ).rows[0]?.id ??
    "";
  const run = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, input)
     VALUES ($1, $2, $3, $4::run_status, now(),
             CASE WHEN $4::text IN ('running', 'queued') THEN NULL ELSE now() END, 'build it')
     RETURNING id`,
    [ops, thread, opts.trigger ?? "user", opts.status ?? "running"],
  );
  return { run: run.rows[0]?.id ?? "", thread };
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

const interview = (name: string, extra: Record<string, unknown> = {}) => ({
  source: "interview",
  summary: "Started the draft",
  changes: { name, prompt: { replace: `You are ${name}. Be brief.` }, ...extra },
});

/** The run's `agent.draft_saved` records (KOBE-1035). */
const savedEvents = async (r: Run) =>
  (
    await admin.query<{ payload: AgentDraftSavedPayload }>(
      `SELECT payload FROM run_events WHERE run_id = $1 AND type = 'agent.draft_saved' ORDER BY seq`,
      [r.run],
    )
  ).rows.map((row) => row.payload);

const audits = async (action: string, agentId: string) =>
  (
    await admin.query<{ target: Record<string, unknown>; actor_id: string | null }>(
      `SELECT target, actor_id FROM audit_log WHERE action = $1 AND target ->> 'agentId' = $2`,
      [action, agentId],
    )
  ).rows;

describe("edit_agent_draft: create, apply, pending (ac: widening lands pending, narrowing applies)", () => {
  it("starts a personal draft from an interview; narrowings apply, widenings wait for Confirm", async () => {
    const r = await runOf("dana");
    const made = await ok(
      call(
        "dana",
        r,
        "edit_agent_draft",
        interview("Weekly reporter", {
          description: "Writes the weekly report",
          tools_allow: ["read", "grep"],
          memory: "off",
          connectors: ["jira"],
          approval_mode: "auto",
        }),
      ),
    );
    expect(made).toMatchObject({ applied: true, created: true });
    expect(made.applied_fields).toEqual(
      expect.arrayContaining(["description", "tools.allow", "memory"]),
    );
    expect(made.pending.map((p: { setting: string }) => p.setting).sort()).toEqual([
      "approval_mode",
      "connectors",
    ]);
    expect(made.pending_note).toMatch(/confirm/i);
    const agentId = made.agent_id as string;
    const row = await admin.query<{ frontmatter: Record<string, unknown>; draft_memory: string }>(
      `SELECT frontmatter, draft_memory FROM site_agents WHERE id = $1 AND owner_user_id = $2`,
      [agentId, ids.dana],
    );
    expect(row.rows[0]?.frontmatter).toMatchObject({ tools: { allow: ["read", "grep"] } });
    expect(row.rows[0]?.frontmatter.connectors).toBeUndefined();
    expect(row.rows[0]?.frontmatter.approval_mode).toBeUndefined();
    expect(row.rows[0]?.draft_memory).toBe("off");
    const held = await admin.query<{ field: string; kind: string }>(
      `SELECT field, kind FROM site_agent_draft_held_changes WHERE agent_id = $1 ORDER BY field`,
      [agentId],
    );
    expect(held.rows).toEqual([
      { field: "approval_mode", kind: "widening" },
      { field: "connectors", kind: "widening" },
    ]);
    const [created] = await audits("agent.created", agentId);
    expect(created?.target).toMatchObject({ via: "interview", runId: r.run });
    expect(created?.actor_id).toBe(ids.dana);
    expect(await audits("agent.draft.widening_proposed", agentId)).toHaveLength(2);

    // The conversation lists the draft it worked on (read without agent_id).
    const listed = await ok(call("dana", r, "read_agent_draft", {}));
    expect(listed.drafts.map((d: { agent_id: string }) => d.agent_id)).toEqual([agentId]);

    // KOBE-1035: the server's record of the first save, which opens the builder tab.
    const saved = await savedEvents(r);
    expect(saved).toEqual([
      expect.objectContaining({ agent_id: agentId, name: "Weekly reporter", status: "created" }),
    ]);
    const res = await as.dana.get(`/v1/agents/draft-saves?threadId=${r.thread}`);
    expect(res.status).toBe(200);
    expect((res.json as { saves: unknown[] }).saves).toEqual(saved);
    // Another member can't read the conversation: no records.
    expect((await as.erin.get(`/v1/agents/draft-saves?threadId=${r.thread}`)).status).toBe(404);
    await endRun(r);
  });

  it("is one revision per turn, and a stale rev changes nothing and answers the current draft", async () => {
    const r = await runOf("dana");
    const made = await ok(call("dana", r, "edit_agent_draft", interview("Turn agent")));
    const agentId = made.agent_id as string;
    const first = await ok(
      call("dana", r, "edit_agent_draft", {
        agent_id: agentId,
        rev: made.rev,
        changes: { description: "First" },
      }),
    );
    const second = await ok(
      call("dana", r, "edit_agent_draft", {
        agent_id: agentId,
        rev: first.rev,
        summary: "Tightened the prompt",
        changes: { prompt: { patch: [{ old_text: "Be brief.", new_text: "Be very brief." }] } },
      }),
    );
    expect(second.applied).toBe(true);
    const revs = await admin.query<{ author_kind: string; run_id: string | null }>(
      `SELECT author_kind, run_id FROM site_agent_draft_revisions WHERE agent_id = $1 AND author_kind = 'agent'`,
      [agentId],
    );
    expect(revs.rows).toEqual([{ author_kind: "agent", run_id: r.run }]);

    const stale = await ok(
      call("dana", r, "edit_agent_draft", {
        agent_id: agentId,
        rev: first.rev,
        changes: { description: "Stale" },
      }),
    );
    expect(stale).toMatchObject({ applied: false, status: "stale_revision" });
    expect(stale.draft.rev).toBe(second.rev);
    expect(stale.draft.frontmatter.description).toBe("First");

    const failed = await call("dana", r, "edit_agent_draft", {
      agent_id: agentId,
      rev: second.rev,
      changes: { prompt: { patch: [{ old_text: "not there", new_text: "x" }] } },
    });
    expect(failed).toMatchObject({ ok: false, code: "patch_failed" });
    await endRun(r);
  });

  it("refuses Dangerous mode from the chat, whatever the member's role", async () => {
    const r = await runOf("owner");
    // The site owner is no Ops member: refused at the run check. A team admin is the case below.
    expect(await code(call("owner", r, "edit_agent_draft", interview("x")))).toBe("forbidden");
    const d = await runOf("dana");
    expect(
      await code(
        call("dana", d, "edit_agent_draft", interview("Danger", { approval_mode: "dangerous" })),
      ),
    ).toBe("dangerous_from_chat");
    const made = await ok(call("dana", d, "edit_agent_draft", interview("Safe")));
    expect(
      await code(
        call("dana", d, "edit_agent_draft", {
          agent_id: made.agent_id,
          rev: made.rev,
          changes: { approval_mode: "dangerous" },
        }),
      ),
    ).toBe("dangerous_from_chat");
    const fm = await admin.query<{ frontmatter: Record<string, unknown> }>(
      `SELECT frontmatter FROM site_agents WHERE id = $1`,
      [made.agent_id],
    );
    expect(fm.rows[0]?.frontmatter.approval_mode).toBeUndefined();
    await endRun(d);
  });

  it("refuses a skill that is only a draft (skill_not_saved)", async () => {
    const r = await runOf("dana");
    expect(
      await code(
        call(
          "dana",
          r,
          "edit_agent_draft",
          interview("Skilled", { skills: { names: ["weekly-report-draft"], exclusive: false } }),
        ),
      ),
    ).toBe("skill_not_saved");
    await endRun(r);
  });
});

describe("who and where (ac: refused for agents the member cannot edit, and outside interactive runs)", () => {
  it("never reaches another member's agent, nor a team agent a contributor did not create", async () => {
    const e = await runOf("erin");
    const erins = await ok(call("erin", e, "edit_agent_draft", interview("Erin's agent")));
    await endRun(e);
    const created = await as.dana.post("/v1/agents", {
      scope: "team",
      frontmatter: { name: "Team helper" },
      prompt: "Help the team.",
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const teamAgent = created.json.agent.id as string;

    const d = await runOf("dana");
    for (const tool of ["read_agent_draft", "test_agent_draft", "dry_run_agent_draft"])
      expect(
        await code(
          call("dana", d, tool, {
            agent_id: erins.agent_id,
            ...(tool === "test_agent_draft" ? { prompt: "hi" } : {}),
            ...(tool === "dry_run_agent_draft" ? { request: "hi" } : {}),
          }),
        ),
      ).toBe("not_found");
    expect(
      await code(
        call("dana", d, "edit_agent_draft", {
          agent_id: erins.agent_id,
          rev: erins.rev,
          changes: { description: "mine now" },
        }),
      ),
    ).toBe("not_found");
    // Dana created the team agent, so she may edit it; Erin (a member) may not.
    const read = await ok(call("dana", d, "read_agent_draft", { agent_id: teamAgent }));
    expect(read.draft.scope).toBe("team");
    await endRun(d);
    const e2 = await runOf("erin");
    expect(await code(call("erin", e2, "read_agent_draft", { agent_id: teamAgent }))).toBe(
      "not_found",
    );
    await endRun(e2);
  });

  it("refuses scheduled runs, ended runs, someone else's run and builder test chats", async () => {
    const sched = await runOf("dana", { trigger: "schedule" });
    const out = await call("dana", sched, "read_agent_draft", {});
    expect(out).toMatchObject({ ok: false, code: "not_allowed", refusal: "not_interactive" });
    const ended = await runOf("dana", { status: "completed" });
    expect(await call("dana", ended, "read_agent_draft", {})).toMatchObject({
      refusal: "run_not_active",
    });
    const erins = await runOf("erin");
    expect(await call("dana", erins, "read_agent_draft", {})).toMatchObject({
      refusal: "not_own_run",
    });
    await endRun(erins);

    // A builder test chat of Dana's own draft never edits or tests drafts.
    const r = await runOf("dana");
    const made = await ok(call("dana", r, "edit_agent_draft", interview("Tested")));
    const test = await ok(
      call("dana", r, "test_agent_draft", { agent_id: made.agent_id, prompt: "Say hi" }),
    );
    expect(test).toMatchObject({ agent_id: made.agent_id, status: "queued" });
    const flags = await admin.query<{ is_test: boolean; agent_id: string }>(
      `SELECT is_test, agent_id FROM threads WHERE id = $1`,
      [test.test_thread_id],
    );
    expect(flags.rows[0]).toEqual({ is_test: true, agent_id: made.agent_id });
    await admin.query(`UPDATE runs SET status = 'running' WHERE id = $1`, [test.test_run_id]);
    const inTest = { run: test.test_run_id as string, thread: test.test_thread_id as string };
    expect(await call("dana", inTest, "read_agent_draft", {})).toMatchObject({
      refusal: "not_interactive",
    });
    await endRun(inTest);
    await endRun(r);
    await endRun(sched);
  });
});

describe("from this conversation (ac: a quoted tool result in a proposal is refused)", () => {
  it("returns a proposal and saves nothing; refuses one that quotes a tool result", async () => {
    const r = await runOf("dana");
    await admin
      .query(
        `INSERT INTO thread_entries (team_id, thread_id, id, seq, type, payload)
       VALUES ($1, $2, 'e1', 1, 'message', $3)`,
        [
          ops,
          r.thread,
          JSON.stringify({
            message: { role: "user", content: "Always answer in British English." },
          }),
        ],
      )
      .catch(() => undefined);
    const secret =
      "Quarterly revenue for the northern region was 4.2 million, driven by the new distributor agreements signed in March.";
    await admin.query(
      `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.result', $3)`,
      [
        ops,
        r.run,
        JSON.stringify({
          tool_call_id: "t1",
          tool: "read",
          is_error: false,
          preview: secret,
          truncated: false,
        }),
      ],
    );
    const before = await admin.query(`SELECT count(*)::int AS n FROM site_agents`);
    const proposal = await ok(
      call("dana", r, "edit_agent_draft", {
        source: "conversation",
        changes: {
          name: "Regional reporter",
          prompt: { replace: "Write regional summaries in British English. Keep it short." },
        },
      }),
    );
    expect(proposal).toMatchObject({ applied: false, status: "proposal" });
    expect(proposal.proposal.frontmatter.name).toBe("Regional reporter");
    // KOBE-1035: recorded for the proposal card (no agent: nothing was saved).
    const recorded = await savedEvents(r);
    expect(recorded).toEqual([
      expect.objectContaining({ name: "Regional reporter", status: "proposal" }),
    ]);
    expect(recorded[0]?.agent_id).toBeUndefined();
    expect(recorded[0]?.proposal?.prompt).toMatch(/British English/);
    const quoted = await call("dana", r, "edit_agent_draft", {
      source: "conversation",
      changes: {
        name: "Leaky",
        prompt: { replace: `Remember:   ${secret.replace(/ /g, "\n")}` },
      },
    });
    expect(quoted).toMatchObject({ ok: false, code: "quoted_data" });
    const after = await admin.query(`SELECT count(*)::int AS n FROM site_agents`);
    expect(after.rows[0]).toEqual(before.rows[0]);
    // A refused proposal records nothing.
    expect(await savedEvents(r)).toHaveLength(1);
    const setup = await ok(call("dana", r, "read_agent_draft", { include: ["setup"] }));
    expect(setup.setup).toHaveProperty("member_messages");
    expect(JSON.stringify(setup.setup)).not.toContain("northern region");
    await endRun(r);
  });
});

describe("dry run (ac: one model call, nothing executed)", () => {
  it("makes one agent_dry_run call and lists each tool's policy outcome", async () => {
    const r = await runOf("dana");
    const made = await ok(
      call("dana", r, "edit_agent_draft", interview("Dry", { tools_deny: ["bash"] })),
    );
    const callsBefore = modelCalls.length;
    const runsBefore = await admin.query(`SELECT count(*)::int AS n FROM runs`);
    const out = await call("dana", r, "dry_run_agent_draft", {
      agent_id: made.agent_id,
      request: "Tidy my notes",
      tools: ["write", "bash", "codemode"],
    });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const result = (out as Extract<Out, { ok: true }>).result as Ok;
    expect(modelCalls.length - callsBefore).toBe(1);
    expect(modelCalls.at(-1)?.purpose).toBe("agent_dry_run");
    const byTool = Object.fromEntries(
      result.calls.map((c: { tool: string; outcome: string }) => [c.tool, c.outcome]),
    );
    expect(byTool).toMatchObject({ read: "allowed", bash: "refused", codemode: "refused" });
    expect(byTool.write).toBeDefined();
    const runsAfter = await admin.query(`SELECT count(*)::int AS n FROM runs`);
    expect(runsAfter.rows[0]).toEqual(runsBefore.rows[0]);
    const [line] = await audits("agent.dry_run", made.agent_id);
    expect(line?.target).toMatchObject({ allowed: ["read"], refused: ["bash", "codemode"] });
    expect(JSON.stringify(line?.target)).not.toContain("Tidy my notes");
    await endRun(r);
  });

  it("the builder's dry run (KOBE-1039): the member's own, no run named, editors only", async () => {
    const r = await runOf("dana");
    const made = await ok(
      call("dana", r, "edit_agent_draft", interview("Member dry", { tools_deny: ["bash"] })),
    );
    await endRun(r);
    const callsBefore = modelCalls.length;
    const out = await tools.memberDryRun(
      { teamId: ops, userId: ids.dana, role: "contributor" },
      { agent_id: made.agent_id, request: "Tidy my notes", tools: ["bash"] },
    );
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(modelCalls.length - callsBefore).toBe(1);
    const [line] = await audits("agent.dry_run", made.agent_id);
    expect(line?.target).toMatchObject({ refused: ["bash"] });
    expect(line?.target).not.toHaveProperty("runId");
    // Erin may not edit Dana's personal agent: not found, nothing called.
    const erin = await tools.memberDryRun(
      { teamId: ops, userId: ids.erin, role: "member" },
      { agent_id: made.agent_id, request: "Tidy my notes" },
    );
    expect(erin.ok).toBe(false);
    expect(modelCalls.length - callsBefore).toBe(1);
    // Over HTTP: the server here has no gateway, so the dry run is unavailable; Erin is refused.
    const route = await as.dana.post(`/v1/agents/${made.agent_id}/dry-run`, { request: "Hi" });
    expect(route.status).toBe(409);
    expect(route.json.code).toBe("unavailable");
    const other = await as.erin.post(`/v1/agents/${made.agent_id}/dry-run`, { request: "Hi" });
    expect(other.status).toBe(404);
    const empty = await as.dana.post(`/v1/agents/${made.agent_id}/dry-run`, { request: " " });
    expect(empty.status).toBe(400);
  });
});

describe("estimates only", () => {
  it("scenario runs estimate once wired; Orbit answers its decision; usage reads names", async () => {
    const r = await runOf("dana");
    const made = await ok(call("dana", r, "edit_agent_draft", interview("Estimates")));
    expect(await code(call("dana", r, "run_agent_scenarios", { agent_id: made.agent_id }))).toBe(
      "unavailable",
    );
    // KOBE-1038: Orbit answers its decision and, where the site can run it, the estimate (this
    // harness has no evaluator: none); nothing runs.
    const orbit = await ok(call("dana", r, "run_agent_orbit", { agent_id: made.agent_id }));
    expect(orbit).toMatchObject({
      agent_id: made.agent_id,
      orbit: { available: false },
      estimate: null,
    });
    // KOBE-1039: once scenarios are wired, run_agent_scenarios answers the estimate (nothing runs).
    tools.use({ scenarios: createScenarioAgentTools(deps.database.db) });
    expect(await code(call("dana", r, "run_agent_scenarios", { agent_id: made.agent_id }))).toBe(
      "no_scenarios",
    );
    await endRun(r);
    const added = await as.dana.post(`/v1/agents/${made.agent_id}/scenarios`, {
      title: "Greets",
      prompt: "Say hello",
    });
    expect(added.status).toBe(201);
    const r2 = await runOf("dana");
    const est = await ok(call("dana", r2, "run_agent_scenarios", { agent_id: made.agent_id }));
    expect(est).toMatchObject({ agent_id: made.agent_id, compare_version: null });
    expect(est.estimate.executions).toBe(1);
    expect(
      await code(
        call("dana", r2, "run_agent_scenarios", { agent_id: made.agent_id, compare: true }),
      ),
    ).toBe("not_published");
    const read = await ok(
      call("dana", r2, "read_agent_draft", { agent_id: made.agent_id, include: ["scenarios"] }),
    );
    expect(read.scenarios).toEqual([
      expect.objectContaining({ title: "Greets", prompt: "Say hello" }),
    ]);
    const runs = await admin.query(`SELECT count(*)::int AS n FROM agent_scenario_runs`);
    expect(runs.rows[0]).toEqual({ n: 0 });
    const usage = await ok(call("dana", r2, "read_agent_draft_usage", { agent_id: made.agent_id }));
    expect(usage.tools).toEqual([]);
    const models = await ok(call("dana", r2, "compare_agent_models", { agent_id: made.agent_id }));
    expect(models).toHaveProperty("models");
    await endRun(r2);
  });
});
