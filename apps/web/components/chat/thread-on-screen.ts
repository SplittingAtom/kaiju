"use client";

import { useAuiState } from "@assistant-ui/react";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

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

/** A thread the chat app is opening by its address (KOBE-866), and what can be done meanwhile. */
export interface ThreadOpening {
  readonly id: string;
  /** Why the last read failed when a retry may help (the network, 5xx); null otherwise. */
  readonly error: string | null;
  /** The latest refusal to show in the opening box (a drop, a picker's insert); "" for none. */
  readonly note: string;
  readonly refuse: (note: string) => void;
  /** Clears the failure before the opening box asks the runtime to switch to the thread again. */
  readonly retry: () => void;
  /** Stops waiting: the address and the workspace go back to a new conversation. */
  readonly cancel: () => void;
}

/**
 * The thread the chat app is opening by its address, unless that thread refused to be read (then
 * the runtime's new conversation stands). Undefined outside the chat app (the test panes) and in
 * a new conversation or a thread the runtime switched to itself.
 */
export const ThreadOpeningContext = createContext<ThreadOpening | undefined>(undefined);

/**
 * The thread being opened while the runtime still shows a new conversation in its place
 * (KOBE-866): the composer and the empty thread then belong to neither, so they take nothing.
 * Undefined once the runtime is on a thread, or when no thread is being opened.
 */
export function useThreadOpening(): ThreadOpening | undefined {
  const opening = useContext(ThreadOpeningContext);
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  return opening !== undefined && remoteId === undefined ? opening : undefined;
}

/**
 * Before a new conversation is started (New conversation, its shortcut, a project's "new
 * conversation in"): stops waiting for a thread the address asked for, which the runtime would
 * otherwise still be expected to show (KOBE-866 review H1).
 */
export function useCancelThreadOpening(): () => void {
  const opening = useThreadOpening();
  return useCallback(() => opening?.cancel(), [opening]);
}

/** Set when the member stopped waiting for a thread: the next usable composer takes the focus. */
let focusAfterCancel = false;

/** The member left a thread still opening (New conversation, Start a new conversation). */
export function requestFocusAfterOpening(): void {
  focusAfterCancel = true;
}

/**
 * Whether the composer now usable should take the focus because the member left a thread still
 * opening (review N3): the runtime's new conversation was on screen already, so the KOBE-840
 * request keyed on the thread does not come again. True once.
 */
export function takeFocusAfterOpening(): boolean {
  const take = focusAfterCancel;
  focusAfterCancel = false;
  return take;
}
