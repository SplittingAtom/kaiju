import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListenClient } from "../pg-listen.js";

// KOBE-1156: the lost-sandbox sweep must be done (and never rescheduled) before `close()` returns,
// because the deps end the database pools right after it.
const sweeps = vi.hoisted(() => ({
  calls: 0,
  release: [] as (() => void)[],
}));
vi.mock("./sweeper.js", () => ({
  sweepOnce: () => {
    sweeps.calls += 1;
    return new Promise((resolve) => {
      sweeps.release.push(() => resolve({ interrupted: [], failedTeams: [] }));
    });
  },
}));

const { createSandboxWire } = await import("./wire.js");

const listen: ListenClient = {
  subscribe: () => () => undefined,
  state: "idle",
  channels: [],
  close: () => Promise.resolve(),
};

const SWEEP_MS = 1_000;

function wire() {
  return createSandboxWire({
    db: {} as never,
    databaseUrl: "postgres://unused",
    listen,
    runContext: {} as never,
    tuning: { sweepMs: SWEEP_MS },
  });
}

describe("sandbox wire shutdown (KOBE-1156)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sweeps.calls = 0;
    sweeps.release = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the sweep in flight before close() resolves", async () => {
    const w = wire();
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    expect(sweeps.calls).toBe(1);
    let closed = false;
    const closing = w.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(false);
    sweeps.release[0]?.();
    await closing;
    expect(closed).toBe(true);
  });

  it("never starts another sweep once closed", async () => {
    const w = wire();
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    expect(sweeps.calls).toBe(1);
    const closing = w.close();
    sweeps.release[0]?.();
    await closing;
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 10);
    expect(sweeps.calls).toBe(1);
  });
});
