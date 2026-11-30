"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import type { ThreadOpening } from "./thread-on-screen";

/** A read of the thread that says it will never open: gone, or not this member's to see. */
const REFUSED = new Set([403, 404]);

/**
 * The workspace's side of KOBE-866: which thread the address asked for that the runtime has not
 * switched to yet, why its read failed, and the ways out. The composer and the empty thread read
 * it through `ThreadOpeningContext` (only while the runtime still shows a new conversation).
 *
 * - A switch the runtime made itself (`markSwitched`, from `onThreadIdChange`: a row chosen in the
 *   list, a first send) is on screen already, a render or two before its state names it: not
 *   awaited.
 * - A refusal (403, 404) ends the wait: the new conversation stands, under the list's notice. Any
 *   other failure (the network, 5xx) keeps it, with the error and Try again: assistant-ui retries
 *   a controlled thread whose switch failed on the window's `online` event, so Try again fires one.
 * - Another thread asked for by the address (or none) clears what was known, so a later return to
 *   the same thread is awaited again.
 */
export function useOpeningThread(
  threadId: string | undefined,
  setThreadId: (id: string | undefined) => void,
) {
  const [switchedTo, setSwitchedTo] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<{ id: string; error: ApiError } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    setSwitchedTo((s) => (s === threadId ? s : undefined));
    setFailure(null);
    setNote("");
  }, [threadId]);
  const onFetchFailed = useCallback((id: string, error: ApiError) => setFailure({ id, error }), []);
  const failed = failure !== null && failure.id === threadId ? failure.error : null;
  const refused = failed !== null && REFUSED.has(failed.status);
  const id = threadId !== undefined && threadId !== switchedTo && !refused ? threadId : undefined;
  const opening = useMemo<ThreadOpening | undefined>(
    () =>
      id === undefined
        ? undefined
        : {
            id,
            error: failed?.message ?? null,
            note,
            refuse: setNote,
            retry: () => {
              setFailure(null);
              window.dispatchEvent(new Event("online"));
            },
            cancel: () => {
              setSwitchedTo(undefined);
              setThreadId(undefined);
            },
          },
    [id, failed, note, setThreadId],
  );
  return { opening, onFetchFailed, markSwitched: setSwitchedTo };
}
