// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toolClockOnEvent, type ToolClock } from "../../lib/chat/tool-clock";
import { tickerRunning } from "../../lib/chat/ticker";
import { must } from "../../lib/testing/must";
import { ToolElapsed } from "./tool-elapsed";

const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const called = (at = T0): ToolClock => must(toolClockOnEvent(undefined, "tool.call", at));

function reducedMotion(on: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({ matches: on && query.includes("reduce") }) as MediaQueryList,
  );
}

const shown = (container: HTMLElement) =>
  container.querySelector("[data-kaiju-tool-elapsed]")?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(T0);
  reducedMotion(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ToolElapsed (KOBE-871)", () => {
  it("counts up in tenths every 100 ms from the call, hidden from screen readers (ac-1, ac-4)", () => {
    const { container } = render(
      <ToolElapsed clock={called()} offset={0} endedAt={undefined} timing={undefined} />,
    );
    expect(shown(container)).toBe("0.0 s");
    act(() => vi.advanceTimersByTime(100));
    expect(shown(container)).toBe("0.1 s");
    act(() => vi.advanceTimersByTime(4_700));
    expect(shown(container)).toBe("4.8 s");
    const span = container.querySelector("[data-kaiju-tool-elapsed]");
    expect(span?.getAttribute("aria-hidden")).toBe("true");
    expect(span?.className).toMatch(/tabular-nums/);
  });

  it("resumes a reloaded call from its start, corrected for clock skew (ac-5)", () => {
    // The browser's clock is 2 s ahead of the server's; the call started 30 s ago (server time).
    vi.setSystemTime(T0 + 32_000);
    const { container } = render(
      <ToolElapsed clock={called()} offset={2_000} endedAt={undefined} timing={undefined} />,
    );
    expect(shown(container)).toBe("30.0 s");
  });

  it("pauses while waiting for approval and keeps it out of the final duration (ac-2, ac-3)", () => {
    const asked = must(toolClockOnEvent(called(), "approval.requested", T0 + 1_000));
    vi.setSystemTime(T0 + 20_000);
    const { container, rerender } = render(
      <ToolElapsed clock={asked} offset={0} endedAt={undefined} timing={undefined} />,
    );
    expect(shown(container)).toBe("1.0 s");
    expect(tickerRunning()).toBe(false);
    const allowed = must(toolClockOnEvent(asked, "approval.resolved", T0 + 20_000));
    rerender(<ToolElapsed clock={allowed} offset={0} endedAt={undefined} timing={undefined} />);
    act(() => vi.advanceTimersByTime(2_500));
    expect(shown(container)).toBe("3.5 s");
    const done = must(toolClockOnEvent(allowed, "tool.result", T0 + 22_500));
    rerender(<ToolElapsed clock={done} offset={0} endedAt={undefined} timing={undefined} />);
    expect(shown(container)).toBe("3.5 s");
    const span = container.querySelector("[data-kaiju-tool-elapsed]");
    expect(span?.getAttribute("data-kaiju-tool-elapsed")).toBe("done");
    expect(span?.hasAttribute("aria-hidden")).toBe(false);
  });

  it("shares one ticker between running cards and stops it when none runs (ac-4)", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    const a = render(
      <ToolElapsed clock={called()} offset={0} endedAt={undefined} timing={undefined} />,
    );
    const b = render(
      <ToolElapsed clock={called()} offset={0} endedAt={undefined} timing={undefined} />,
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(tickerRunning()).toBe(true);
    a.unmount();
    expect(tickerRunning()).toBe(true);
    b.unmount();
    expect(tickerRunning()).toBe(false);
  });

  it("ticks once a second when the member prefers reduced motion (ac-4)", () => {
    reducedMotion(true);
    const { container } = render(
      <ToolElapsed clock={called()} offset={0} endedAt={undefined} timing={undefined} />,
    );
    act(() => vi.advanceTimersByTime(900));
    expect(shown(container)).toBe("0.0 s");
    act(() => vi.advanceTimersByTime(100));
    expect(shown(container)).toBe("1.0 s");
  });

  it("stops at the run's end when the call got no result", () => {
    vi.setSystemTime(T0 + 9_000);
    const { container } = render(
      <ToolElapsed clock={called()} offset={0} endedAt={T0 + 4_200} timing={undefined} />,
    );
    expect(shown(container)).toBe("4.2 s");
    expect(tickerRunning()).toBe(false);
  });

  it("shows a history card's duration in tenths (ac-3)", () => {
    const { container } = render(
      <ToolElapsed
        clock={undefined}
        offset={0}
        endedAt={undefined}
        timing={{ startedAt: T0, completedAt: T0 + 72_340 }}
      />,
    );
    expect(shown(container)).toBe("1 min 12.3 s");
  });

  it("shows nothing for an unfinished call it has no clock for", () => {
    const { container } = render(
      <ToolElapsed clock={undefined} offset={0} endedAt={undefined} timing={{ startedAt: T0 }} />,
    );
    expect(shown(container)).toBeUndefined();
  });
});
