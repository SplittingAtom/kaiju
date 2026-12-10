import { describe, expect, it } from "vitest";
import { mergeAgentSave } from "./merge.js";

const m = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe("mergeAgentSave (KOBE-961, SB-10)", () => {
  it("takes the agent's changes and keeps the member's", () => {
    const base = m({ "SKILL.md": "a", "ref.md": "r", "old.md": "o" });
    // The member edited ref.md and added mine.md; the agent edited SKILL.md and deleted old.md.
    const current = m({ "SKILL.md": "a", "ref.md": "R2", "old.md": "o", "mine.md": "m" });
    const theirs = m({ "SKILL.md": "A2", "ref.md": "r", "new.md": "n" });
    expect(mergeAgentSave(base, current, theirs)).toEqual({
      take: ["SKILL.md", "new.md"],
      drop: ["old.md"],
      kept: [],
    });
  });

  it("keeps the member's content where both changed a file", () => {
    const base = m({ "SKILL.md": "a" });
    const current = m({ "SKILL.md": "member" });
    const theirs = m({ "SKILL.md": "agent" });
    expect(mergeAgentSave(base, current, theirs)).toEqual({
      take: [],
      drop: [],
      kept: ["SKILL.md"],
    });
  });

  it("keeps a file the member deleted when the agent left it alone, and the other way round", () => {
    const base = m({ "a.md": "1", "b.md": "2" });
    const current = m({ "b.md": "2" }); // the member deleted a.md
    const theirs = m({ "a.md": "1" }); // the agent deleted b.md
    expect(mergeAgentSave(base, current, theirs)).toEqual({ take: [], drop: ["b.md"], kept: [] });
  });

  it("takes the agent's files as they are without a base", () => {
    const current = m({ "SKILL.md": "member", "x.md": "x" });
    const theirs = m({ "SKILL.md": "agent" });
    expect(mergeAgentSave(null, current, theirs)).toEqual({
      take: ["SKILL.md"],
      drop: ["x.md"],
      kept: [],
    });
  });
});
