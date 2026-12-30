import { metrics } from "@kaiju/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListenClient } from "../pg-listen.js";
import type { RunLifecycleHooks } from "./types.js";

// KOBE-1156: the lost-sandbox sweep must be done (and never rescheduled) before `close()` returns,
// because the deps end the database pools right after it.
const sweeps = vi.hoisted(() => ({
  calls: 0,
  release: [] as (() => void)[],
  /** Runs the next sweep reports as interrupted (each fires the run-ended hook). */
  interrupted: [] as { teamId: string; runId: string; threadId: string }[],
}));
vi.mock("./sweeper.js", () => ({
  sweepOnce: () => {
    sweeps.calls += 1;
    return new Promise((resolve) => {
      const interrupted = sweeps.interrupted;
      sweeps.interrupted = [];
      sweeps.release.push(() => resolve({ interrupted, failedTeams: [] }));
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

function wire(hooks?: RunLifecycleHooks) {
  return createSandboxWire({
    ...(hooks === undefined ? {} : { hooks }),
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
    sweeps.interrupted = [];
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

// KOBE-1175: the run-ended hook (bind the prompt entry, advance the thread's queue) is tracked:
// close() and idle() wait for it, so it never runs against pools the deps already ended.
describe("sandbox wire run-ended hooks (KOBE-1175)", () => {
  const RUN = { teamId: "t1", runId: "r1", threadId: "h1" };
  const failures = () => metrics.value("kaiju_background_failures_total", { task: "run-ended" });

  beforeEach(() => {
    vi.useFakeTimers();
    sweeps.calls = 0;
    sweeps.release = [];
    sweeps.interrupted = [RUN];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function gatedHook() {
    const seen: string[] = [];
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hooks: RunLifecycleHooks = {
      async onRunEnded(event) {
        seen.push(`start:${event.runId}:${event.status}`);
        await gate;
        seen.push(`done:${event.runId}`);
      },
    };
    return { hooks, seen, release: () => release() };
  }

  it("close() waits for a run-ended hook in flight", async () => {
    const hook = gatedHook();
    const w = wire(hook.hooks);
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    sweeps.release[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(hook.seen).toEqual(["start:r1:interrupted"]);
    let closed = false;
    const closing = w.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toBe(false);
    hook.release();
    await closing;
    expect(hook.seen).toEqual(["start:r1:interrupted", "done:r1"]);
  });

  it("close() waits for the hook of a run the sweep in flight ends", async () => {
    const hook = gatedHook();
    const w = wire(hook.hooks);
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    let closed = false;
    const closing = w.close().then(() => {
      closed = true;
    });
    sweeps.release[0]?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(hook.seen).toEqual(["start:r1:interrupted"]);
    expect(closed).toBe(false);
    hook.release();
    await closing;
    expect(hook.seen).toEqual(["start:r1:interrupted", "done:r1"]);
  });

  it("idle() resolves once every run-ended hook has settled", async () => {
    const hook = gatedHook();
    const w = wire(hook.hooks);
    await w.idle(); // nothing in flight
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    sweeps.release[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    let idle = false;
    const waiting = w.idle().then(() => {
      idle = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(idle).toBe(false);
    hook.release();
    await waiting;
    expect(hook.seen).toEqual(["start:r1:interrupted", "done:r1"]);
    await w.close();
  });

  it("a failed hook is logged and counted as task=run-ended, never thrown", async () => {
    const before = await failures();
    const w = wire({ onRunEnded: () => Promise.reject(new Error("database down")) });
    await vi.advanceTimersByTimeAsync(SWEEP_MS * 1.5);
    sweeps.release[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    await w.idle();
    expect(await failures()).toBe(before + 1);
    await w.close();
  });
});
