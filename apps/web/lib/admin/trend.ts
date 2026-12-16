/**
 * Words for the console tiles' daily series (KOBE-978, SP-1..SP-3): the change against the
 * previous period, the per-day labels and the screen reader summary that stands in for the
 * (decorative) sparkline.
 */

export interface TrendPoint {
  /** The local calendar day, YYYY-MM-DD. */
  readonly day: string;
  readonly value: number;
}

export interface Trend {
  readonly points: readonly TrendPoint[];
  /** The total of the period of the same length before `points`. */
  readonly previous: number;
}

/** The ranges the switch above the tiles offers; 7 days by default (SP-2). */
export const TREND_RANGES = [7, 30] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const DEFAULT_TREND_RANGE: TrendRange = 7;

export const isTrendRange = (v: unknown): v is TrendRange => TREND_RANGES.includes(v as TrendRange);

/** Whether a rise is bad (failures, provider errors) or neither (runs, spend: SP-3). */
export type TrendPolarity = "neutral" | "lower_is_better";

export type ChangeTone = "good" | "bad" | "neutral";

/**
 * The theme token each tone's text uses (KOBE-1009). Fixed per scheme, so every preset must keep
 * them readable on the console surfaces (4.5:1): `lib/theme/presets.test.ts` pins that.
 */
export const TONE_TOKEN: Readonly<Record<ChangeTone, string>> = {
  good: "--kaiju-status-running",
  bad: "--kaiju-status-failed",
  neutral: "--kaiju-console-muted",
};

export interface TrendChange {
  readonly direction: "up" | "down" | "flat" | "new";
  /** Whole percent, never negative; null for "new" and "flat". */
  readonly percent: number | null;
  readonly tone: ChangeTone;
}

export const trendTotal = (t: Trend): number => t.points.reduce((a, p) => a + p.value, 0);

/** The current period against the previous one; a previous 0 reads "new", never infinity. */
export function trendChange(t: Trend, polarity: TrendPolarity): TrendChange {
  const current = trendTotal(t);
  if (t.previous === 0) {
    return current === 0
      ? { direction: "flat", percent: null, tone: "neutral" }
      : { direction: "new", percent: null, tone: polarity === "neutral" ? "neutral" : "bad" };
  }
  const percent = Math.round((Math.abs(current - t.previous) / t.previous) * 100);
  if (percent === 0) return { direction: "flat", percent: null, tone: "neutral" };
  const direction = current > t.previous ? "up" : "down";
  if (polarity === "neutral") return { direction, percent, tone: "neutral" };
  return { direction, percent, tone: direction === "down" ? "good" : "bad" };
}

/** "up 39% on the previous 7 days"; "new: none in the previous 7 days"; "no change …". */
export function changeText(c: TrendChange, days: number): string {
  const period = `the previous ${days} days`;
  switch (c.direction) {
    case "new":
      return `new: none in ${period}`;
    case "flat":
      return `no change on ${period}`;
    default:
      return `${c.direction} ${c.percent}% on ${period}`;
  }
}

/** "Mon, Dec 9" for a YYYY-MM-DD calendar day (no time zone shift: it already is local). */
export function dayLabel(day: string): string {
  const at = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  return at.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The screen reader's version of a tile's sparkline: "7-day trend: 12, 9, 15, 20, 18, 22, 25
 * runs; up 39% on the previous 7 days."
 */
export function trendSummary(
  t: Trend,
  {
    unit,
    format,
    polarity,
  }: {
    readonly unit: string;
    readonly format: (v: number) => string;
    readonly polarity: TrendPolarity;
  },
): string {
  const days = t.points.length;
  const values = t.points.map((p) => format(p.value)).join(", ");
  return `${days}-day trend: ${values} ${unit}; ${changeText(trendChange(t, polarity), days)}.`;
}
