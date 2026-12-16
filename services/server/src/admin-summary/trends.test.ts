import { describe, expect, it } from "vitest";
import {
  canonicalTimeZone,
  localDay,
  resolveTrendTimeZone,
  sumTrends,
  toTrend,
  trendWindow,
} from "./trends.js";

describe("trend windows (KOBE-978)", () => {
  it("lists two periods of local days, today last, in the viewer's time zone", () => {
    // 2026-12-15 11:30 UTC is already the 16th in Auckland (UTC+13) and still the 15th in UTC.
    const now = new Date("2026-12-15T11:30:00Z");
    const utc = trendWindow(now, 7, "UTC");
    expect(utc.calendar).toHaveLength(14);
    expect(utc.calendar.at(-1)).toBe("2026-12-15");
    expect(utc.calendar[0]).toBe("2026-12-02");
    const akl = trendWindow(now, 7, "Pacific/Auckland");
    expect(akl.calendar.at(-1)).toBe("2026-12-16");
    const la = trendWindow(new Date("2026-12-15T05:00:00Z"), 30, "America/Los_Angeles");
    expect(la.calendar).toHaveLength(60);
    expect(la.calendar.at(-1)).toBe("2026-12-14");
  });

  it("crosses month, year and daylight saving changes one calendar day at a time", () => {
    const t = trendWindow(new Date("2026-03-30T12:00:00Z"), 30, "Europe/London");
    expect(t.calendar.at(-1)).toBe("2026-03-30");
    expect(t.calendar).toContain("2026-03-29"); // the spring-forward day
    expect(new Set(t.calendar).size).toBe(60);
    const ny = trendWindow(new Date("2027-01-02T12:00:00Z"), 7, "UTC");
    expect(ny.calendar.slice(-3)).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("zero-fills empty days and totals the previous period", () => {
    const t = trendWindow(new Date("2026-12-15T12:00:00Z"), 7, "UTC");
    const trend = toTrend(
      t,
      new Map([
        ["2026-12-15", 3],
        ["2026-12-10", 1],
        ["2026-12-08", 4], // previous period
        ["2026-12-02", 2], // previous period, first day
        ["2026-12-01", 9], // before both periods: ignored
      ]),
    );
    expect(trend.points.map((p) => p.day)).toEqual(t.calendar.slice(7));
    expect(trend.points.map((p) => p.value)).toEqual([0, 1, 0, 0, 0, 0, 3]);
    expect(trend.previous).toBe(6);
  });

  it("sums trends day by day and rounds money", () => {
    const t = trendWindow(new Date("2026-12-15T12:00:00Z"), 7, "UTC");
    const a = toTrend(t, new Map([["2026-12-15", 0.1]]));
    const b = toTrend(t, new Map([["2026-12-15", 0.2]]));
    const round = (v: number) => Math.round(v * 1e6) / 1e6;
    const sum = sumTrends(t, [a, b], round);
    expect(sum.points.at(-1)).toEqual({ day: "2026-12-15", value: 0.3 });
    expect(sumTrends(t, []).points.every((p) => p.value === 0)).toBe(true);
  });

  it("accepts IANA zones only", () => {
    expect(canonicalTimeZone("Europe/London")).toBe("Europe/London");
    expect(canonicalTimeZone("UTC")).toBe("UTC");
    expect(canonicalTimeZone("Mars/Olympus")).toBeNull();
    expect(canonicalTimeZone("UTC'; DROP TABLE runs; --")).toBeNull();
    expect(canonicalTimeZone("")).toBeNull();
    expect(localDay(new Date("2026-12-15T23:30:00Z"), "Asia/Tokyo")).toBe("2026-12-16");
  });
});

describe("a time zone the database lacks (KOBE-1009)", () => {
  it("falls back to UTC and says so", async () => {
    const asked: string[] = [];
    const knows = async (tz: string) => {
      asked.push(tz);
      return tz !== "Etc/Unknown";
    };
    expect(await resolveTrendTimeZone("Etc/Unknown", knows)).toEqual({
      timeZone: "UTC",
      fellBack: true,
    });
    expect(await resolveTrendTimeZone("Europe/London", knows)).toEqual({
      timeZone: "Europe/London",
      fellBack: false,
    });
    // UTC needs no question.
    expect(await resolveTrendTimeZone("UTC", knows)).toEqual({ timeZone: "UTC", fellBack: false });
    expect(asked).toEqual(["Etc/Unknown", "Europe/London"]);
  });

  it("keeps the zone when the database cannot answer (the tiles then fail on their own)", async () => {
    const down = async (): Promise<boolean> => {
      throw new Error("connection refused");
    };
    expect(await resolveTrendTimeZone("Asia/Tokyo", down)).toEqual({
      timeZone: "Asia/Tokyo",
      fellBack: false,
    });
  });
});
