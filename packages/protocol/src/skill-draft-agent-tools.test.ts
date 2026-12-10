import { describe, expect, it } from "vitest";
import { BUILTIN_TOOLS, kaijuToolsRequestSchema, kaijuToolsResponseSchema } from "./index.js";
import {
  runStartFrameSchema,
  sandboxToServerFrameSchema,
  serverToSandboxFrameSchema,
} from "./sandbox-wire/index.js";
import {
  CAPABILITY_SKILL_DRAFT_TOOLS,
  SKILL_DRAFT_AGENT_TOOLS,
  editSkillDraftInputSchema,
  readSkillDraftInputSchema,
  runSkillDraftEvalInputSchema,
  testSkillDraftInputSchema,
} from "./skill-draft-agent-tools.js";

const RUN = "5b0a3c64-8a5d-4d7e-9a43-2d3b7c0f1e21";
const THREAD = "0f9f4d1e-1c39-4b55-8d0e-6c2b8f1a7d33";
const DRAFT = "7a1e2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";

describe("agent skill draft tools contract (KOBE-962)", () => {
  it("lists five Kaiju tools on Kaiju storage, each deniable by draft id", () => {
    expect(CAPABILITY_SKILL_DRAFT_TOOLS).toBe("skill_draft_tools");
    const risks = Object.fromEntries(
      SKILL_DRAFT_AGENT_TOOLS.map((t) => [t, BUILTIN_TOOLS[t]?.risk]),
    );
    expect(risks).toEqual({
      read_skill_draft: "read",
      edit_skill_draft: "write",
      test_skill_draft: "write",
      run_skill_draft_eval: "read",
      suggest_cases: "read",
    });
    for (const tool of SKILL_DRAFT_AGENT_TOOLS) {
      expect(BUILTIN_TOOLS[tool]).toMatchObject({
        source: "kaiju",
        scope: "kaiju",
        primary_arg: "/draft_id",
      });
    }
  });

  it("edit_skill_draft: rev goes with a draft id, a new draft has none, a path once", () => {
    const change = { op: "create", path: "SKILL.md", content: "---\nname: x\n---\n" };
    expect(editSkillDraftInputSchema.safeParse({ changes: [change] }).success).toBe(true);
    expect(
      editSkillDraftInputSchema.safeParse({ draft_id: DRAFT, rev: 3, changes: [change] }).success,
    ).toBe(true);
    expect(
      editSkillDraftInputSchema.safeParse({ draft_id: DRAFT, changes: [change] }).success,
    ).toBe(false);
    expect(editSkillDraftInputSchema.safeParse({ rev: 3, changes: [change] }).success).toBe(false);
    expect(editSkillDraftInputSchema.safeParse({ changes: [change, change] }).success).toBe(false);
    expect(editSkillDraftInputSchema.safeParse({ changes: [] }).success).toBe(false);
    const patch = { op: "patch", path: "a.md", edits: [{ old_text: "a", new_text: "b" }] };
    expect(editSkillDraftInputSchema.safeParse({ changes: [patch] }).success).toBe(true);
    const empty = { op: "patch", path: "a.md", edits: [{ old_text: "", new_text: "b" }] };
    expect(editSkillDraftInputSchema.safeParse({ changes: [empty] }).success).toBe(false);
    expect(
      editSkillDraftInputSchema.safeParse({ changes: [{ op: "move", path: "a", to: "b" }] })
        .success,
    ).toBe(false);
  });

  it("test_skill_draft takes a prompt or an earlier test's run, not both", () => {
    expect(testSkillDraftInputSchema.safeParse({ draft_id: DRAFT, prompt: "hi" }).success).toBe(
      true,
    );
    expect(testSkillDraftInputSchema.safeParse({ draft_id: DRAFT, test_run_id: RUN }).success).toBe(
      true,
    );
    expect(testSkillDraftInputSchema.safeParse({ draft_id: DRAFT }).success).toBe(false);
    expect(
      testSkillDraftInputSchema.safeParse({ draft_id: DRAFT, prompt: "hi", test_run_id: RUN })
        .success,
    ).toBe(false);
  });

  it("read and eval inputs are strict", () => {
    expect(readSkillDraftInputSchema.safeParse({}).success).toBe(true);
    expect(readSkillDraftInputSchema.safeParse({ draft_id: "x" }).success).toBe(false);
    expect(runSkillDraftEvalInputSchema.safeParse({ draft_id: DRAFT, mode: "full" }).success).toBe(
      true,
    );
    // The member starts the eval: the tool takes no confirmation flag.
    expect(runSkillDraftEvalInputSchema.safeParse({ draft_id: DRAFT, confirm: true }).success).toBe(
      false,
    );
  });

  it("carries the frames both ways and the kaiju-tools request and answer", () => {
    const call = { tool: "read_skill_draft", input: { draft_id: DRAFT } };
    const frame = {
      v: 1,
      type: "skill.draft_tool",
      request_id: "sdt_1",
      run_id: RUN,
      thread_id: THREAD,
      tool_call_id: "tc_1",
      ...call,
    };
    expect(sandboxToServerFrameSchema.safeParse(frame).success).toBe(true);
    // The input is checked against the tool it names.
    expect(
      sandboxToServerFrameSchema.safeParse({ ...frame, tool: "suggest_cases", input: {} }).success,
    ).toBe(false);
    const ok = { ok: true, op: "skill_draft_tool", tool: "read_skill_draft", result: { rev: 1 } };
    expect(
      serverToSandboxFrameSchema.safeParse({
        v: 1,
        type: "skill.draft_tool_result",
        request_id: "sdt_1",
        ...ok,
      }).success,
    ).toBe(true);
    expect(
      serverToSandboxFrameSchema.safeParse({
        v: 1,
        type: "skill.draft_tool_result",
        request_id: "sdt_1",
        ok: false,
        error: { code: "stale_revision", message: "changed" },
      }).success,
    ).toBe(true);
    expect(
      kaijuToolsRequestSchema.safeParse({
        id: "kt_1",
        op: "skill.draft_tool",
        tool_call_id: "tc_1",
        ...call,
      }).success,
    ).toBe(true);
    expect(kaijuToolsResponseSchema.safeParse({ id: "kt_1", ...ok }).success).toBe(true);
  });

  it("run.start carries the members' changes as paths and summaries only", () => {
    const note = {
      draft_id: DRAFT,
      name: "weekly-report",
      rev: 7,
      changes: [{ path: "SKILL.md", kind: "edited" }],
      more: 0,
      summaries: ["Edited SKILL.md"],
    };
    const shape = runStartFrameSchema.shape.skill_draft_changes;
    expect(shape.safeParse([note]).success).toBe(true);
    expect(shape.safeParse([{ ...note, content: "x" }]).success).toBe(false);
  });
});
