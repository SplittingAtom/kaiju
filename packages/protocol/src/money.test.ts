import { describe, expect, it } from "vitest";
import { roundUsd } from "./money.js";

describe("roundUsd (KOBE-1108)", () => {
  it("rounds to micro-dollars by default, as the stored cost figures always were", () => {
    expect(roundUsd(0.1234567)).toBe(0.123457);
    expect(roundUsd(1.0000004)).toBe(1);
    expect(roundUsd(0)).toBe(0);
  });

  it("rounds to a given number of decimals (estimates show four)", () => {
    expect(roundUsd(0.123456, 4)).toBe(0.1235);
    expect(roundUsd(0.00004, 4)).toBe(0);
    expect(roundUsd(12.34565, 4)).toBe(Math.round(12.34565 * 10_000) / 10_000);
  });

  it("matches the previous per-module formulas exactly", () => {
    for (const x of [0, 0.5, 0.000051, 3.14159265, 1234.567891, 1e-7]) {
      expect(roundUsd(x)).toBe(Math.round(x * 1e6) / 1e6);
      expect(roundUsd(x, 4)).toBe(Math.round(x * 10_000) / 10_000);
    }
  });
});
