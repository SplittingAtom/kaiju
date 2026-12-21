import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunFixture, type FakeWorkspace } from "../../../testing/run-fixture.js";

/**
 * KOBE-1034 through the real policy check and the wire: `edit_agent_draft` is allowed without an
 * approval card in ask-on-write (a draft with Undo; widenings wait for Confirm), the frame is
 * refused (and audited) without the `agent_draft_tools` capability, without a matching allowed
 * call, and on replay.
 */
const f = new RunFixture();
const CAPS = ["skill_bundles", "agent_draft_tools"];

beforeAll(async () => {
  await f.setup();
});
afterAll(async () => {
  await f.teardown();
});

let seq = 0;
type Result = { ok: boolean; result?: Record<string, unknown>; error?: { code: string } };

async function check(
  ws: FakeWorkspace,
  start: { run_id: string; thread_id: string },
  tool: string,
  input: Record<string, unknown>,
  callId: string,
) {
  const checkId = `pc_${seq++}`;
  ws.sb.send({
    v: 1,
    type: "policy.check",
    request_id: checkId,
    run_id: start.run_id,
    thread_id: start.thread_id,
    tool_call_id: callId,
    tool,
    input,
  });
  return ws.sb.until(
    () => ws.sb.frames("policy.result").find((r) => r.request_id === checkId),
    5000,
  );
}

async function frame(
  ws: FakeWorkspace,
  start: { run_id: string; thread_id: string },
  tool: string,
  input: Record<string, unknown>,
  callId: string,
): Promise<Result> {
  const requestId = `adt_${seq++}`;
  ws.sb.send({
    v: 1,
    type: "agent.draft_tool",
    request_id: requestId,
    run_id: start.run_id,
    thread_id: start.thread_id,
    tool_call_id: callId,
    tool,
    input,
  });
  return (await ws.sb.until(
    () => ws.sb.frames("agent.draft_tool_result").find((r) => r.request_id === requestId),
    10_000,
  )) as unknown as Result;
}

const create = {
  source: "interview",
  changes: { name: "Wire agent", prompt: { replace: "You help with the weekly report." } },
};

/** The refusal audit is written off the frame path (after the answer): wait for it, not a delay. */
const refusals = async (team: string) => {
  for (const r of f.fx.replicas) await r.deps.background.idle();
  return (
    await f.fx.admin.query<{ reason: string }>(
      `SELECT target ->> 'reason' AS reason FROM audit_log
        WHERE team_id = $1 AND action = 'sandbox.agent_draft_refused'`,
      [team],
    )
  ).rows.map((r) => r.reason);
};

describe("agent.draft_tool on the wire", () => {
  it("runs an allowed call once, without an approval card, and refuses a replay", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const runId = await f.message(w.owner, threadId, "Build me an agent");
    const start = await ws.started(runId);
    const decision = await check(ws, start, "edit_agent_draft", create, "tc_a");
    expect(decision.decision, JSON.stringify(decision)).toBe("allow");
    const made = await frame(ws, start, "edit_agent_draft", create, "tc_a");
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(made.result).toMatchObject({ applied: true, created: true });
    const again = await frame(ws, start, "edit_agent_draft", create, "tc_a");
    expect(again).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    const mismatch = await check(ws, start, "read_agent_draft", {}, "tc_b");
    expect(mismatch.decision).toBe("allow");
    const other = await frame(ws, start, "read_agent_draft", { include: ["setup"] }, "tc_b");
    expect(other).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(await refusals(w.team)).toEqual(expect.arrayContaining(["replayed", "input_mismatch"]));
  });

  it("refuses the frame from an agent that did not announce agent_draft_tools", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, ["skill_bundles"]);
    const runId = await f.message(w.owner, threadId, "Build me an agent");
    const start = await ws.started(runId);
    const out = await frame(ws, start, "read_agent_draft", {}, "tc_c");
    expect(out).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(await refusals(w.team)).toContain("capability_missing");
  });
});

/** The revision the agent in `threadId` was told of `agentId`, once it passes `after` (or null). */
async function toldIn(agentId: string, threadId: string, after: number): Promise<number | null> {
  for (let i = 0; i < 50; i += 1) {
    const { rows } = await f.fx.admin.query<{ told: number }>(
      `SELECT told_rev AS told FROM agent_draft_thread_told WHERE agent_id = $1 AND thread_id = $2`,
      [agentId, threadId],
    );
    const told = rows[0]?.told;
    if (told !== undefined && told > after) return told;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

describe("run.start.agent_draft_changes (KOBE-1045, AB-11)", () => {
  it("tells the next turn which settings the member changed, once, and only its own conversation", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const runId = await f.message(w.owner, threadId, "Build me an agent");
    const start = await ws.started(runId);
    expect((await check(ws, start, "edit_agent_draft", create, "tc_t1")).decision).toBe("allow");
    const made = await frame(ws, start, "edit_agent_draft", create, "tc_t1");
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const agentId = made.result?.agent_id as string;
    // The agent's own edit holds the draft for the rest of its turn.
    const edit = {
      agent_id: agentId,
      rev: made.result?.rev as number,
      changes: { role: "Weekly report helper" },
    };
    expect((await check(ws, start, "edit_agent_draft", edit, "tc_t1b")).decision).toBe("allow");
    const edited = await frame(ws, start, "edit_agent_draft", edit, "tc_t1b");
    expect(edited.ok, JSON.stringify(edited)).toBe(true);
    const rev = edited.result?.rev as number;
    const body = (extra: Record<string, unknown>) => ({
      frontmatter: { name: "Wire agent", role: "Weekly report helper", ...extra },
      prompt: "You help with the weekly report.",
    });

    // During the turn the member's Starters edit is held; it lands when the turn ends.
    const held = await w.owner.browser.request(
      "PUT",
      `/v1/agents/${agentId}`,
      body({ starters: ["Draft this week's report"] }),
      { "if-match": `"${rev}"` },
    );
    expect(held.status, JSON.stringify(held.json)).toBe(202);
    ws.reply(start, "Drafted.");
    await f.until(w.team, runId, "completed");

    // A conversation that never worked on the draft hears nothing of it.
    const elsewhere = await f.thread(w.owner);
    const otherRun = await f.message(w.owner, elsewhere, "Something else");
    const other = await ws.started(otherRun);
    expect(other.agent_draft_changes).toBeUndefined();
    ws.reply(other, "Ok.");
    await f.until(w.team, otherRun, "completed");

    // The next turn's start applies the held edit (its turn ended) and tells the agent of it.
    const nextRun = await f.message(w.owner, threadId, "Now tighten the prompt");
    const next = await ws.started(nextRun);
    expect(next.agent_draft_changes).toEqual([
      {
        agent_id: agentId,
        name: "Wire agent",
        rev: rev + 1,
        fields: ["starters"],
        summaries: [expect.any(String)],
      },
    ]);
    // Never values: the note names settings only.
    expect(JSON.stringify(next.agent_draft_changes)).not.toContain("Draft this week");
    expect(await toldIn(agentId, threadId, rev)).toBe(rev + 1);
    ws.reply(next, "Ok.");
    await f.until(w.team, nextRun, "completed");

    // Told once: the turn after has nothing to say about it.
    const thirdRun = await f.message(w.owner, threadId, "Thanks");
    const third = await ws.started(thirdRun);
    expect(third.agent_draft_changes).toBeUndefined();
    ws.reply(third, "Ok.");
    await f.until(w.team, thirdRun, "completed");

    // A direct save between turns: the next turn hears of it. (Within 60 s the member's saves are
    // one revision, so the Starters edit already told is named again with it.)
    const saved = await w.owner.browser.request(
      "PUT",
      `/v1/agents/${agentId}`,
      body({ starters: ["Draft this week's report"], description: "Writes it on Fridays" }),
      { "if-match": `"${rev + 1}"` },
    );
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const fourthRun = await f.message(w.owner, threadId, "Anything new?");
    const fourth = await ws.started(fourthRun);
    expect(fourth.agent_draft_changes).toEqual([
      expect.objectContaining({
        agent_id: agentId,
        rev: expect.any(Number),
        fields: expect.arrayContaining(["description"]),
      }),
    ]);
    expect(JSON.stringify(fourth.agent_draft_changes)).not.toContain("Fridays");
    ws.reply(fourth, "Ok.");
    await f.until(w.team, fourthRun, "completed");
  }, 60_000);

  it("leaves the note out for an agent that did not announce agent_draft_tools", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const runId = await f.message(w.owner, threadId, "Build me an agent");
    const start = await ws.started(runId);
    expect((await check(ws, start, "edit_agent_draft", create, "tc_t2")).decision).toBe("allow");
    const made = await frame(ws, start, "edit_agent_draft", create, "tc_t2");
    const agentId = made.result?.agent_id as string;
    ws.reply(start, "Drafted.");
    await f.until(w.team, runId, "completed");
    const saved = await w.owner.browser.request(
      "PUT",
      `/v1/agents/${agentId}`,
      {
        frontmatter: { name: "Wire agent", description: "Changed by the member" },
        prompt: "You help with the weekly report.",
      },
      { "if-match": `"${made.result?.rev as number}"` },
    );
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    ws.kill();
    const older = await f.connect(w, 0, ["skill_bundles"]);
    const nextRun = await f.message(w.owner, threadId, "Go on");
    const next = await older.started(nextRun);
    expect(next.agent_draft_changes).toBeUndefined();
    older.reply(next, "Ok.");
    await f.until(w.team, nextRun, "completed");
  }, 60_000);
});
