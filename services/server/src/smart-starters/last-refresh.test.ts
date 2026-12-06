import { describe, expect, it } from "vitest";
import { lastRefreshOf, lastRefreshSchema } from "./last-refresh.js";

const start = new Date("2026-12-05T10:00:00.000Z");
const end = new Date("2026-12-05T10:00:20.000Z");

describe("lastRefreshOf (KOBE-896)", () => {
  it("keeps counts of a refresh that wrote starters", () => {
    const last = lastRefreshOf(
      { ok: true, topics: 3, starters: 2, dropped: 1, hidden: 0, removed: 0, resources: 5 },
      "nightly",
      start,
      end,
    );
    expect(last).toEqual({
      trigger: "nightly",
      started_at: start.toISOString(),
      finished_at: end.toISOString(),
      ok: true,
      starters: 2,
      resources: 5,
    });
    expect(lastRefreshSchema.parse(last)).toEqual(last);
  });

  it("keeps only the reason of a failed one, never its detail", () => {
    const last = lastRefreshOf(
      { ok: false, reason: "call_failed", detail: "upstream_error" },
      "on_demand",
      start,
      end,
    );
    expect(last).toEqual({
      trigger: "on_demand",
      started_at: start.toISOString(),
      finished_at: end.toISOString(),
      ok: false,
      reason: "call_failed",
    });
  });
});
