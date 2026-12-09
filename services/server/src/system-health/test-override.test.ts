import { describe, expect, it } from "vitest";
import { assertTightensOnly, testOverrideInput } from "./test-override.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "./thresholds.js";

// KOBE-951: the test-only override must name at least one threshold and may only tighten.

const helm = structuredClone(DEFAULT_THRESHOLDS) as unknown as SystemHealthThresholds;

describe("testOverrideInput", () => {
  it.each([
    ["no checks", { thresholds: {} }],
    ["a check with no keys", { thresholds: { pg_connections: {} } }],
  ])("refuses %s", (_, body) => {
    expect(testOverrideInput.safeParse(body).success).toBe(false);
  });

  it("takes a check with a key", () => {
    const ok = { thresholds: { pg_connections: { shareRed: 0.1 } }, minutes: 5 };
    expect(testOverrideInput.safeParse(ok).success).toBe(true);
  });
});

describe("assertTightensOnly (ac-4)", () => {
  it("takes thresholds moved toward red, or left as they are", () => {
    expect(() =>
      assertTightensOnly(helm, {
        pg_connections: { shareYellow: 0.0001, shareRed: 0.0001 },
        postgres: { slowMs: 1_000 },
        model_providers: { minCalls: 1 },
        // Days left: red sooner means a larger number.
        tls_expiry: { daysYellow: 400, daysRed: 300 },
      }),
    ).not.toThrow();
  });

  it.each([
    ["a share raised", { pg_connections: { shareRed: 0.99 } }, /pg_connections\.shareRed/],
    ["a time raised", { postgres: { slowMs: 60_000 } }, /postgres\.slowMs/],
    ["days left lowered", { tls_expiry: { daysRed: 1 } }, /tls_expiry\.daysRed/],
  ])("refuses %s, naming the path only", (_, override, path) => {
    let message = "";
    try {
      assertTightensOnly(helm, override);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/is invalid/);
    expect(message).toMatch(path);
    expect(message).not.toMatch(/0\.99|60000|60_000|\b1\b/);
  });
});
