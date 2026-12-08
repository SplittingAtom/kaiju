import { describe, expect, it } from "vitest";
import { SH3_CHECKS } from "./sh3.js";
import { DEFAULT_THRESHOLDS, parseThresholds } from "../thresholds.js";

// KOBE-930: SH-3's thresholds take the same Helm override and validation as SH-1's (D7).
describe("SH-3 thresholds", () => {
  it("are in force by default and overridable per key", () => {
    expect(DEFAULT_THRESHOLDS.pg_long_tx.minutesRed).toBe(30);
    const t = parseThresholds('{"pg_long_tx":{"minutesYellow":1},"tls_expiry":{"daysRed":3}}');
    expect(t.pg_long_tx).toEqual({ minutesYellow: 1, minutesRed: 30 });
    expect(t.tls_expiry).toEqual({ daysYellow: 21, daysRed: 3 });
    // SH-1's keys are still there.
    expect(t.postgres.slowMs).toBe(1_000);
  });

  it.each([
    [
      "yellow past red",
      '{"scheduler":{"overdueMinutesYellow":60}}',
      /overdueMinutesYellow must not exceed/,
    ],
    ["TLS red days above yellow days", '{"tls_expiry":{"daysRed":30}}', /daysRed must not exceed/],
    ["a share above 1", '{"pg_connections":{"shareRed":1.5}}', /shareRed/],
    ["an unknown key", '{"mail":{"failures":1}}', /mail/],
  ])("fails on %s", (_what, json, message) => {
    expect(() => parseThresholds(json)).toThrow(message);
  });

  it("each check's threshold text reads the thresholds in force", () => {
    const t = parseThresholds('{"pg_long_tx":{"minutesRed":45},"backup_age":{"hoursYellow":30}}');
    const text = Object.fromEntries(SH3_CHECKS.map((c) => [c.id, c.threshold(t)]));
    expect(text.pg_long_tx).toContain("45 min");
    expect(text.backup_age).toContain("30 h");
    for (const c of SH3_CHECKS) expect(c.threshold(DEFAULT_THRESHOLDS)).toBeTruthy();
  });
});
