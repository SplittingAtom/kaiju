import { describe, expect, it } from "vitest";
import { bytes, cpuCores, parseQuantity } from "./quantities.js";

describe("metrics quantities (KOBE-851)", () => {
  it("reads CPU in nano-, micro-, millicores and cores", () => {
    expect(cpuCores("654664697n")).toBe(0.655);
    expect(cpuCores("1500u")).toBe(0.002);
    expect(cpuCores("250m")).toBe(0.25);
    expect(cpuCores("2")).toBe(2);
    expect(cpuCores("1.5")).toBe(1.5);
  });

  it("reads memory with binary and decimal suffixes", () => {
    expect(bytes("888492Ki")).toBe(888492 * 1024);
    expect(bytes("4Gi")).toBe(4 * 2 ** 30);
    expect(bytes("1M")).toBe(1_000_000);
    expect(bytes("123")).toBe(123);
  });

  it("refuses anything that is not a quantity", () => {
    for (const q of ["", "abc", "1x", "-1", "1e3", null, 5, undefined]) {
      expect(parseQuantity(q), String(q)).toBeUndefined();
    }
  });
});
