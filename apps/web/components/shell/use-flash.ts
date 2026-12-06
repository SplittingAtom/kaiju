"use client";

import { useEffect, useState } from "react";

/**
 * The collapsed conversation's red flash after a failed run (KOBE-913): two flashes a second
 * (WCAG 2.3.1 allows up to three) for three seconds, then steady red. Once per failure (`key`, the
 * failed run's notice): collapsing again later shows it steady. With prefers-reduced-motion it is
 * steady from the start. Each flash is one period: half on, half off.
 */
export const FLASH_PERIOD_MS = 500;
export const FLASH_COUNT = 6;
const HALF = FLASH_PERIOD_MS / 2;
const STEPS = FLASH_COUNT * 2;

export type FlashPhase = "on" | "off" | "steady";

const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** The flash's phase for `key` (null: nothing to flash, no phase). */
export function useFlash(key: string | null): FlashPhase | null {
  const [tick, setTick] = useState<{ readonly key: string | null; readonly step: number }>({
    key: null,
    step: STEPS,
  });
  const [flashed, setFlashed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (key === null) return;
    if (flashed.has(key) || reducedMotion()) {
      setTick({ key, step: STEPS });
      return;
    }
    setFlashed((prev) => new Set([...prev, key]));
    setTick({ key, step: 0 });
    let step = 0;
    const timer = setInterval(() => {
      step += 1;
      setTick({ key, step });
      if (step >= STEPS) clearInterval(timer);
    }, HALF);
    return () => clearInterval(timer);
    // `flashed` only decides at the start of a key: adding this key must not restart it.
  }, [key]);
  if (key === null) return null;
  if (tick.key !== key) return flashed.has(key) ? "steady" : "on";
  if (tick.step >= STEPS) return "steady";
  return tick.step % 2 === 0 ? "on" : "off";
}
