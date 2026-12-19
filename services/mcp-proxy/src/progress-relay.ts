import { TOOL_PROGRESS_MESSAGE_MAX } from "@kaiju/protocol";

/**
 * KOBE-985 (MCP-3): relays a running connector call's `notifications/progress` to the server
 * (which puts them on the run's event stream as `tool.progress`) and asks the server, while the
 * call runs, whether its run is still going: the server answers `ended` once the run was stopped,
 * cancelled or ended, and the call is then cancelled upstream (`onEnded`).
 *
 * Rate-limited, latest wins: at most one report per `minIntervalMs` and one in flight; progress
 * that arrives in between replaces the waiting one. With no progress for `checkEveryMs`, a bare
 * check (no progress) goes instead. Upstream values are untrusted: a report needs a finite,
 * non-negative `progress`; `total` is kept only when finite and positive; `message` only as
 * text, without control characters, cut to the event's bound.
 */
export interface ProgressReport {
  readonly progress: number;
  readonly total?: number;
  readonly message?: string;
}

/** What the server said: the run goes on, it ended, or it could not be asked (ignored). */
export type ProgressAnswer = "active" | "ended" | "unavailable";

export interface ProgressRelayOptions {
  /** One report; `undefined` = only ask whether the run is still going. Never throws. */
  readonly report: (update: ProgressReport | undefined) => Promise<ProgressAnswer>;
  /** The server said the run ended: cancel the call. Called at most once. */
  readonly onEnded: () => void;
  readonly minIntervalMs?: number;
  readonly checkEveryMs?: number;
}

export interface ProgressRelay {
  /** One `notifications/progress` params object from the upstream. */
  push(raw: Readonly<Record<string, unknown>>): void;
  /** The call ended: no more reports. */
  stop(): void;
}

export const PROGRESS_MIN_INTERVAL_MS = 500;
export const PROGRESS_CHECK_EVERY_MS = 5_000;

// Control characters (C0, DEL, C1) never reach the card.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

/** The upstream's params as a report, or undefined when it is not a usable one. */
export function progressReportOf(
  raw: Readonly<Record<string, unknown>>,
): ProgressReport | undefined {
  const { progress, total, message } = raw;
  if (typeof progress !== "number" || !Number.isFinite(progress) || progress < 0) return undefined;
  const text =
    typeof message === "string"
      ? message.replace(CONTROL, " ").trim().slice(0, TOOL_PROGRESS_MESSAGE_MAX)
      : "";
  return {
    progress,
    ...(typeof total === "number" && Number.isFinite(total) && total > 0 ? { total } : {}),
    ...(text === "" ? {} : { message: text }),
  };
}

export function startProgressRelay(options: ProgressRelayOptions): ProgressRelay {
  const minInterval = options.minIntervalMs ?? PROGRESS_MIN_INTERVAL_MS;
  const checkEvery = options.checkEveryMs ?? PROGRESS_CHECK_EVERY_MS;
  let stopped = false;
  let inFlight = false;
  let pending: ProgressReport | undefined;
  let lastSent = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = (update: ProgressReport | undefined): void => {
    inFlight = true;
    lastSent = Date.now();
    void options
      .report(update)
      .catch((): ProgressAnswer => "unavailable")
      .then((answer) => {
        inFlight = false;
        if (stopped) return;
        if (answer === "ended") {
          relay.stop();
          options.onEnded();
          return;
        }
        schedule();
      });
  };

  /** Arms the one timer: the waiting progress when its turn comes, else the next check. */
  const schedule = (): void => {
    if (stopped || inFlight) return;
    if (timer !== undefined) clearTimeout(timer);
    const wait = pending === undefined ? checkEvery : minInterval;
    const delay = Math.max(0, lastSent + wait - Date.now());
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped || inFlight) return;
      const update = pending;
      pending = undefined;
      send(update);
    }, delay);
    timer.unref?.();
  };

  const relay: ProgressRelay = {
    push(raw) {
      if (stopped) return;
      const report = progressReportOf(raw);
      if (report === undefined) return;
      pending = report;
      schedule();
    },
    stop() {
      stopped = true;
      pending = undefined;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
  // The first check comes `checkEvery` after the call started.
  lastSent = Date.now();
  schedule();
  return relay;
}
