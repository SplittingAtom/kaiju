"use client";

import type { PartTiming } from "../../lib/chat/history";
import {
  formatToolDuration,
  toolDurationMs,
  toolElapsedMs,
  type ToolClock,
} from "../../lib/chat/tool-clock";
import { useTick } from "../../lib/chat/ticker";

/**
 * A tool card's time (KOBE-871): while the call runs, its run time so far, ticking on the shared
 * clock (paused while it waits for approval, frozen when the run ended without a result); once
 * it finished, its duration. Tenths throughout (D2). The ticking text is hidden from screen
 * readers: the status label ("Running…") is what they announce.
 */
export function ToolElapsed({
  clock,
  offset,
  endedAt,
  timing,
}: {
  /** The live stream's clock of this call, if this tab saw it. */
  readonly clock: ToolClock | undefined;
  /** This browser's clock minus the server's ({@link clockOffset}). */
  readonly offset: number;
  /** Server time the run ended at without a result for this call (the counter stops). */
  readonly endedAt: number | undefined;
  /** A committed part's timing (Pi's clock), for a call this tab did not see live. */
  readonly timing: PartTiming | undefined;
}) {
  const final = clock === undefined ? undefined : toolDurationMs(clock);
  const ticking =
    clock !== undefined &&
    final === undefined &&
    clock.waitingSince === undefined &&
    endedAt === undefined;
  const now = useTick(ticking);
  if (clock !== undefined && final === undefined) {
    const serverNow = endedAt ?? now - offset;
    return (
      <span aria-hidden className="shrink-0 tabular-nums" data-kaiju-tool-elapsed="running">
        {formatToolDuration(toolElapsedMs(clock, serverNow))}
      </span>
    );
  }
  const ms =
    final ??
    (timing?.completedAt === undefined ? undefined : timing.completedAt - timing.startedAt);
  if (ms === undefined) return null;
  return (
    <span className="shrink-0 tabular-nums" data-kaiju-tool-elapsed="done">
      {formatToolDuration(ms)}
    </span>
  );
}
