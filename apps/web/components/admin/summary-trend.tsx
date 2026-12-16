"use client";

import { useState } from "react";
import type { TileKind } from "../../lib/admin/api/summary";
import {
  changeText,
  dayLabel,
  DEFAULT_TREND_RANGE,
  isTrendRange,
  TREND_RANGES,
  trendChange,
  trendSummary,
  trendTotal,
  type ChangeTone,
  type Trend,
  type TrendPolarity,
  type TrendRange,
} from "../../lib/admin/trend";
import { useShellPreferences } from "../../lib/shell/preferences";
import { cn } from "../../lib/utils";
import { Sparkline } from "../ui/sparkline";

/**
 * The console tiles' trend (KOBE-978): the range's total as the tile's main figure, the change
 * against the previous period (SP-3) and a sparkline of the days (SP-1); and the 7d | 30d switch
 * above the tiles (SP-2), remembered per admin in the layout preferences.
 */

interface TrendMeta {
  /** "runs in 7 days" / "run in 7 days". */
  readonly unit: { readonly one: string; readonly other: string };
  /** The sparkline's focusable area, "Runs by day". */
  readonly name: string;
  readonly format: (v: number) => string;
  readonly polarity: TrendPolarity;
}

const count = (n: number) => n.toLocaleString("en-US");
const usd = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);

/** The tiles with a series: their figure, its words, and whether a rise is bad. */
export const TREND_META: Readonly<Partial<Record<TileKind, TrendMeta>>> = {
  runs: {
    unit: { one: "run", other: "runs" },
    name: "Runs by day",
    format: count,
    polarity: "neutral",
  },
  failures: {
    unit: { one: "failed run", other: "failed runs" },
    name: "Failed runs by day",
    format: count,
    polarity: "lower_is_better",
  },
  usage: {
    unit: { one: "spent", other: "spent" },
    name: "Spend by day",
    format: usd,
    polarity: "neutral",
  },
  approvals: {
    unit: { one: "approval asked", other: "approvals asked" },
    name: "Approvals asked by day",
    format: count,
    polarity: "neutral",
  },
  provider_errors: {
    unit: { one: "provider error", other: "provider errors" },
    name: "Provider errors by day",
    format: count,
    polarity: "lower_is_better",
  },
};

const unitOf = (m: TrendMeta, v: number) => (v === 1 ? m.unit.one : m.unit.other);

/** Written out for Tailwind; `TONE_TOKEN` (lib/admin/trend.ts) names the tokens they use. */
export const TONE_CLASS: Readonly<Record<ChangeTone, string>> = {
  good: "text-status-running",
  bad: "text-status-failed",
  neutral: "text-console-muted",
};

const ARROW = { up: "▲", down: "▼" } as const;

/** "▲ 39%", "▼ 12%", "new" or "0%", coloured good or bad; the words for screen readers. */
export function ChangeBadge({ trend, polarity }: { trend: Trend; polarity: TrendPolarity }) {
  const c = trendChange(trend, polarity);
  const visible =
    c.direction === "new"
      ? "new"
      : c.direction === "flat"
        ? "0%"
        : `${ARROW[c.direction]} ${c.percent}%`;
  return (
    <span
      data-testid="trend-change"
      data-tone={c.tone}
      className={cn("text-sm whitespace-nowrap tabular-nums", TONE_CLASS[c.tone])}
    >
      <span aria-hidden="true">{visible}</span>
      <span className="sr-only">{changeText(c, trend.points.length)}</span>
    </span>
  );
}

/** The tile's main figure over the range, its change and its sparkline. */
export function TrendHeadline({ kind, trend }: { kind: TileKind; trend: Trend | undefined }) {
  const meta = TREND_META[kind];
  if (meta === undefined || trend === undefined || trend.points.length === 0) return null;
  const total = trendTotal(trend);
  const days = trend.points.length;
  return (
    <div className="mt-1" data-testid="trend-headline">
      <p className="m-0 flex flex-wrap items-baseline gap-x-2">
        <span className="text-xl font-semibold tabular-nums">{meta.format(total)}</span>
        <span className="text-sm text-console-muted">
          {unitOf(meta, total)} over {days} calendar days
        </span>
        <ChangeBadge trend={trend} polarity={meta.polarity} />
      </p>
      <Sparkline
        name={meta.name}
        summary={trendSummary(trend, {
          unit: meta.unit.other,
          format: meta.format,
          polarity: meta.polarity,
        })}
        points={trend.points.map((p) => ({
          value: p.value,
          label: `${dayLabel(p.day)}: ${meta.format(p.value)} ${unitOf(meta, p.value)}`,
        }))}
      />
    </div>
  );
}

/**
 * The sparklines' range: the admin's stored choice (7 days until they pick), remembered through
 * the shell's layout preferences; outside the shell it lasts for the page. `ready` is false while
 * the stored choice is still loading, so the page does not ask for a range it then drops.
 */
export function useTrendRange(): readonly [TrendRange, (next: TrendRange) => void, boolean] {
  const shell = useShellPreferences();
  const [chosen, setChosen] = useState<TrendRange | undefined>(undefined);
  const stored = shell?.preferences?.consoleTrendDays;
  const range = chosen ?? (isTrendRange(stored) ? stored : DEFAULT_TREND_RANGE);
  const save = shell?.save;
  const set = (next: TrendRange) => {
    setChosen(next);
    save?.({ consoleTrendDays: next });
  };
  // Known once the stored preferences are in (or failed: `{}`), or at once outside the shell.
  const ready = chosen !== undefined || shell === null || shell.preferences !== null;
  return [range, set, ready] as const;
}

/** The 7d | 30d switch above the tiles: two toggle buttons, the chosen one pressed. */
export function TrendRangeSwitch({
  value,
  onChange,
}: {
  value: TrendRange;
  onChange: (next: TrendRange) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Trend range"
      className="mb-2 inline-flex overflow-hidden rounded-md border border-console-control text-sm"
    >
      {TREND_RANGES.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => onChange(r)}
          className={cn(
            "px-2.5 py-0.5 tabular-nums focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-console-accent",
            value === r
              ? "bg-console-accent font-medium text-console-bg"
              : "bg-console-bg text-console-fg hover:bg-console-panel",
          )}
        >
          {r}d
        </button>
      ))}
    </div>
  );
}
