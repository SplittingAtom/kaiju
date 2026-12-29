import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startJitteredLoop, startPassInterval } from "./loops.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("startJitteredLoop (KOBE-1156)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs a pass about every interval, one at a time", async () => {
    const pass = vi.fn(() => Promise.resolve());
    const stop = startJitteredLoop(1_000, pass, () => undefined);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pass.mock.calls.length).toBeGreaterThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pass.mock.calls.length).toBeGreaterThanOrEqual(10);
    await stop();
  });

  it("stop waits for the pass in flight and never schedules another", async () => {
    const d = deferred();
    const pass = vi.fn(() => d.promise);
    const stop = startJitteredLoop(1_000, pass, () => undefined);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pass).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    d.resolve();
    await stopping;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("reports a failed pass and keeps going; stop still resolves", async () => {
    const onError = vi.fn();
    const pass = vi.fn(() => Promise.reject(new Error("boom")));
    const stop = startJitteredLoop(1_000, pass, onError);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onError).toHaveBeenCalled();
    expect(pass.mock.calls.length).toBeGreaterThanOrEqual(2);
    await expect(stop()).resolves.toBeUndefined();
  });

  it("stop before the first pass resolves at once", async () => {
    const pass = vi.fn(() => Promise.resolve());
    await startJitteredLoop(1_000, pass, () => undefined)();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pass).not.toHaveBeenCalled();
  });
});

describe("startPassInterval (KOBE-1156)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs now when asked, then every interval, skipping ticks while a pass runs", async () => {
    let d = deferred();
    const pass = vi.fn(() => d.promise);
    const stop = startPassInterval(1_000, pass, { now: true });
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pass).toHaveBeenCalledTimes(1);
    d.resolve();
    d = deferred();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pass).toHaveBeenCalledTimes(2);
    d.resolve();
    await stop();
  });

  it("stop waits for the pass in flight and runs no more", async () => {
    const d = deferred();
    const pass = vi.fn(() => d.promise);
    const stop = startPassInterval(1_000, pass);
    expect(pass).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pass).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    d.resolve();
    await stopping;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("an interval of 0 runs only the first pass", async () => {
    const pass = vi.fn(() => Promise.resolve());
    const stop = startPassInterval(0, pass, { now: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pass).toHaveBeenCalledTimes(1);
    await stop();
  });

  it("a rejected pass does not reject stop", async () => {
    const pass = vi.fn(() => Promise.reject(new Error("boom")));
    const stop = startPassInterval(1_000, pass, { now: true });
    await expect(stop()).resolves.toBeUndefined();
  });
});
