"use client";

import { useAuiState } from "@assistant-ui/react";
import { createContext, useContext, useEffect, useState } from "react";

/**
 * The thread the chat app is opening or showing (its address), before the runtime's state names
 * it: on load the runtime first shows a new conversation, then switches to the thread asked for.
 * Null: a new conversation. Undefined: no chat app around (nothing to wait for).
 */
export const ThreadOnScreenContext = createContext<string | null | undefined>(undefined);

/** How long a picker's opening waits for the thread asked for (review MEDIUM-2). */
export const THREAD_SETTLE_MS = 3_000;

/**
 * Whether the runtime's thread is the one the chat app asked for (KOBE-460: a picker's opening).
 * A thread that never loads (deleted, another team's) stops the wait after `waitMs`: the caller
 * then goes with the thread the runtime shows (none, in a new conversation).
 */
export function useThreadSettled(
  runtimeThreadId: string | null,
  waitMs = THREAD_SETTLE_MS,
): boolean {
  const wanted = useContext(ThreadOnScreenContext);
  const matches = wanted === undefined || wanted === runtimeThreadId;
  const key = `${wanted ?? ""}|${runtimeThreadId ?? ""}`;
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (matches) return;
    const timer = setTimeout(() => setExpired(key), waitMs);
    return () => clearTimeout(timer);
  }, [matches, key, waitMs]);
  return matches || expired === key;
}

/**
 * The thread the chat app is opening by id (its address), unless that thread could not be read:
 * then nothing is awaited and the runtime's new conversation stands (KOBE-866). Undefined outside
 * the chat app (the test panes) and in a new conversation.
 */
export const ThreadOpeningContext = createContext<string | undefined>(undefined);

/**
 * The id of the thread being opened while the runtime still shows a new conversation in its
 * place (KOBE-866): the composer then belongs to neither, so it takes nothing. Undefined once the
 * runtime is on a thread, or when no thread is being opened.
 */
export function useThreadOpening(): string | undefined {
  const wanted = useContext(ThreadOpeningContext);
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  return wanted !== undefined && remoteId === undefined ? wanted : undefined;
}
