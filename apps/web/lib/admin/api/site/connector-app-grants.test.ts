import { describe, expect, it } from "vitest";
import {
  appGrantsRemovedBy,
  grantsClearedText,
  grantsWillGoText,
  type ToolReview,
} from "./connectors";

const def = (over: Record<string, unknown> = {}) => ({
  description: "stops it",
  inputSchema: { type: "object" },
  annotations: { destructiveHint: true },
  ...over,
});
const review = (live: Record<string, unknown>, appGrants = 2): ToolReview => ({
  name: "stop_runtime",
  status: "drifted",
  change: "changed",
  approved: def(),
  live: { ...def(live), sha256: "a".repeat(64) },
  appGrants,
});

describe("app write grants on re-approval (KOBE-642)", () => {
  it("counts the grants a changed schema or annotations removes; a description keeps them", () => {
    expect(appGrantsRemovedBy(review({ description: "now different" }))).toBe(0);
    expect(appGrantsRemovedBy(review({ inputSchema: { type: "object", required: ["x"] } }))).toBe(
      2,
    );
    expect(appGrantsRemovedBy(review({ annotations: { destructiveHint: false } }))).toBe(2);
    expect(appGrantsRemovedBy(review({ annotations: {} }, 0))).toBe(0);
  });
  it("words the warning and the toast", () => {
    expect(grantsWillGoText(2)).toBe("2 app write grants will be removed");
    expect(grantsWillGoText(1)).toBe("1 app write grant will be removed");
    expect(grantsClearedText(0)).toBe("");
    expect(grantsClearedText(1)).toMatch(/Removed 1 app write grant;/);
  });
});
