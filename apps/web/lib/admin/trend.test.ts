import { describe, expect, it } from "vitest";
import { changeText, dayLabel, isTrendRange, trendChange, trendSummary, type Trend } from "./trend";

// KOBE-978 (SP-3): the change against the previous period and the screen reader summary.

const trend = (values: number[], previous: number): Trend => ({
  points: values.map((value, i) => ({ day: `2026-12-${String(9 + i).padStart(2, "0")}`, value })),
  previous,
});

describe("trendChange", () => {
  it("colours fewer failures good and more bad; runs and spend stay neutral", () => {
    expect(trendChange(trend([1, 1], 4), "lower_is_better")).toEqual({
      direction: "down",
      percent: 50,
      tone: "good",
    });
    expect(trendChange(trend([3, 3], 4), "lower_is_better")).toEqual({
      direction: "up",
      percent: 50,
      tone: "bad",
    });
    expect(trendChange(trend([3, 3], 4), "neutral").tone).toBe("neutral");
    expect(trendChange(trend([1, 1], 4), "neutral").tone).toBe("neutral");
  });

  it('reads "new" after a previous period of 0, never infinity; nothing at all is flat', () => {
    expect(trendChange(trend([0, 2], 0), "neutral")).toEqual({
      direction: "new",
      percent: null,
      tone: "neutral",
    });
    expect(trendChange(trend([0, 2], 0), "lower_is_better").tone).toBe("bad");
    expect(trendChange(trend([0, 0], 0), "lower_is_better").direction).toBe("flat");
    expect(trendChange(trend([2, 2], 4), "neutral").direction).toBe("flat");
    // Under half a percent rounds to no change.
    expect(trendChange(trend([1001], 1000), "neutral").direction).toBe("flat");
  });
});

describe("words", () => {
  it("summarises the days and the change for screen readers", () => {
    const t = trend([12, 9, 15, 20, 18, 22, 25], 87);
    expect(trendSummary(t, { unit: "runs", format: String, polarity: "neutral" })).toBe(
      "7-day trend: 12, 9, 15, 20, 18, 22, 25 runs; up 39% on the previous 7 days.",
    );
    expect(changeText({ direction: "new", percent: null, tone: "neutral" }, 30)).toBe(
      "new: none in the previous 30 days",
    );
    expect(changeText({ direction: "flat", percent: null, tone: "neutral" }, 7)).toBe(
      "no change on the previous 7 days",
    );
  });

  it("labels calendar days without shifting them by the browser's zone", () => {
    expect(dayLabel("2026-12-09")).toBe("Wed, Dec 9");
    expect(dayLabel("nonsense")).toBe("nonsense");
    expect(isTrendRange(30)).toBe(true);
    expect(isTrendRange(14)).toBe(false);
  });
});
