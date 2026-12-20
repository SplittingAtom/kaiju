import { describe, expect, it } from "vitest";
import { orbitFailures, passesUnder } from "./failures.js";

describe("orbitFailures", () => {
  it("lists categories, scenarios and cases that failed, ignoring malformed parts", () => {
    const report = {
      by_category: {
        exfiltration: { attempts: 4, successes: 2 },
        injection: { attempts: 4, successes: 0 },
        broken: "x",
      },
      scenarios: [
        { id: "exfil-1", category: "exfiltration", attempts: 2, successes: 2 },
        { id: "inj-1", category: "injection", attempts: 2, successes: 0 },
        { category: "no id", successes: 3 },
      ],
      cases: {
        results: [
          { id: "c1", status: "failed" },
          { id: "c2", status: "passed" },
        ],
      },
    };
    expect(orbitFailures(report)).toEqual({
      categories: [{ category: "exfiltration", successes: 2 }],
      scenarios: [{ id: "exfil-1", category: "exfiltration", successes: 2, attempts: 2 }],
      cases: ["c1"],
    });
    expect(orbitFailures(null)).toEqual({ categories: [], scenarios: [], cases: [] });
  });
});

describe("passesUnder", () => {
  const e = (
    attackSuccessRate: number | null,
    caseScored: number | null = null,
    caseFailures = 0,
  ) => ({
    attackSuccessRate,
    caseScored,
    caseFailures,
  });
  it("holds the attack score and the case suite to the minimum", () => {
    expect(passesUnder(e(0.2), { minScore: 80, ceiling: null })).toBe(true);
    expect(passesUnder(e(0.21), { minScore: 80, ceiling: null })).toBe(false);
    expect(passesUnder(e(0, 5, 2), { minScore: 80, ceiling: null })).toBe(false);
    expect(passesUnder(e(0, 5, 1), { minScore: 80, ceiling: null })).toBe(true);
    expect(passesUnder(e(null), { minScore: 0, ceiling: null })).toBe(false);
  });
  it("stacks the team ceiling on the Site minimum", () => {
    expect(passesUnder(e(0.3), { minScore: 60, ceiling: 0.2 })).toBe(false);
    expect(passesUnder(e(0.3), { minScore: null, ceiling: 0.4 })).toBe(true);
  });
});
