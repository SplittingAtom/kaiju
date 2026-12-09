/**
 * A tool call's own run time (KOBE-871): the live counter on a running tool card and its final
 * duration. Pure and immutable.
 *
 * Everything is kept in the server's clock (the event envelopes' `ts`), so the final duration
 * (result minus call, minus any approval wait: decision D1) and the live counter agree. The live
 * counter reads the server's "now" as this browser's clock minus {@link clockOffset}.
 */

/** One tool call's clock, in server milliseconds. */
export interface ToolClock {
  /** `tool.call`, or an `approval.requested` that came before it (KOBE-954). */
  readonly callAt: number;
  /** Approval waits already over (approval.requested → approval.resolved). */
  readonly waitedMs: number;
  /** Set while the call waits for approval: the counter is paused from here. */
  readonly waitingSince?: number | undefined;
  /** `tool.result`: the counter stops here. */
  readonly resultAt?: number | undefined;
}

/** The events that move a tool clock. */
export type ToolClockEvent =
  "tool.call" | "approval.requested" | "approval.resolved" | "tool.result";

/** The clock after `type` at server time `at`; unchanged (same object) when it does not apply. */
export function toolClockOnEvent(
  clock: ToolClock | undefined,
  type: ToolClockEvent,
  at: number,
): ToolClock | undefined {
  if (type === "tool.call") return clock ?? { callAt: at, waitedMs: 0 };
  // The policy check that asks can overtake its call's queued Pi events (KOBE-953), so the
  // request may come first: the call was running by then, so the clock starts there, waiting.
  if (clock === undefined && type === "approval.requested") {
    return { callAt: at, waitedMs: 0, waitingSince: at };
  }
  if (clock === undefined) return undefined;
  switch (type) {
    case "approval.requested":
      return clock.waitingSince === undefined ? { ...clock, waitingSince: at } : clock;
    case "approval.resolved":
      if (clock.waitingSince === undefined) return clock;
      return {
        ...clock,
        waitedMs: clock.waitedMs + Math.max(0, at - clock.waitingSince),
        waitingSince: undefined,
      };
    case "tool.result": {
      // A result while still "waiting" (expired, cancelled) ends the wait too.
      const waited = clock.waitingSince === undefined ? 0 : Math.max(0, at - clock.waitingSince);
      return {
        ...clock,
        waitedMs: clock.waitedMs + waited,
        waitingSince: undefined,
        resultAt: clock.resultAt ?? at,
      };
    }
  }
}

/** Run time so far at server time `now`: paused while waiting, stopped at the result. */
export function toolElapsedMs(clock: ToolClock, now: number): number {
  const end = clock.resultAt ?? clock.waitingSince ?? now;
  return Math.max(0, end - clock.callAt - clock.waitedMs);
}

/** The final run time (approval wait excluded), once the result is in. */
export function toolDurationMs(clock: ToolClock): number | undefined {
  return clock.resultAt === undefined ? undefined : toolElapsedMs(clock, clock.resultAt);
}

/**
 * What a run's events say about this browser's clock against the server's: each event's
 * receipt time minus its `ts` is the skew plus how old the event was. Live events are fresh, so
 * their smallest delay is the skew; replayed ones (after a reload) only bound it from above.
 */
export interface RunClock {
  readonly live?: number | undefined;
  readonly replay?: number | undefined;
}

export function observeOffset(
  clock: RunClock | undefined,
  delayMs: number,
  live: boolean,
): RunClock {
  const c = clock ?? {};
  if (!Number.isFinite(delayMs)) return c;
  return live
    ? { ...c, live: Math.min(c.live ?? delayMs, delayMs) }
    : { ...c, replay: Math.min(c.replay ?? delayMs, delayMs) };
}

/**
 * This browser's clock minus the server's. Without a live event the skew is taken as zero unless
 * a replayed event came from this browser's future (the clock is behind by at least that much).
 */
export function clockOffset(clock: RunClock | undefined): number {
  const replay = clock?.replay;
  const live = clock?.live;
  if (live !== undefined) return replay === undefined ? live : Math.min(live, replay);
  return replay === undefined ? 0 : Math.min(0, replay);
}

/** `4.8 s`, `12.4 s`, `1 min 12.3 s`: tenths, cut not rounded, so the counter never runs ahead. */
export function formatToolDuration(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = `${((tenths % 600) / 10).toFixed(1)} s`;
  return minutes === 0 ? seconds : `${minutes} min ${seconds}`;
}
