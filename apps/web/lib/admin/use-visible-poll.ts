"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `load` now and every `intervalMs` while the page is visible (KOBE-851). A hidden tab
 * stops polling; becoming visible again loads at once and restarts the interval. `load` may
 * change between renders: the latest one is called.
 */
export function useVisiblePoll(load: () => void, intervalMs: number): void {
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  }, [load]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      latest.current();
      timer = setInterval(() => latest.current(), intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
      else start();
    };
    if (document.visibilityState !== "hidden") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [intervalMs]);
}
