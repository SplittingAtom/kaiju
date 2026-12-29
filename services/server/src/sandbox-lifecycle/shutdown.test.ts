import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSandboxLifecycle } from "./lifecycle.js";

// KOBE-1156: the hibernation job's stop must wait for a sweep in flight (the deps end the pools
// after the jobs stop) and never schedule another once stopped.
describe("hibernation loop shutdown (KOBE-1156)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("stop waits for the sweep in flight and no sweep starts after it", async () => {
    let selects = 0;
    let release!: () => void;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            selects += 1;
            return new Promise<unknown[]>((resolve) => {
              release = () => resolve([]);
            });
          },
        }),
      }),
    };
    const lifecycle = createSandboxLifecycle({
      db: db as never,
      provider: {} as never,
      idleMinutes: 15,
    });
    const stop = lifecycle.start(1_000);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(selects).toBe(1);
    let stopped = false;
    const stopping = Promise.resolve(stop()).then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    release();
    await stopping;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(selects).toBe(1);
  });
});
