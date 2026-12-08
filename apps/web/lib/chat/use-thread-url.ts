/**
 * The threads on screen in the address (`?thread=<id>`, KOBE-452; `&thread2=<id>` for a second
 * pane, SC-9): read, followed and opened from outside the workspace (KOBE-716: out of
 * `components/chat/chat-app.tsx`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { onChatPage } from "../shell/areas";
import { lastThreadId } from "../shell/last-thread";

const THREAD_PARAM = "thread";
/** The second pane's thread (split conversations, SC-9): `?thread=<a>&thread2=<b>`. */
const THREAD2_PARAM = "thread2";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idFromUrl(param: string): string | undefined {
  if (typeof window === "undefined") return undefined;
  const id = new URLSearchParams(window.location.search).get(param) ?? "";
  return UUID.test(id) ? id.toLowerCase() : undefined;
}

export function threadFromUrl(): string | undefined {
  return idFromUrl(THREAD_PARAM);
}

/** The second pane's thread in the address; none when it names the first pane's thread again. */
export function secondThreadFromUrl(): string | undefined {
  const id = idFromUrl(THREAD2_PARAM);
  return id !== undefined && id !== threadFromUrl() ? id : undefined;
}

/**
 * The threads of the two panes. The first: undefined for a new conversation. The second: undefined
 * for no second pane, null for a new conversation in it (not in the address).
 */
export interface PaneThreads {
  readonly first: string | undefined;
  readonly second: string | null | undefined;
}

/**
 * What Back (or Forward) shows (SC-9): the entry's threads, except that leaving a split for an
 * entry that also names another first thread only closes the second pane (`keepFirst`: the
 * address is then rewritten to the first pane's thread).
 */
export function afterPop(
  current: PaneThreads,
  entry: PaneThreads,
): PaneThreads & { readonly keepFirst: boolean } {
  const keepFirst =
    current.second !== undefined && entry.second === undefined && entry.first !== current.first;
  return keepFirst
    ? { first: current.first, second: undefined, keepFirst }
    : { ...entry, keepFirst };
}

type SetThread = (id: string | undefined, how?: "push" | "replace") => void;
type SetSecondThread = (id: string | null | undefined, how?: "push" | "replace") => void;

function writeParams(
  params: Readonly<Record<string, string | null | undefined>>,
  how: "push" | "replace",
): void {
  const url = new URL(window.location.href);
  for (const [param, id] of Object.entries(params)) {
    if (id === undefined || id === null) url.searchParams.delete(param);
    else url.searchParams.set(param, id);
  }
  if (how === "replace") window.history.replaceState(window.history.state, "", url);
  else window.history.pushState(null, "", url);
}

/**
 * Both panes' threads in the address (split conversations SC-A, SC-9). The first is
 * `?thread=<id>` (KOBE-452): a link or a refresh reopens it; under a panel the address is the
 * panel's, and the workspace keeps the thread opened by a link or a reload (or the one last on
 * screen in this tab) and follows the address again once the chat is. The second is
 * `?thread2=<id>`: refresh and links reopen the split, and Back closes the second pane before it
 * changes the first (`afterPop`). `closeFirst` (the first pane's ×, SC-B) moves the second pane's
 * conversation into the first.
 */
export function useThreadUrls(
  teamId: string,
  pathname: string,
): {
  readonly first: string | undefined;
  readonly setFirst: SetThread;
  readonly second: string | null | undefined;
  readonly setSecond: SetSecondThread;
  readonly closeFirst: () => void;
} {
  const [panes, setPanes] = useState<PaneThreads>(() => ({
    first: onChatPage() ? threadFromUrl() : lastThreadId(teamId),
    second: onChatPage() ? secondThreadFromUrl() : undefined,
  }));
  const current = useRef(panes);
  useEffect(() => {
    current.current = panes;
  });
  useEffect(() => {
    const onPop = () => {
      if (!onChatPage()) return;
      const entry = { first: threadFromUrl(), second: secondThreadFromUrl() };
      const next = afterPop(current.current, entry);
      if (next.keepFirst) writeParams({ [THREAD_PARAM]: next.first }, "replace");
      current.current = { first: next.first, second: next.second };
      setPanes(current.current);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // Back on the chat from a panel (Close, or a link to a thread): its address names the threads;
  // a new conversation in the second pane (never in the address) stays.
  useEffect(() => {
    if (pathname !== "/" || !onChatPage()) return;
    const second = secondThreadFromUrl();
    const draft = current.current.second === null;
    const next = { first: threadFromUrl(), second: second ?? (draft ? null : undefined) };
    // Unchanged (the first render, a panel closed onto the same threads): no extra render.
    if (next.first === current.current.first && next.second === current.current.second) return;
    current.current = next;
    setPanes(next);
  }, [pathname]);
  // `replace` (KOBE-933): a thread not found leaves no history entry Back would return to.
  // The second pane's thread opened in the first closes the second pane (one view per thread).
  const setFirst = useCallback<SetThread>((id, how = "push") => {
    const closes = id !== undefined && current.current.second === id;
    current.current = { first: id, second: closes ? undefined : current.current.second };
    setPanes(current.current);
    // Under a panel the thread changes without touching its address (Close returns to it).
    if (!onChatPage() || threadFromUrl() === id) return;
    writeParams({ [THREAD_PARAM]: id, ...(closes ? { [THREAD2_PARAM]: undefined } : {}) }, how);
  }, []);
  const setSecond = useCallback<SetSecondThread>(
    (id, how = "push") => {
      // Never the first pane's thread: one view per thread (the workspace focuses it instead).
      if (id !== null && id !== undefined && id === current.current.first) return;
      current.current = { ...current.current, second: id };
      setPanes(current.current);
      if (!onChatPage() || idFromUrl(THREAD2_PARAM) === (id ?? undefined)) return;
      writeParams({ [THREAD2_PARAM]: id }, how);
    },
    [],
  );
  const closeFirst = useCallback(() => {
    const moved = current.current.second;
    if (moved === undefined) return;
    current.current = { first: moved ?? undefined, second: undefined };
    setPanes(current.current);
    if (!onChatPage()) return;
    writeParams({ [THREAD_PARAM]: moved, [THREAD2_PARAM]: undefined }, "push");
  }, []);
  return { first: panes.first, setFirst, second: panes.second, setSecond, closeFirst };
}

/** Opens a thread from outside the workspace (the bell in the bar): `useThreadUrls` follows. */
export function openThreadInChat(id: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set(THREAD_PARAM, id);
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
