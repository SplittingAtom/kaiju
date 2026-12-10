import { describe, expect, it } from "vitest";
import {
  formatSkillDraftChange,
  skillDraftChangeSchema,
  skillDraftChangesQuerySchema,
} from "./skill-draft-changes.js";

const DRAFT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const USER = "1c7f0d4e-5a3c-4d8e-9a43-5f7b0f2d1c12";

const change = {
  draft_id: DRAFT,
  rev: 7,
  revision: {
    rev: 7,
    author: { kind: "agent", user_id: USER, name: "Ada", run_id: DRAFT },
    summary: "Saved from the conversation: 2 files changed",
    at: "2026-12-10T10:00:00.123Z",
    restored_from: null,
  },
  agent_turn: true,
  queued_edits: 1,
  gone: false,
};

describe("skill draft changes contract (KOBE-961)", () => {
  it("accepts a change, a draft without revisions and a gone draft", () => {
    expect(skillDraftChangeSchema.parse(change)).toEqual(change);
    expect(skillDraftChangeSchema.safeParse({ ...change, revision: null }).success).toBe(true);
    const gone = { ...change, rev: 0, revision: null, agent_turn: false, queued_edits: 0 };
    expect(skillDraftChangeSchema.safeParse({ ...gone, gone: true }).success).toBe(true);
  });

  it("refuses unknown fields, authors and over-long summaries", () => {
    expect(skillDraftChangeSchema.safeParse({ ...change, extra: 1 }).success).toBe(false);
    const robot = { ...change.revision, author: { ...change.revision.author, kind: "robot" } };
    expect(skillDraftChangeSchema.safeParse({ ...change, revision: robot }).success).toBe(false);
    const long = { ...change.revision, summary: "x".repeat(201) };
    expect(skillDraftChangeSchema.safeParse({ ...change, revision: long }).success).toBe(false);
  });

  it("takes only the team in the query", () => {
    expect(skillDraftChangesQuerySchema.safeParse({ team: DRAFT }).success).toBe(true);
    expect(skillDraftChangesQuerySchema.safeParse({ team: DRAFT, draft: DRAFT }).success).toBe(
      false,
    );
  });

  it("formats one single-line SSE message", () => {
    const text = formatSkillDraftChange(
      "skill_draft.changed",
      skillDraftChangeSchema.parse(change),
    );
    expect(text.startsWith("event: skill_draft.changed\ndata: {")).toBe(true);
    expect(text.endsWith("}\n\n")).toBe(true);
    expect(text.split("\n")).toHaveLength(4);
  });
});
