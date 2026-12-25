import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunHintNotifier, type RunHintNotifierOptions } from "./hint-notifier.js";

const RUN_A = "00000000-0000-4000-8000-00000000000a";
const RUN_B = "00000000-0000-4000-8000-00000000000b";

interface Sent {
  readonly at: number;
  readonly payloads: readonly string[];
}

function sender(options: { delayMs?: number; failures?: number } = {}) {
  const sent: Sent[] = [];
  let failures = options.failures ?? 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const send = async (payloads: readonly string[]) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      // eslint-disable-next-line kaiju/no-test-sleep -- a slow NOTIFY (simulated latency)
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      if (failures > 0) {
        failures -= 1;
        throw new Error("database unavailable");
      }
      sent.push({ at: Date.now(), payloads: [...payloads] });
    } finally {
      inFlight -= 1;
    }
  };
  return { sent, send, maxInFlight: () => maxInFlight };
}

const log = () => ({ warn: vi.fn() });

function notifier(
  send: RunHintNotifierOptions["send"],
  extra: Partial<RunHintNotifierOptions> = {},
) {
  return createRunHintNotifier({ send, log: log(), minIntervalMs: 20, ...extra });
}

describe("run hint notifier (KOBE-979)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the first hint after idle at once, with ids and seq only", async () => {
    const s = sender();
    const n = notifier(s.send);
    n.hint(RUN_A, 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent.map((x) => x.payloads)).toEqual([[`${RUN_A}:3`]]);
  });

  it("coalesces hints of one run to its highest seq, one payload per run", async () => {
    const s = sender();
    const n = notifier(s.send);
    n.hint(RUN_A, 3);
    n.hint(RUN_A, 7);
    n.hint(RUN_B, 2);
    n.hint(RUN_A, 5); // out of order: the highest seq wins
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent).toHaveLength(1);
    expect([...(s.sent[0]?.payloads ?? [])].sort()).toEqual([`${RUN_A}:7`, `${RUN_B}:2`].sort());
  });

  it("keeps one send in flight and spaces sends by minIntervalMs under load", async () => {
    const s = sender({ delayMs: 5 });
    const n = notifier(s.send, { minIntervalMs: 20 });
    for (let i = 1; i <= 100; i++) {
      n.hint(RUN_A, i);
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(s.maxInFlight()).toBe(1);
    // 100 appends over ~100 ms: about one send per 20 ms window, not one per append.
    expect(s.sent.length).toBeLessThanOrEqual(7);
    for (let i = 1; i < s.sent.length; i++) {
      expect((s.sent[i]?.at ?? 0) - (s.sent[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(20);
    }
    // Nothing lost: the last hint names the newest seq.
    expect(s.sent.at(-1)?.payloads).toEqual([`${RUN_A}:100`]);
  });

  it("keeps hints of a failed send and retries them, merged with newer ones", async () => {
    const s = sender({ failures: 2 });
    const logger = log();
    const n = createRunHintNotifier({ send: s.send, log: logger, minIntervalMs: 20 });
    n.hint(RUN_A, 4);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent).toEqual([]);
    n.hint(RUN_A, 2); // older than the kept one: the kept seq stays
    n.hint(RUN_B, 9);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.sent).toHaveLength(1);
    expect([...(s.sent[0]?.payloads ?? [])].sort()).toEqual([`${RUN_A}:4`, `${RUN_B}:9`].sort());
    expect(logger.warn).toHaveBeenCalled();
    expect(n.stats.failures).toBe(2);
  });

  it("backs off between retries while the database is down", async () => {
    const s = sender({ failures: 1_000 });
    const n = notifier(s.send);
    n.hint(RUN_A, 1);
    await vi.advanceTimersByTimeAsync(2_000);
    // Exponential backoff from 250 ms: a handful of attempts, not one per 20 ms.
    expect(n.stats.failures).toBeLessThanOrEqual(5);
    expect(n.stats.failures).toBeGreaterThanOrEqual(2);
  });

  it("bounds pending hints by run count and counts the dropped ones", async () => {
    const s = sender({ failures: 1_000 });
    const logger = log();
    const n = createRunHintNotifier({ send: s.send, log: logger, maxPendingRuns: 3 });
    for (let i = 0; i < 5; i++) n.hint(`00000000-0000-4000-8000-00000000000${i}`, 1);
    expect(n.stats.pending).toBe(3);
    expect(n.stats.dropped).toBe(2);
    n.hint("00000000-0000-4000-8000-000000000001", 2); // a known run still updates
    expect(n.stats.pending).toBe(3);
  });

  it("splits a large batch into several statements", async () => {
    const s = sender();
    const n = notifier(s.send, { maxPerSend: 2 });
    for (let i = 0; i < 5; i++) n.hint(`00000000-0000-4000-8000-00000000000${i}`, 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent.map((x) => x.payloads.length)).toEqual([2, 2, 1]);
  });

  it("flushes pending hints on close and ignores later ones", async () => {
    const s = sender({ delayMs: 5 });
    const n = notifier(s.send, { minIntervalMs: 1_000 });
    n.hint(RUN_A, 1);
    await vi.advanceTimersByTimeAsync(1); // first send in flight
    n.hint(RUN_A, 2); // waits for the window
    const closed = n.close();
    await vi.advanceTimersByTimeAsync(20);
    await closed;
    expect(s.sent.map((x) => x.payloads)).toEqual([[`${RUN_A}:1`], [`${RUN_A}:2`]]);
    expect(n.hint(RUN_B, 1)).toBe(false); // refused: the caller sends it itself
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.sent).toHaveLength(2);
  });

  it("accepts hints while open", () => {
    const n = notifier(sender().send);
    expect(n.hint(RUN_A, 1)).toBe(true);
  });

  it("sends and logs outside the async context of the caller that scheduled the send", async () => {
    vi.useRealTimers(); // fake timers do not carry async context
    const als = new AsyncLocalStorage<string>();
    const stores: (string | undefined)[] = [];
    const logger = { warn: vi.fn(() => stores.push(als.getStore())) };
    let fail = true;
    const n = createRunHintNotifier({
      log: logger,
      minIntervalMs: 5,
      retryMinMs: 10,
      send: async () => {
        stores.push(als.getStore());
        if (fail) {
          fail = false;
          throw new Error("standby");
        }
      },
    });
    als.run("request-1", () => n.hint(RUN_A, 1));
    await vi.waitFor(() => expect(stores).toHaveLength(3));
    expect(stores).toEqual([undefined, undefined, undefined]); // send, warn, retried send
  });
});
