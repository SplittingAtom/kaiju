/**
 * One shared clock for every running tool card (KOBE-871 ac-4): a single interval, started by the
 * first subscriber and stopped when the last one leaves. It ticks every 100 ms, or once a second
 * when the member prefers reduced motion.
 */
import { useSyncExternalStore } from "react";

export const TICK_MS = 100;
export const REDUCED_TICK_MS = 1_000;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let now = Date.now();

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia(REDUCED_MOTION).matches;
}

function tick(): void {
  now = Date.now();
  for (const listener of listeners) listener();
}

function start(): void {
  now = Date.now();
  timer = setInterval(tick, reducedMotion() ? REDUCED_TICK_MS : TICK_MS);
}

function stop(): void {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}

/** Subscribes to the shared tick; returns the unsubscribe. */
export function subscribeTick(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

/** Whether the shared interval is running (tests). */
export function tickerRunning(): boolean {
  return timer !== undefined;
}

const noSubscription = () => () => {};
const snapshot = () => now;

/**
 * This browser's time, refreshed by the shared tick while `active`; when not active it neither
 * subscribes nor re-renders.
 */
export function useTick(active: boolean): number {
  return useSyncExternalStore(active ? subscribeTick : noSubscription, snapshot, snapshot);
}
