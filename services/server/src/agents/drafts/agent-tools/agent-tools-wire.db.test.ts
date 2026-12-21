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
