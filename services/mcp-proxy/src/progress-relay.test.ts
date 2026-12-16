import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOOL_PROGRESS_MESSAGE_MAX } from "@kaiju/protocol";
import {
  progressReportOf,
  startProgressRelay,
  type ProgressAnswer,
  type ProgressReport,
} from "./progress-relay.js";

/** KOBE-985: the rate-limited, latest-wins progress relay and its run checks. */
describe("progressReportOf", () => {
  it("keeps progress, a positive total and a cleaned message", () => {
    expect(progressReportOf({ progress: 2, total: 5, message: " step\u0007 two\n " })).toEqual({
      progress: 2,
      total: 5,
      message: "step  two",
    });
    expect(progressReportOf({ progress: 0 })).toEqual({ progress: 0 });
  });

  it("drops what is not a usable report", () => {
    expect(progressReportOf({})).toBeUndefined();
    expect(progressReportOf({ progress: "3" })).toBeUndefined();
    expect(progressReportOf({ progress: -1 })).toBeUndefined();
    expect(progressReportOf({ progress: Number.NaN })).toBeUndefined();
    expect(progressReportOf({ progress: 1, total: 0, message: 7 })).toEqual({ progress: 1 });
    const long = progressReportOf({ progress: 1, message: "x".repeat(5000) });
    expect(long?.message).toHaveLength(TOOL_PROGRESS_MESSAGE_MAX);
  });
});

describe("startProgressRelay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function relayWith(answer: () => ProgressAnswer | Promise<ProgressAnswer>) {
    const sent: (ProgressReport | undefined)[] = [];
    const ended = vi.fn();
    const relay = startProgressRelay({
      report: (update) => {
        sent.push(update);
        return Promise.resolve(answer());
      },
      onEnded: ended,
      minIntervalMs: 500,
      checkEveryMs: 5_000,
    });
    return { relay, sent, ended };
  }

  it("sends at most one report per interval, the latest", async () => {
    const { relay, sent } = relayWith(() => "active");
    relay.push({ progress: 1 });
    relay.push({ progress: 2 });
    await vi.advanceTimersByTimeAsync(499);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([{ progress: 2 }]);
    relay.push({ progress: 3 });
    relay.push({ progress: 4, total: 4 });
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([{ progress: 2 }, { progress: 4, total: 4 }]);
    relay.stop();
  });

  it("checks the run while no progress comes, and cancels once it ended", async () => {
    let answer: ProgressAnswer = "active";
    const { relay, sent, ended } = relayWith(() => answer);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toEqual([undefined]);
    answer = "ended";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toEqual([undefined, undefined]);
    expect(ended).toHaveBeenCalledTimes(1);
    relay.push({ progress: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(2);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("keeps one report in flight and ignores an unavailable server", async () => {
    let release: (a: ProgressAnswer) => void = () => undefined;
    const { relay, sent, ended } = relayWith(
      () => new Promise<ProgressAnswer>((r) => (release = r)),
    );
    relay.push({ progress: 1 });
    await vi.advanceTimersByTimeAsync(500);
    relay.push({ progress: 2 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual([{ progress: 1 }]);
    release("unavailable");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ progress: 1 }, { progress: 2 }]);
    expect(ended).not.toHaveBeenCalled();
    relay.stop();
  });

  it("sends nothing after stop", async () => {
    const { relay, sent } = relayWith(() => "active");
    relay.push({ progress: 1 });
    relay.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toEqual([]);
  });
});
