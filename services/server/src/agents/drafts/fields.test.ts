import { AGENT_DRAFT_FIELDS, WIDENING_SETTINGS } from "@kaiju/agent-file";
import { AGENT_DRAFT_FIELD_NAMES, AGENT_DRAFT_WIDENING_FIELDS } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { undoTarget } from "./restore.js";
import type { RevisionRow } from "./revisions.js";
import { changedSummary, summaryOf } from "./revisions.js";

describe("agent draft fields (KOBE-1030)", () => {
  it("are the same in the database checks and @kaiju/agent-file", () => {
    expect([...AGENT_DRAFT_FIELD_NAMES]).toEqual([...AGENT_DRAFT_FIELDS]);
    expect([...AGENT_DRAFT_WIDENING_FIELDS]).toEqual([...WIDENING_SETTINGS]);
  });

  it("summarizes a change by the builder's names, on one bounded line", () => {
    expect(changedSummary(["prompt", "starters"])).toBe("Changed Instructions, Starters");
    expect(changedSummary([])).toBe("Saved the draft");
    expect(summaryOf("a\nb")).toBe("a b");
    expect(summaryOf("x".repeat(300))).toHaveLength(200);
  });
});

describe("undoTarget", () => {
  const row = (rev: number, restoredFrom: number | null = null) =>
    ({ rev, restoredFrom }) as RevisionRow;

  it("steps back from what is shown, walking back through restores", () => {
    expect(undoTarget([row(3), row(2), row(1)])?.rev).toBe(2);
    // Rev 4 put back rev 2: the next Undo goes to rev 1.
    expect(undoTarget([row(4, 2), row(3), row(2), row(1)])?.rev).toBe(1);
    expect(undoTarget([row(1)])).toBeNull();
    expect(undoTarget([])).toBeNull();
  });
});
