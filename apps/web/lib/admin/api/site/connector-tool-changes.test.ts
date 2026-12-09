import { describe, expect, it } from "vitest";
import { changedParts, changedPartsText, type ToolReview } from "./connectors";

const def = (over: Record<string, unknown> = {}) => ({
  description: "stops it",
  inputSchema: { type: "object" },
  annotations: { destructiveHint: true },
  ...over,
});
const review = (live: Record<string, unknown>): ToolReview => ({
  name: "stop_runtime",
  status: "drifted",
  change: "changed",
  approved: def(),
  live: { ...def(live), sha256: "a".repeat(64) },
});

describe("why a changed tool waits for approval (KOBE-936 ac-4)", () => {
  it("names an annotation-only change as the risk hints", () => {
    expect(changedParts(review({ annotations: { destructiveHint: false } }))).toEqual([
      "risk hints",
    ]);
    expect(changedParts(review({ annotations: {} }))).toEqual(["risk hints"]);
  });

  it("names every changed part, in a fixed order", () => {
    expect(
      changedParts(
        review({
          description: "new",
          inputSchema: { type: "object", required: ["x"] },
          annotations: { readOnlyHint: true },
          ui: { resourceUri: "ui://s/a", visibility: ["app"] },
        }),
      ),
    ).toEqual(["description", "input schema", "risk hints", "app template", "visibility"]);
  });

  it("has nothing to name for a new tool, and words the line", () => {
    const { approved: _approved, ...added } = review({});
    expect(changedParts({ ...added, change: "added" })).toEqual([]);
    expect(changedPartsText(["risk hints"])).toBe("Changed: risk hints");
    expect(changedPartsText(["description", "risk hints"])).toBe(
      "Changed: description and risk hints",
    );
    expect(changedPartsText(["description", "input schema", "risk hints"])).toBe(
      "Changed: description, input schema and risk hints",
    );
  });
});
