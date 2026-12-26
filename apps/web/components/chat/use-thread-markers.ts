"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadMarkers } from "../../lib/chat/markers";
import type { ThreadController } from "../../lib/chat/thread-controller";
import type { ThreadState } from "../../lib/chat/thread-state";

/**
 * The thread's markers (`GET /v1/threads/{id}/markers`, KOBE-209), read by the thread runtime
 * (KOBE-1117: a run's ending becomes its answer's status, so the runtime needs them; the markers
 * provider reads them from the thread's extras).
 */

/** A failed read is tried once more after this; then the markers wait for the next trigger. */
const RETRY_MS = 500;

/** Calls `read` when `value` changes to something set (not on mount, not when it clears). */
function useOnSet(value: string | null, read: () => void) {
  const last = useRef(value);
  useEffect(() => {
    if (value === last.current) return;
    last.current = value;
    if (value !== null && value !== "") read();
  }, [value, read]);
}

/**
 * What makes the markers stale: a run ended, an approval was decided, a run was interrupted, a
 * file was read (it may have been a skill's SKILL.md, KOBE-297: the server decides).
 */
function useTriggers(state: ThreadState) {
  const live = state.live;
  return {
    ended: live?.terminal ? live.runId : null,
    decided: live
      ? Object.values(live.tools)
          .flatMap((t) => (t.approvalResolved ? [t.approvalResolved.approval_id] : []))
          .join(",")
      : null,
    interrupted: state.interruptedRun?.runId ?? null,
    // KOBE-315: the run loads a skill at a new version; its marker is the server's to place.
    updated: live?.skillsUpdated ? live.runId : null,
    read: live
      ? Object.entries(live.tools)
          .flatMap(([id, t]) => (t.result?.tool === "read" && !t.result.is_error ? [id] : []))
          .join(",")
      : null,
  };
}

/** The thread's markers: read on open and on each trigger, retried once when a read fails. */
export function useThreadMarkers(
  controller: ThreadController | null,
  state: ThreadState,
): ThreadMarkers | null {
  const threadId = state.threadId ?? null;
  const [read, setRead] = useState<{ threadId: string; markers: ThreadMarkers } | null>(null);
  const latest = useRef(0);
  const load = useCallback(() => {
    if (!controller || threadId === null) return;
    latest.current += 1;
    const ticket = latest.current;
    const attempt = async (retry: boolean): Promise<void> => {
      const res = await controller.threadMarkers();
      if (!res || ticket !== latest.current) return;
      if (res.ok) {
        setRead({ threadId, markers: res.data });
      } else if (retry) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        if (ticket === latest.current) await attempt(false);
      } else {
        // Markers are a nicety: the conversation stays usable; the next trigger reads again.
        console.warn("Inline markers could not be read", res.error);
      }
    };
    void attempt(true);
  }, [controller, threadId]);
  useEffect(load, [load]);
  const { ended, decided, interrupted, read: reads, updated } = useTriggers(state);
  useOnSet(updated, load);
  useOnSet(ended, load);
  useOnSet(decided, load);
  useOnSet(interrupted, load);
  useOnSet(reads, load);
  return read !== null && read.threadId === threadId ? read.markers : null;
}
