import { AsyncResource } from "node:async_hooks";
import type { KaijuDb } from "@kaiju/db";
import { encodeHint, notifyRunHints } from "./notify.js";

/**
 * Run event hints sent after commit, coalesced (KOBE-979).
 *
 * A NOTIFY in a transaction takes Postgres's one global notify-queue lock at pre-commit and holds
 * it through the commit's WAL flush, so every transaction that NOTIFYs commits one after another.
 * With one NOTIFY per streamed event batch that serial flush was the ceiling under load (KOBE-966:
 * lock waits over 1 s at 30 sessions). Appends now commit without a NOTIFY (they group-commit
 * freely) and hand `{run, seq}` here once committed; this notifier sends at most one NOTIFY
 * transaction at a time per process, one payload per run with its highest seq, no more often than
 * `minIntervalMs` (the first hint after a quiet spell goes at once).
 *
 * Delivery stays at-least-once while the process lives: a failed send keeps its hints (merged
 * with newer ones) and retries with backoff. A hint lost anyway (process crash between commit and
 * send, more than `maxPendingRuns` runs pending) delays an event, never loses it: readers re-read
 * `run_events` on every (re)connect of their LISTEN and at least every `safetyReadMs`.
 */
export interface RunHintNotifier {
  /**
   * Events of `runId` up to `seq` are committed. Never throws, never blocks. False once closed:
   * the caller then sends the hint itself.
   */
  hint(runId: string, seq: number): boolean;
  readonly stats: {
    readonly pending: number;
    readonly sent: number;
    readonly failures: number;
    readonly dropped: number;
  };
  /** Sends what is pending (one attempt) and stops; later hints are refused. */
  close(): Promise<void>;
}

export interface RunHintNotifierOptions {
  /** Sends payloads in ONE transaction (`pg_notify` per payload). */
  readonly send: (payloads: readonly string[]) => Promise<void>;
  readonly log: { warn(obj: object, msg: string): void };
  /** Least time between the starts of two sends. */
  readonly minIntervalMs?: number;
  /** Most payloads per statement (a larger batch takes several, in one flush). */
  readonly maxPerSend?: number;
  /** Most runs held while sends fail; hints of further runs are dropped (and counted). */
  readonly maxPendingRuns?: number;
  /** Retry backoff after a failed send: doubles from min to max. */
  readonly retryMinMs?: number;
  readonly retryMaxMs?: number;
}

export const HINT_NOTIFIER_DEFAULTS = {
  minIntervalMs: 20,
  maxPerSend: 500,
  maxPendingRuns: 10_000,
  retryMinMs: 250,
  retryMaxMs: 5_000,
} as const;

export function createRunHintNotifier(options: RunHintNotifierOptions): RunHintNotifier {
  const opts = { ...HINT_NOTIFIER_DEFAULTS, ...options };
  let pending = new Map<string, number>();
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  let nextAt = 0;
  let consecutiveFailures = 0;
  let closed = false;
  const stats = { sent: 0, failures: 0, dropped: 0 };
  // Sends run in the notifier's own async context, never in that of the request whose hint
  // happened to start the timer chain (its log scope, audit context or write tracking).
  const scope = new AsyncResource("KaijuRunHintNotifier");

  const keep = (runId: string, seq: number): void => {
    const known = pending.get(runId);
    if (known !== undefined) {
      if (seq > known) pending.set(runId, seq);
      return;
    }
    if (pending.size >= opts.maxPendingRuns) {
      stats.dropped += 1;
      return;
    }
    pending.set(runId, seq);
  };

  const sendAll = async (batch: ReadonlyMap<string, number>): Promise<void> => {
    const payloads = [...batch].map(([runId, seq]) => encodeHint({ runId, seq }));
    for (let i = 0; i < payloads.length; i += opts.maxPerSend) {
      await opts.send(payloads.slice(i, i + opts.maxPerSend));
    }
  };

  const flush = async (): Promise<void> => {
    timer = undefined;
    if (pending.size === 0) return;
    const batch = pending;
    pending = new Map();
    nextAt = Date.now() + opts.minIntervalMs;
    try {
      await sendAll(batch);
      stats.sent += batch.size;
      consecutiveFailures = 0;
    } catch (err) {
      stats.failures += 1;
      consecutiveFailures += 1;
      // Back in, merged with anything newer (the highest seq per run wins).
      for (const [runId, seq] of batch) keep(runId, seq);
      const backoff = Math.min(
        opts.retryMaxMs,
        opts.retryMinMs * 2 ** Math.min(consecutiveFailures - 1, 16),
      );
      nextAt = Date.now() + backoff;
      opts.log.warn(
        { err, runs: batch.size, failures: consecutiveFailures, retry_ms: backoff },
        "run event hints not sent; retrying",
      );
    }
  };

  const schedule = (): void => {
    if (closed || timer || inFlight || pending.size === 0) return;
    const wait = Math.max(0, nextAt - Date.now());
    timer = setTimeout(() => {
      scope.runInAsyncScope(() => {
        inFlight = flush().finally(() => {
          inFlight = undefined;
          schedule();
        });
      });
    }, wait);
    timer.unref();
  };

  return {
    hint(runId, seq) {
      if (closed) return false;
      keep(runId, seq);
      schedule();
      return true;
    },
    get stats() {
      return { pending: pending.size, ...stats };
    },
    async close() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await inFlight;
      await flush();
    },
  };
}

/** The production sender: one statement, one transaction, `pg_notify` per payload. */
export function pgHintSender(db: KaijuDb): (payloads: readonly string[]) => Promise<void> {
  return (payloads) => notifyRunHints(db, payloads);
}
