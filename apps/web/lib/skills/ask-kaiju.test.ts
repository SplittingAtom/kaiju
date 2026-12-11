import { describe, expect, it } from "vitest";
import {
  ASK_SELECTION_MAX_CHARS,
  failingCasesOf,
  improveRequest,
  selectionRequest,
} from "./ask-kaiju";

/** KOBE-964 (SB-13): the scoped requests the skill builder puts in the conversation's composer. */
describe("Ask Kaiju requests", () => {
  it("names the draft, the file and only the selected part, with the member's instruction", () => {
    const text = selectionRequest({
      draft: { id: "d-1", name: "report-writer" },
      path: "SKILL.md",
      selection: "End with a table.",
      instruction: "Make it a bulleted summary instead",
    });
    expect(text).toContain('skill draft "report-writer" (draft d-1)');
    expect(text).toContain("SKILL.md");
    expect(text).toContain("End with a table.");
    expect(text).toContain("Make it a bulleted summary instead");
    expect(text).toContain("edit_skill_draft");
    expect(text).toMatch(/only/i);
  });

  it("cuts a long selection and fences text that holds a fence", () => {
    const text = selectionRequest({
      draft: { id: "d-1", name: "x" },
      path: "references/a.md",
      selection: "```\n" + "a".repeat(ASK_SELECTION_MAX_CHARS + 50),
      instruction: "Shorter",
    });
    expect(text).toContain("````");
    expect(text).toContain("[… selection cut");
    expect(text.length).toBeLessThan(ASK_SELECTION_MAX_CHARS + 1500);
  });

  it("lists the failing cases of a scorecard with why each failed", () => {
    const failing = failingCasesOf({
      details: [
        {
          caseId: "totals",
          kind: "behaviour",
          with: {
            status: "failed",
            checks: [
              { check: "contains", passed: false, reason: "no_match", detail: "Total" },
              { check: "triggers", passed: true },
            ],
          },
        },
        { caseId: "ok", kind: "behaviour", with: { status: "passed", checks: [] } },
        {
          caseId: "joke",
          kind: "negative_trigger",
          with: {
            status: "failed",
            checks: [{ check: "triggers", passed: false, reason: "unexpected_trigger" }],
          },
        },
        { caseId: "slow", kind: "behaviour", with: { status: "timed_out", checks: [] } },
      ],
    });
    expect(failing.map((f) => f.caseId)).toEqual(["totals", "joke", "slow"]);
    const text = improveRequest({ draft: { id: "d-1", name: "report-writer" }, failing });
    expect(text).toContain("- totals: contains failed (no_match: Total)");
    expect(text).toContain("- joke (should not trigger): triggers failed (unexpected_trigger)");
    expect(text).toContain("- slow: timed out");
    expect(text).toContain("evals/cases.yaml");
    expect(text).toContain("edit_skill_draft");
    expect(text).toMatch(/don't change the cases/i);
  });
});
