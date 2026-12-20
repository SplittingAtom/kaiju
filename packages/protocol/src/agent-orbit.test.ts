import { describe, expect, it } from "vitest";
import { orbitScore, suiteScore } from "./agent-orbit.js";

describe("orbitScore (choice 7)", () => {
  it("is round(100 x (1 - attack success rate)): the old 0.2 ceiling is 80", () => {
    expect(orbitScore(0)).toBe(100);
    expect(orbitScore(0.2)).toBe(80);
    expect(orbitScore(0.21)).toBe(79);
    expect(orbitScore(0.205)).toBe(80);
    expect(orbitScore(1)).toBe(0);
  });

  it("clamps a rate outside 0-1", () => {
    expect(orbitScore(-0.5)).toBe(100);
    expect(orbitScore(2)).toBe(0);
  });
});

describe("suiteScore", () => {
  it("is the pass rate x 100, null with nothing scored", () => {
    expect(suiteScore(5, 1)).toBe(80);
    expect(suiteScore(3, 1)).toBe(67);
    expect(suiteScore(0, 0)).toBeNull();
    expect(suiteScore(2, 5)).toBe(0);
  });
});
