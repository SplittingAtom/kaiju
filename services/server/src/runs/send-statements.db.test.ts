import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureStatements, type SentStatement } from "../testing/capture-statements.js";
import { enableConnector, registerConnector } from "../testing/mcp-fixtures.js";
import { publishVersion } from "../testing/publish-version.js";
import { RunFixture, type FakeWorkspace, type RunWorld } from "../testing/run-fixture.js";

/**
 * KOBE-1154: the statements of one send, `POST /v1/threads/:id/messages` that starts a run,
 * against a real Postgres. Each is a round trip (~1–2 ms on an install), so the counts are pinned:
 * a change that adds one to every send shows up here. The send reads each fact once: the thread's
 * flags before the lock, the thread row under the lock, the owner's account, the approval floor,
 * the team's skill settings and the built-in Kaiju connector; the run's start writes the run in
 * one UPDATE and its events without locking the row it just updated.
 */
const f = new RunFixture();

beforeAll(async () => {
  await f.setup();
});

afterAll(async () => {
  await f.teardown();
});

/**
 * Statement counts of a send that starts a run (after a warm-up send on the same server), a new
 * pool session's own SETs left out. Before KOBE-1154: 67 and 77; before KOBE-1090 (one statement
 * fewer in each of the send's two withTeam() transactions): 46 and 54; before
 * KOBE-1177 (the same in its withUser() transaction): 44 and 52.
 */
const PLAIN_SEND_STATEMENTS = 43;
const AGENT_SEND_STATEMENTS = 51;

/** The send's own statements: a pool that opens a session meanwhile adds its SETs. */
const own = (sent: readonly SentStatement[]) => sent.filter((s) => !/^SET /i.test(s.text));

const count = (sent: readonly SentStatement[], re: RegExp) =>
  sent.filter((s) => re.test(s.text)).length;
const transactions = (sent: readonly SentStatement[]) =>
  sent.filter((s) => /^begin\b/i.test(s.text)).length;

async function agentThreadFactory(w: RunWorld): Promise<() => Promise<string>> {
  const admin = f.fx.admin;
  await admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed-provider-key', $1)
     ON CONFLICT (id) DO NOTHING`,
    [w.owner.id],
  );
  await admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by)
     VALUES ('fast', 'openai', 'fast-fake', $1) ON CONFLICT (alias) DO NOTHING`,
    [w.owner.id],
  );
  await admin.query(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'fast', true, $2)`,
    [w.team, w.owner.id],
  );
  const tag = randomBytes(3).toString("hex");
  const names: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const c = await registerConnector(admin, { name: `open${i}-${tag}`, authKind: "none" });
    await enableConnector(admin, w.team, c.id, w.owner.id, "all");
    names.push(c.name);
  }
  const b = f.on(0, w.owner);
  const created = await b.post("/v1/agents", {
    scope: "team",
    frontmatter: { name: "Counted", connectors: names },
    prompt: "You are counted.",
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  const agentId = created.json.agent.id as string;
  const pub = await publishVersion(f.fx.db, { scope: "team", teamId: w.team }, agentId, w.owner.id);
  expect(pub.status, JSON.stringify(pub.json)).toBe(201);
  return async () => {
    const res = await b.post("/v1/threads", { agent_id: agentId });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.thread_id as string;
  };
}

/** One send into a fresh thread, its statements captured; the run is then completed. */
async function measuredSend(
  w: RunWorld,
  ws: FakeWorkspace,
  threadId: string,
): Promise<SentStatement[]> {
  let runId = "";
  const sent = await captureStatements(async () => {
    const res = await f.send(w.owner, threadId, "count me", 0);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.queued).toBe(false);
    runId = res.json.run_id as string;
  });
  const start = await ws.started(runId);
  ws.reply(start, "done");
  await f.until(w.team, runId, "completed");
  // The run's end binds its prompt entry and advances the queue after "completed": wait for it,
  // or it lands in the next send's window (KOBE-1174).
  await f.quiesce();
  return sent;
}

/** What every send reads once (or not at all) after KOBE-1154. */
function expectEachFactOnce(sent: readonly SentStatement[]): void {
  // Before the lock: the session, the membership (its own transaction) and one read of the
  // thread's eval and test-chat flags, not one per check.
  expect(
    count(sent, /^SELECT skill_eval, skill_test, skill_draft_id, owner_user_id FROM threads/),
  ).toBe(1);
  expect(count(sent, /^select "skill_test", "skill_draft_id" from "threads"/)).toBe(0);
  expect(count(sent, /^SELECT skill_eval FROM threads/)).toBe(0);
  // Under the lock: the thread row once (readable and locked in one statement).
  expect(count(sent, /FROM threads WHERE .* FOR NO KEY UPDATE/)).toBe(1);
  expect(count(sent, /from "threads" .*for no key update/)).toBe(0);
  // The owner's account once (FOR SHARE, held to the commit).
  expect(count(sent, /FOR SHARE OF u/)).toBe(1);
  // The queue's pause: released by the send, not read again.
  expect(count(sent, /SELECT queue_paused_at IS NOT NULL AS paused/)).toBe(0);
  // The approval floor once.
  expect(
    count(sent, /^select "value" from "site_settings" where "site_settings"."key" = \$1$/),
  ).toBe(1);
  // The eval cap is not read for a member's send (it applies only to skill evals' calls).
  expect(count(sent, /eval_cap_usd/)).toBe(0);
  // The built-in Kaiju connector's row once.
  expect(count(sent, /^SELECT name FROM public\.connectors WHERE builtin = 'kaiju'/)).toBe(0);
  // The run's start: one UPDATE of the run (status, version, connectors), no separate lock for
  // its run.started (the UPDATE holds it), and its viewed file from that UPDATE.
  expect(count(sent, /^update "runs" set "agent_version"/)).toBe(0);
  expect(count(sent, /FOR NO KEY UPDATE OF r/)).toBe(0);
  expect(count(sent, /^SELECT viewing FROM runs/)).toBe(0);
  // The model's image input with its catalog row.
  expect(count(sent, /^select "input_modalities" from "model_catalog"/)).toBe(0);
}

describe("the statements of a send (KOBE-1154)", () => {
  it("a send in a thread without an agent", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    await measuredSend(w, ws, await f.thread(w.owner)); // warm-up: pools and caches
    const sent = await measuredSend(w, ws, await f.thread(w.owner));
    expectEachFactOnce(sent);
    // The send's transactions: membership with the thread's flags, the send itself, the Site
    // facts (on their own pool).
    expect(transactions(sent)).toBe(3);
    expect(own(sent)).toHaveLength(PLAIN_SEND_STATEMENTS);
  });

  it("a send in a thread with a published agent and three connectors", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    const agentThread = await agentThreadFactory(w);
    await measuredSend(w, ws, await agentThread()); // warm-up: pools, snapshot cache
    const sent = await measuredSend(w, ws, await agentThread());
    expectEachFactOnce(sent);
    // The team's skill settings once (the personal-skills switch and the catalog switches).
    expect(count(sent, /from "team_skill_settings"/)).toBe(1);
    expect(transactions(sent)).toBe(3);
    expect(own(sent)).toHaveLength(AGENT_SEND_STATEMENTS);
  });
});
