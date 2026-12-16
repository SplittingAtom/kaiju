"use client";

import { useEffect, useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "../../lib/utils";

/**
 * A small trend line (KOBE-978, SP-1): an inline SVG, no chart library. One series in the theme's
 * accent, a muted baseline, a scale from the series' own minimum to maximum and a dot on the last
 * point, so it follows every theme preset and dark mode. The drawing is decorative (aria-hidden):
 * `summary` is the screen reader's version, and a tooltip gives each point's value on hover, or
 * on focus with the arrow keys (Home and End jump to the ends; Escape hides it).
 */

export interface SparklinePoint {
  readonly value: number;
  /** What the tooltip says for this point, e.g. "Mon, Dec 9: 12 runs". */
  readonly label: string;
}

export interface SparklineProps {
  readonly points: readonly SparklinePoint[];
  /** The text a screen reader reads instead of the drawing. */
  readonly summary: string;
  /** The focusable area's name, e.g. "Runs by day". */
  readonly name: string;
  readonly className?: string;
}

/** Drawing height in px; the width follows the container. */
export const SPARKLINE_HEIGHT = 28;
/** Room above and below the line so the dot and stroke are not clipped (percent of height). */
const PAD = 12;

/** Each point's position in percent of the box (x left to right, y top to bottom). */
export function sparklineCoords(values: readonly number[]): { x: number; y: number }[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  return values.map((v, i) => ({
    x: values.length === 1 ? 50 : (i / (values.length - 1)) * 100,
    // A flat series sits on the baseline; otherwise min at the bottom, max at the top.
    y: span === 0 ? 100 - PAD : 100 - PAD - ((v - min) / span) * (100 - 2 * PAD),
  }));
}

const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));

export function Sparkline({ points, summary, name, className }: SparklineProps) {
  const [active, setActive] = useState<number | null>(null);
  const tipId = useId();
  // Escape hides a tooltip shown by hover too, wherever focus is (WCAG 1.4.13).
  const open = active !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setActive(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const coords = sparklineCoords(points.map((p) => p.value));
  const last = coords.at(-1);
  const n = points.length;
  if (n === 0 || last === undefined) return <span className="sr-only">{summary}</span>;
  const shown = active === null ? null : clamp(active, n);
  const at = shown === null ? undefined : coords[shown];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = shown ?? n - 1;
    const next: Readonly<Record<string, number | null>> = {
      ArrowLeft: clamp(from - 1, n),
      ArrowRight: clamp(from + 1, n),
      Home: 0,
      End: n - 1,
      Escape: null,
    };
    if (!(e.key in next)) return;
    e.preventDefault();
    setActive(next[e.key] ?? null);
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setActive(clamp(Math.round(((e.clientX - box.left) / box.width) * (n - 1)), n));
  };

  return (
    <div
      role="group"
      aria-label={name}
      aria-describedby={shown === null ? undefined : tipId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={() => setActive((a) => a ?? n - 1)}
      onBlur={() => setActive(null)}
      onPointerMove={onPointer}
      onPointerLeave={() => setActive(null)}
      data-testid="sparkline"
      className={cn(
        "relative mt-1 rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-console-accent",
        className,
      )}
      style={{ height: SPARKLINE_HEIGHT }}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        className="block h-full w-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <line
          x1="0"
          x2="100"
          y1={100 - PAD}
          y2={100 - PAD}
          className="stroke-console-border"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {at !== undefined && (
          <line
            x1={at.x}
            x2={at.x}
            y1="0"
            y2="100"
            className="stroke-console-muted"
            strokeWidth="1"
            strokeDasharray="2 2"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <polyline
          points={coords.map((c) => `${c.x},${c.y}`).join(" ")}
          fill="none"
          className="stroke-console-accent"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {/* Dots in HTML so the stretched SVG never turns them into ellipses. */}
      <span
        aria-hidden="true"
        className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-console-accent"
        style={{ left: `${last.x}%`, top: `${last.y}%` }}
      />
      {at !== undefined && shown !== n - 1 && (
        <span
          aria-hidden="true"
          className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-console-accent bg-console-bg"
          style={{ left: `${at.x}%`, top: `${at.y}%` }}
        />
      )}
      <span className="sr-only">{summary}</span>
      {shown !== null && at !== undefined && (
        <span
          id={tipId}
          role="tooltip"
          className="pointer-events-none absolute bottom-full z-10 mb-1 -translate-x-1/2 rounded border border-console-border bg-console-panel px-1.5 py-0.5 text-xs whitespace-nowrap text-console-fg shadow-sm"
          style={{ left: `${Math.min(85, Math.max(15, at.x))}%` }}
        >
          {points[shown]?.label}
        </span>
      )}
    </div>
  );
}
