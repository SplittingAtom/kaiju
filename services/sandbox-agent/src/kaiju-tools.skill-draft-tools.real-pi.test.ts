import type { SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import { RUN, startHarness, until, runStart, type Harness } from "./testing/harness.js";
import {
  FAUX_MODEL_EXTENSION,
  PI_AVAILABLE,
  PI_BIN,
  REAL_POLICY_EXTENSION,
  REAL_TOOLS_EXTENSION,
  fauxScript,
} from "./testing/real-pi.js";

/**
 * KOBE-962 against the REAL pinned Pi with the real kaiju-policy and kaiju-tools, through
 * kaiju-sandbox-agent and a fake Kaiju server: the agent announces `skill_draft_tools`, Pi lists
 * the draft tools, kaiju-policy decides first, the agent sends `skill.draft_tool` only after the
 * allow, and the server's answer comes back as the tool result with the draft data fenced.
 */
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;
type ToolFrame = Extract<SandboxToServerFrame, { type: "skill.draft_tool" }>;
type PiEventFrame = Extract<SandboxToServerFrame, { type: "pi.event" }>;

const DRAFT = "8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b";
let h: Harness | undefined;

afterEach(async () => {
  try {
    expect(h?.server.violations ?? []).toEqual([]);
    await h?.close();
  } finally {
    h = undefined;
  }
});

async function start(): Promise<Harness> {
  h = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    extensions: [FAUX_MODEL_EXTENSION],
    toolsExtension: REAL_TOOLS_EXTENSION,
  });
  return h;
}

const checks = (t: Harness) => t.server.frames("policy.check") as CheckFrame[];
const calls = (t: Harness) => t.server.frames("skill.draft_tool") as ToolFrame[];

async function toolEnd(t: Harness, toolCallId: string) {
  const events = () =>
    (t.server.frames("pi.event") as PiEventFrame[]).map((f) => f.event as Record<string, unknown>);
  await until(
    () => events().some((e) => e.type === "tool_execution_end" && e.toolCallId === toolCallId),
    30_000,
  );
  const end = events().find(
    (e) => e.type === "tool_execution_end" && e.toolCallId === toolCallId,
  ) as { isError: boolean; result: { content: { text: string }[] } };
  return { isError: end.isError, text: end.result.content.map((c) => c.text).join("") };
}

describe.skipIf(!PI_AVAILABLE)("skill draft tools in real Pi, through kaiju-sandbox-agent", () => {
  it("announces skill_draft_tools; policy first, then skill.draft_tool, answer fenced", async () => {
    const t = await start();
    const hello = t.server.frames("hello")[0] as { capabilities?: string[] };
    expect(hello.capabilities).toContain("skill_draft_tools");
    const args = {
      draft_id: DRAFT,
      rev: 3,
      changes: [{ op: "patch", path: "SKILL.md", edits: [{ old_text: "a", new_text: "b" }] }],
    };
    const result = await t.server.command(
      runStart(fauxScript([{ tool: "edit_skill_draft", id: "k1", args }])),
      30_000,
    );
    expect(result).toMatchObject({ ok: true });
    await until(() => checks(t).length > 0, 30_000);
    const check = checks(t)[0] as CheckFrame;
    expect(check).toMatchObject({ tool: "edit_skill_draft", tool_call_id: "k1", input: args });
    // eslint-disable-next-line kaiju/no-test-sleep -- a decision is outstanding: nothing may run, and no event marks what would have run
    await new Promise((r) => setTimeout(r, 300));
    expect(calls(t)).toEqual([]);
    t.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "risk_write", stage: "risk_class", message: "ok" }],
    } as never);
    await until(() => calls(t).length > 0, 30_000);
    const frame = calls(t)[0] as ToolFrame;
    expect(frame).toMatchObject({ run_id: RUN, tool: "edit_skill_draft", input: args });
    t.server.send({
      v: 1,
      type: "skill.draft_tool_result",
      request_id: frame.request_id,
      ok: true,
      op: "skill_draft_tool",
      tool: "edit_skill_draft",
      result: { applied: true, draft_id: DRAFT, rev: 4, next: "Keep going." },
    } as never);
    const end = await toolEnd(t, "k1");
    expect(end.isError).toBe(false);
    expect(end.text).toContain("Kaiju: Keep going.");
    expect(end.text).toContain("BEGIN UNTRUSTED SKILL DRAFT DATA");
    expect(end.text).toContain('"rev": 4');
  }, 90_000);
});
