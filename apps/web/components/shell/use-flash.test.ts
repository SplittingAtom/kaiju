// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLASH_COUNT, FLASH_PERIOD_MS, useFlash, type FlashPhase } from "./use-flash";

/**
 * KOBE-913 ac-3: the collapsed conversation's red flash. At most three flashes a second (WCAG
 * 2.3.1; it is two), for a few seconds, then steady red; once per failure; steady at once with
 * prefers-reduced-motion.
 */
function reducedMotion(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({ matches: on && query.includes("prefers-reduced-motion: reduce"), media: query }) as never,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  reducedMotion(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The phases seen every 50 ms over `ms`, and how many times it went from off (or start) to on. */
function watch(result: { current: FlashPhase | null }, ms: number) {
  const phases: (FlashPhase | null)[] = [result.current];
  for (let t = 0; t < ms; t += 50) {
    act(() => vi.advanceTimersByTime(50));
    phases.push(result.current);
  }
  const flashes = phases.filter((p, i) => p === "on" && phases[i - 1] !== "on").length;
  return { phases, flashes };
}

describe("useFlash", () => {
  it("flashes at most three times a second, then stays steady", () => {
    expect(1000 / FLASH_PERIOD_MS).toBeLessThanOrEqual(3);
    const { result } = renderHook(({ k }) => useFlash(k), { initialProps: { k: "run:9" } });
    expect(result.current).toBe("on");
    // Any one second holds at most three flashes.
    const first = watch(result, 1000);
    expect(first.flashes).toBeLessThanOrEqual(3);
    expect(first.phases).toContain("off");
    const rest = watch(result, FLASH_COUNT * FLASH_PERIOD_MS);
    expect(first.flashes + rest.flashes - 1).toBeLessThanOrEqual(FLASH_COUNT);
    expect(result.current).toBe("steady");
    // And stays so.
    watch(result, 5000);
    expect(result.current).toBe("steady");
  });

  it("stops within a few seconds", () => {
    const { result } = renderHook(() => useFlash("run:9"));
    act(() => vi.advanceTimersByTime(FLASH_COUNT * FLASH_PERIOD_MS));
    expect(result.current).toBe("steady");
    expect(FLASH_COUNT * FLASH_PERIOD_MS).toBeLessThanOrEqual(5000);
  });

  it("flashes once per failure: the same one shown again is steady at once", () => {
    const { result, rerender } = renderHook(({ k }) => useFlash(k), {
      initialProps: { k: "run:9" as string | null },
    });
    act(() => vi.advanceTimersByTime(FLASH_PERIOD_MS));
    rerender({ k: null }); // expanded mid-flash
    expect(result.current).toBeNull();
    rerender({ k: "run:9" }); // collapsed again
    expect(result.current).toBe("steady");
    // A new failure flashes again.
    rerender({ k: "run:10" });
    expect(result.current).toBe("on");
    act(() => vi.advanceTimersByTime(FLASH_PERIOD_MS / 2));
    expect(result.current).toBe("off");
  });

  it("is steady from the start with prefers-reduced-motion", () => {
    reducedMotion(true);
    const { result } = renderHook(() => useFlash("run:9"));
    const seen = watch(result, 3000);
    expect(seen.phases.slice(1).every((p) => p === "steady")).toBe(true);
    expect(seen.phases).not.toContain("off");
  });

  it("has no phase with nothing to flash", () => {
    const { result } = renderHook(() => useFlash(null));
    expect(result.current).toBeNull();
  });
});
