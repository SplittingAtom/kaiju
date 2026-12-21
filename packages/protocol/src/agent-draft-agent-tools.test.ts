import { describe, expect, it } from "vitest";
import {
  AGENT_DRAFT_AGENT_TOOLS,
  AGENT_DRAFT_CHANGES_AGENTS_MAX,
  AGENT_DRAFT_CHANGES_SUMMARIES_MAX,
  AGENT_DRAFT_NOTE_FIELDS,
  agentDraftChangeNoteSchema,
  agentDraftSavedPayloadSchema,
  agentDraftAgentToolsRequestSchema,
  dryRunAgentDraftInputSchema,
  editAgentDraftInputSchema,
  readAgentDraftInputSchema,
  testAgentDraftInputSchema,
} from "./agent-draft-agent-tools.js";
import { BUILTIN_TOOLS } from "./tools.js";
import { agentDraftToolFrameSchema } from "./sandbox-wire/agent-draft-agent-frames.js";
import { kaijuToolsRequestSchema } from "./artifacts.js";
import { runStartFrameSchema } from "./sandbox-wire/frames/run.js";

const AGENT = "7a1e2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";

describe("agent draft tools contract (KOBE-1034)", () => {
  it("registers the nine tools as Kaiju built-ins with the spec's policy classes", () => {
    const risks = Object.fromEntries(
      AGENT_DRAFT_AGENT_TOOLS.map((t) => [t, BUILTIN_TOOLS[t]?.risk]),
    );
    expect(risks).toEqual({
      read_agent_draft: "read",
      edit_agent_draft: "write",
      edit_agent_scenarios: "write",
      test_agent_draft: "write",
      dry_run_agent_draft: "read",
      run_agent_scenarios: "read",
      run_agent_orbit: "read",
      read_agent_draft_usage: "read",
      compare_agent_models: "read",
    });
    for (const t of AGENT_DRAFT_AGENT_TOOLS) expect(BUILTIN_TOOLS[t]?.source).toBe("kaiju");
  });

  it("offers no publish, assign, propose, adopt or confirm tool (AB-4)", () => {
    for (const t of AGENT_DRAFT_AGENT_TOOLS)
      expect(t).not.toMatch(/publish|assign|propose|adopt|confirm|dismiss|override|transfer/);
  });

  it("edit_agent_draft: rev with agent_id, slug and source only on create, a name to create", () => {
    const ok = (v: unknown) => editAgentDraftInputSchema.safeParse(v).success;
    expect(ok({ agent_id: AGENT, rev: 3, changes: { description: "Reports" } })).toBe(true);
    expect(ok({ agent_id: AGENT, changes: { description: "Reports" } })).toBe(false);
    expect(ok({ rev: 3, changes: { name: "A" } })).toBe(false);
    expect(ok({ agent_id: AGENT, rev: 1, changes: { slug: "a" } })).toBe(false);
    expect(ok({ agent_id: AGENT, rev: 1, source: "interview", changes: { name: "A" } })).toBe(
      false,
    );
    expect(ok({ changes: { description: "no name" } })).toBe(false);
    expect(ok({ source: "conversation", changes: { name: "Weekly", slug: "weekly" } })).toBe(true);
    expect(ok({ agent_id: AGENT, rev: 1, changes: {} })).toBe(false);
    expect(ok({ agent_id: AGENT, rev: 1, changes: { tools: ["x"] } })).toBe(false);
  });

  it("names dangerous so the server can refuse it by name, and nulls clear fields", () => {
    const parsed = editAgentDraftInputSchema.parse({
      agent_id: AGENT,
      rev: 2,
      changes: { approval_mode: "dangerous", starters: null, memory: "off" },
    });
    expect(parsed.changes.approval_mode).toBe("dangerous");
    expect(parsed.changes.starters).toBeNull();
  });

  it("read setup only without agent_id; test takes prompt or test_run_id; dry run bounds", () => {
    expect(readAgentDraftInputSchema.safeParse({ include: ["setup"] }).success).toBe(true);
    expect(
      readAgentDraftInputSchema.safeParse({ agent_id: AGENT, include: ["setup"] }).success,
    ).toBe(false);
    expect(testAgentDraftInputSchema.safeParse({ agent_id: AGENT }).success).toBe(false);
    expect(testAgentDraftInputSchema.safeParse({ agent_id: AGENT, prompt: "Hi" }).success).toBe(
      true,
    );
    expect(
      dryRunAgentDraftInputSchema.safeParse({ agent_id: AGENT, request: "x".repeat(4001) }).success,
    ).toBe(false);
  });

  it("frames and kaiju-tools requests carry each tool with its own input", () => {
    const frame = {
      v: 1,
      type: "agent.draft_tool",
      request_id: "r1",
      run_id: AGENT,
      thread_id: AGENT,
      tool_call_id: "c1",
      tool: "read_agent_draft",
      input: { agent_id: AGENT },
    };
    expect(agentDraftToolFrameSchema.safeParse(frame).success).toBe(true);
    expect(
      agentDraftToolFrameSchema.safeParse({ ...frame, tool: "run_agent_orbit", input: {} }).success,
    ).toBe(false);
    const req = {
      id: "1",
      op: "agent.draft_tool",
      tool_call_id: "c1",
      tool: "compare_agent_models",
      input: { agent_id: AGENT },
    };
    expect(agentDraftAgentToolsRequestSchema.safeParse(req).success).toBe(true);
    expect(kaijuToolsRequestSchema.safeParse(req).success).toBe(true);
  });
});

describe("agent.draft_saved payload (KOBE-1035)", () => {
  const AGENT_ID = "8b2f3c4d-5e6f-4a70-8b81-a2c3d4e5f607";
  const proposal = {
    frontmatter: { name: "Close helper" },
    prompt: "Help close the books.",
    memory: null,
  };

  it("a saved draft names its agent; a proposal carries its definition and no agent", () => {
    const ok = (p: unknown) => agentDraftSavedPayloadSchema.safeParse(p).success;
    expect(
      ok({ tool_call_id: "c1", agent_id: AGENT_ID, name: "Close helper", status: "created" }),
    ).toBe(true);
    expect(
      ok({ tool_call_id: "c1", agent_id: AGENT_ID, name: "Close helper", status: "updated" }),
    ).toBe(true);
    expect(ok({ tool_call_id: "c1", name: "Close helper", status: "proposal", proposal })).toBe(
      true,
    );
    // A proposal saved nothing: no agent id; a saved draft has no proposal.
    expect(
      ok({ tool_call_id: "c1", agent_id: AGENT_ID, name: "X", status: "proposal", proposal }),
    ).toBe(false);
    expect(ok({ tool_call_id: "c1", name: "X", status: "created" })).toBe(false);
    expect(
      ok({ tool_call_id: "c1", agent_id: AGENT_ID, name: "X", status: "created", proposal }),
    ).toBe(false);
    expect(ok({ tool_call_id: "c1", name: "X", status: "proposal" })).toBe(false);
  });
});

describe("run.start.agent_draft_changes (KOBE-1045, AB-11)", () => {
  const note = {
    agent_id: AGENT,
    name: "Weekly report",
    rev: 7,
    fields: ["starters", "prompt", "scenarios"],
    summaries: ["Changed Starters, Instructions"],
  };
  const shape = runStartFrameSchema.shape.agent_draft_changes;

  it("carries fields and summaries, never values", () => {
    expect(shape.safeParse([note]).success).toBe(true);
    expect(agentDraftChangeNoteSchema.safeParse(note).success).toBe(true);
    expect(shape.safeParse([{ ...note, prompt: "the new prompt" }]).success).toBe(false);
  });

  it("names only draft fields and keeps the lists short", () => {
    expect(shape.safeParse([{ ...note, fields: ["secrets"] }]).success).toBe(false);
    expect(
      shape.safeParse([
        { ...note, summaries: Array(AGENT_DRAFT_CHANGES_SUMMARIES_MAX + 1).fill("x") },
      ]).success,
    ).toBe(false);
    expect(shape.safeParse(Array(AGENT_DRAFT_CHANGES_AGENTS_MAX + 1).fill(note)).success).toBe(
      false,
    );
    expect(AGENT_DRAFT_NOTE_FIELDS).toContain("tools.allow");
  });
});
