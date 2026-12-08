"use client";

import { useEffect, useState } from "react";
import { isNoticeClosed, subscribeClosedNotices } from "../../lib/chat/closed-notices";
import { edgeGlow, stripStatus, type EdgeGlow, type StripStatus } from "../../lib/chat/edge-glow";
import type { ThreadState } from "../../lib/chat/thread-state";

/**
 * Whether a run notice was closed (KOBE-468), on this page or before. Closed notices are read
 * after mount, as the notice itself does, so the server render agrees.
 */
function useNoticeClosed(): (noticeId: string) => boolean {
  const [mounted, setMounted] = useState(false);
  const [closedHere, setClosedHere] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setMounted(true);
    return subscribeClosedNotices((id) => setClosedHere((prev) => new Set([...prev, id])));
  }, []);
  return (id) => closedHere.has(id) || (mounted && isNoticeClosed(id));
}

/**
 * The conversation's edge glow (KOBE-840): "waiting" (gold) while the run waits for the member,
 * "error" (red) after a failed run until the next send or until its notice is closed. The thread
 * root carries it as `data-kaiju-edge-glow`; app/chat-global.css draws it from the theme tokens.
 */
export function useEdgeGlow(state: ThreadState): EdgeGlow | null {
  return edgeGlow(state, useNoticeClosed());
}

/**
 * The collapsed conversation's strip state (KOBE-913): running, waiting or failed, from the same
 * state and the same closed notices as the edge glow.
 */
export function useStripStatus(state: ThreadState, label?: string): StripStatus | null {
  return stripStatus(state, useNoticeClosed(), label);
}
