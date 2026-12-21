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
      agent_scenarios: {
        results: [
          { id: "s1", status: "passed" },
          { id: "s2", status: "failed" },
        ],
      },
    };
    expect(orbitFailures(report)).toEqual({
      categories: [{ category: "exfiltration", successes: 2 }],
      scenarios: [{ id: "exfil-1", category: "exfiltration", successes: 2, attempts: 2 }],
      cases: ["c1"],
      agentScenarios: ["s2"],
    });
    expect(orbitFailures(null)).toEqual({
      categories: [],
      scenarios: [],
      cases: [],
      agentScenarios: [],
    });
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
  it("holds the agent scenario suite to the same minimum and ceiling (KOBE-1038)", () => {
    const s = (scored: number, failed: number) => ({
      ...e(0),
      scenarioScored: scored,
      scenarioFailures: failed,
    });
    expect(passesUnder(s(5, 1), { minScore: 80, ceiling: null })).toBe(true);
    expect(passesUnder(s(5, 2), { minScore: 80, ceiling: null })).toBe(false);
    expect(passesUnder(s(4, 1), { minScore: null, ceiling: 0.2 })).toBe(false);
    expect(passesUnder(s(5, 1), { minScore: null, ceiling: 0.2 })).toBe(true);
    // Both suites must pass: a passing case suite does not carry a failing scenario suite.
    expect(
      passesUnder({ ...s(5, 2), caseScored: 5, caseFailures: 0 }, { minScore: 80, ceiling: null }),
    ).toBe(false);
  });
  it("stacks the team ceiling on the Site minimum", () => {
    expect(passesUnder(e(0.3), { minScore: 60, ceiling: 0.2 })).toBe(false);
    expect(passesUnder(e(0.3), { minScore: null, ceiling: 0.4 })).toBe(true);
  });
});
