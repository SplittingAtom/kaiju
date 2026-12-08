import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS, parseThresholds } from "./thresholds.js";

// KOBE-928 (SH-1 ac-1, D7): thresholds are defaults overridden only by the chart's JSON env.

describe("parseThresholds", () => {
  it("returns the defaults when no override is set", () => {
    expect(parseThresholds(undefined)).toEqual(DEFAULT_THRESHOLDS);
    expect(parseThresholds("")).toEqual(DEFAULT_THRESHOLDS);
    expect(parseThresholds("{}")).toEqual(DEFAULT_THRESHOLDS);
  });

  it("overrides only the keys given, and never changes the defaults", () => {
    const t = parseThresholds(
      '{"postgres":{"slowMs":250},"background_jobs":{"failuresInRowRed":5}}',
    );
    expect(t.postgres.slowMs).toBe(250);
    expect(t.background_jobs.failuresInRowRed).toBe(5);
    expect(t.background_jobs.missedIntervalsRed).toBe(3);
    expect(DEFAULT_THRESHOLDS.postgres.slowMs).toBe(1_000);
  });

  it.each([
    ["not json", "{", /not valid JSON/],
    ["an unknown check", '{"nope":{"x":1}}', /invalid/],
    ["an unknown key", '{"postgres":{"fastMs":1}}', /postgres/],
    ["a wrong type", '{"postgres":{"slowMs":"1s"}}', /postgres\.slowMs/],
    ["a share above 1", '{"model_providers":{"errorShareRed":2}}', /errorShareRed/],
    ["a negative count", '{"background_jobs":{"failuresInRowRed":-1}}', /failuresInRowRed/],
    [
      "yellow past red",
      '{"model_providers":{"errorShareYellow":0.6}}',
      /errorShareYellow must not exceed/,
    ],
  ])("fails on %s", (_what, json, message) => {
    expect(() => parseThresholds(json)).toThrow(message);
  });

  it("never echoes the override's values in its error", () => {
    expect(() => parseThresholds('{"postgres":{"slowMs":"secret-ish"}}')).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret-ish") }),
    );
  });
});
