import { describe, expect, it } from "vitest";
import {
  agentDraftChangeSchema,
  agentDraftChangesQuerySchema,
  formatAgentDraftChange,
} from "./agent-draft-changes.js";

const AGENT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const USER = "1c7f0d4e-5a3c-4d8e-9a43-5f7b0f2d1c12";

const change = {
  agent_id: AGENT,
  rev: 4,
  revision: {
    rev: 4,
    author: { kind: "member" as const, user_id: USER, name: "Dana", run_id: null },
    summary: "Changed Starters",
    fields: ["starters"],
    at: "2026-12-20T10:00:00.123Z",
    restored_from: null,
  },
  agent_turn: false,
  held_changes: 0,
  pending_widenings: 1,
  gone: false,
};

describe("agent draft changes contract (KOBE-1030)", () => {
  it("accepts a change, a draft without revisions and a gone draft", () => {
    expect(agentDraftChangeSchema.parse(change)).toEqual(change);
    expect(agentDraftChangeSchema.safeParse({ ...change, revision: null }).success).toBe(true);
    const gone = { ...change, rev: 0, revision: null, pending_widenings: 0, gone: true };
    expect(agentDraftChangeSchema.safeParse(gone).success).toBe(true);
  });

  it("refuses unknown fields, authors and over-long summaries", () => {
    expect(agentDraftChangeSchema.safeParse({ ...change, extra: 1 }).success).toBe(false);
    const robot = { ...change.revision, author: { ...change.revision.author, kind: "robot" } };
    expect(agentDraftChangeSchema.safeParse({ ...change, revision: robot }).success).toBe(false);
    const long = { ...change.revision, summary: "x".repeat(201) };
    expect(agentDraftChangeSchema.safeParse({ ...change, revision: long }).success).toBe(false);
  });

  it("frames one SSE message and needs a team query", () => {
    const text = formatAgentDraftChange("agent_draft.changed", change);
    expect(text).toBe(`event: agent_draft.changed\ndata: ${JSON.stringify(change)}\n\n`);
    expect(agentDraftChangesQuerySchema.safeParse({}).success).toBe(false);
    expect(agentDraftChangesQuerySchema.safeParse({ team: USER }).success).toBe(true);
  });
});
