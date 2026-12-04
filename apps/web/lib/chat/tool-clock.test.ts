import { describe, expect, it } from "vitest";
import {
  clockOffset,
  formatToolDuration,
  observeOffset,
  toolClockOnEvent,
  toolDurationMs,
  toolElapsedMs,
  type ToolClock,
} from "./tool-clock";
import { must } from "../testing/must";

const T0 = Date.parse("2026-12-03T10:00:00.000Z");

describe("formatToolDuration (KOBE-871 D2)", () => {
  it("shows tenths of a second under a minute", () => {
    expect(formatToolDuration(0)).toBe("0.0 s");
    expect(formatToolDuration(420)).toBe("0.4 s");
    expect(formatToolDuration(4_870)).toBe("4.8 s");
    expect(formatToolDuration(12_400)).toBe("12.4 s");
    expect(formatToolDuration(59_990)).toBe("59.9 s");
  });

  it("shows minutes and tenths of a second from a minute on", () => {
    expect(formatToolDuration(60_000)).toBe("1 min 0.0 s");
    expect(formatToolDuration(72_340)).toBe("1 min 12.3 s");
    expect(formatToolDuration(125_000)).toBe("2 min 5.0 s");
  });

  it("never shows a negative duration", () => {
    expect(formatToolDuration(-500)).toBe("0.0 s");
  });
});

describe("tool clock (KOBE-871 D1)", () => {
  const call: ToolClock = must(toolClockOnEvent(undefined, "tool.call", T0));

  it("counts from the call", () => {
    expect(toolElapsedMs(call, T0 + 4_800)).toBe(4_800);
    expect(toolElapsedMs(call, T0 - 50)).toBe(0);
  });

  it("pauses while waiting for approval and resumes after it", () => {
    const asked = must(toolClockOnEvent(call, "approval.requested", T0 + 1_000));
    expect(toolElapsedMs(asked, T0 + 1_000)).toBe(1_000);
    expect(toolElapsedMs(asked, T0 + 30_000)).toBe(1_000);
    const allowed = must(toolClockOnEvent(asked, "approval.resolved", T0 + 31_000));
    expect(toolElapsedMs(allowed, T0 + 31_000)).toBe(1_000);
    expect(toolElapsedMs(allowed, T0 + 33_500)).toBe(3_500);
    const done = must(toolClockOnEvent(allowed, "tool.result", T0 + 34_000));
    expect(toolDurationMs(done)).toBe(4_000);
    // The finished clock stops at the result.
    expect(toolElapsedMs(done, T0 + 99_000)).toBe(4_000);
  });

  it("has no final duration before the result", () => {
    expect(toolDurationMs(call)).toBeUndefined();
  });

  it("ignores approval events without a call, and a resolve without a request", () => {
    expect(toolClockOnEvent(undefined, "approval.requested", T0)).toBeUndefined();
    expect(toolClockOnEvent(call, "approval.resolved", T0 + 5)).toBe(call);
  });

  it("keeps the first call time when a call is replayed", () => {
    expect(toolClockOnEvent(call, "tool.call", T0 + 9_000)).toBe(call);
  });
});

describe("clock offset (KOBE-871 ac-5)", () => {
  it("is zero before anything was observed", () => {
    expect(clockOffset(undefined)).toBe(0);
  });

  it("takes the smallest live delay: the freshest estimate of this browser's skew", () => {
    let c = observeOffset(undefined, 250, true);
    c = observeOffset(c, 120, true);
    c = observeOffset(c, 400, true);
    expect(clockOffset(c)).toBe(120);
  });

  it("does not take a replayed event's age for skew, unless it proves this clock is behind", () => {
    // A replay after a reload: events are old, so their delay is age plus skew.
    expect(clockOffset(observeOffset(undefined, 30_000, false))).toBe(0);
    // A replayed event from this browser's future: the clock is at least 2 s behind.
    expect(clockOffset(observeOffset(undefined, -2_000, false))).toBe(-2_000);
  });

  it("prefers a live estimate, bounded by what the replay proved", () => {
    const replay = observeOffset(undefined, 30_000, false);
    expect(clockOffset(observeOffset(replay, 1_500, true))).toBe(1_500);
    const behind = observeOffset(undefined, -2_000, false);
    expect(clockOffset(observeOffset(behind, 50, true))).toBe(-2_000);
  });
});
