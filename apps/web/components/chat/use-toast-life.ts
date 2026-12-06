"use client";

import { useEffect, useState } from "react";
import { MEMORY_TOAST_FADE_MS, MEMORY_TOAST_VISIBLE_MS } from "../../lib/chat/memory-toast";

export type ToastPhase = "shown" | "fading" | "gone";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function reducedMotion(): boolean {
  return window.matchMedia?.(REDUCED_MOTION).matches === true;
}

/**
 * The life of a toast (KOBE-900): fully visible for {@link MEMORY_TOAST_VISIBLE_MS}, then fading
 * for {@link MEMORY_TOAST_FADE_MS}, then gone. `paused` (hover or keyboard focus on the toast,
 * WCAG 2.2.1) stops the clock and brings a fading toast back; when it ends the toast gets its full
 * time again. Under prefers-reduced-motion there is no fade: the toast is removed at once.
 * `key` names the toast shown (null: none); a new key starts a new life.
 */
export function useToastLife(key: string | null, paused: boolean): ToastPhase {
  const [life, setLife] = useState<{ key: string | null; phase: ToastPhase }>({
    key,
    phase: "shown",
  });
  // A new toast starts fully visible (set during render, so it never shows the old phase).
  if (life.key !== key) setLife({ key, phase: "shown" });
  const phase = life.key === key ? life.phase : "shown";

  useEffect(() => {
    if (key === null || phase === "gone") return undefined;
    if (paused) {
      if (phase === "fading") setLife({ key, phase: "shown" });
      return undefined;
    }
    const next: ToastPhase = phase === "shown" && !reducedMotion() ? "fading" : "gone";
    const timer = setTimeout(
      () => setLife({ key, phase: next }),
      phase === "shown" ? MEMORY_TOAST_VISIBLE_MS : MEMORY_TOAST_FADE_MS,
    );
    return () => clearTimeout(timer);
  }, [key, phase, paused]);

  return phase;
}
