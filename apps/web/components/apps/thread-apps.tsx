"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listAppResults, type AppResultView } from "../../lib/apps/app-results";
import { MAX_LIVE_FRAMES, releaseSlot, takeSlot } from "../../lib/apps/live-slots";
import { approvalKey, runToolKey } from "../../lib/chat/markers";
import { useChatSession, useKaijuExtras } from "../chat/kaiju-runtime";

/**
 * MCP Apps in the thread on screen (KOBE-438, spec MA10): the server's per-viewer list of the
 * thread's app results, read when the thread opens, when a run ends and when a live tool result
 * carries an `app` marker; and the thread's live-frame slots (at most 3, T13).
 */
export interface ThreadApps {
  readonly threadId: string | null;
  readonly teamId: string;
  /** By prompt entry and tool call (`approvalKey`); the live run's by `runToolKey`. */
  readonly byPrompt: ReadonlyMap<string, AppResultView>;
  readonly byRun: ReadonlyMap<string, AppResultView>;
  /**
   * By tool call id, for ids that occur once in the thread (KOBE-445): a card the prompt key does
   * not place still finds its result.
   */
  readonly byTool: ReadonlyMap<string, AppResultView>;
  /**
   * Launched app cards in the thread, by entry id (KOBE-440). The web launches none since
   * KOBE-975; older cards, and ones launched through the API, still render. A card still waiting
   * for a run is left out until the server inserts it.
   */
  readonly byEntry: ReadonlyMap<string, AppResultView>;
  /** Cards holding a live frame, least recently in view first. */
  readonly live: readonly string[];
  /** A slot for `key`; `force` (the member asked) retires the least recent frame. */
  take(key: string, force: boolean): void;
  release(key: string): void;
  /**
   * Cards whose app a site admin placed in the artifact column (KOBE-531): the newest
   * {@link MAX_LIVE_FRAMES} in the thread, oldest first. Each opens its tab once, the last active.
   */
  readonly placed: readonly string[];
  /** Whether `key`'s tab already opened by itself on this thread (closing it keeps it closed). */
  autoOpened(key: string): boolean;
  markAutoOpened(key: string): void;
  /**
   * Cards whose stored result could not be read for this viewer (KOBE-608): their answers render
   * as before, not as an app answer.
   */
  readonly failed: ReadonlySet<string>;
  markFailed(key: string): void;
}

const NONE: ReadonlyMap<string, AppResultView> = new Map();

const ThreadAppsContext = createContext<ThreadApps | null>(null);

export function useThreadApps(): ThreadApps | null {
  return useContext(ThreadAppsContext);
}

/** The live run's app markers: a new one means the list is stale. */
function useLiveMarkers(): string {
  const tools = useKaijuExtras()?.state.live?.tools;
  return useMemo(
    () =>
      tools
        ? Object.values(tools)
            .flatMap((t) => (t.result?.app ? [t.result.app.result_ref] : []))
            .join(",")
        : "",
    [tools],
  );
}

/** Results by tool call id, leaving out ids that occur more than once (never a guess). */
function uniqueByToolCall(results: readonly AppResultView[]): ReadonlyMap<string, AppResultView> {
  const counts = new Map<string, number>();
  for (const r of results) {
    if (r.toolCallId !== null) counts.set(r.toolCallId, (counts.get(r.toolCallId) ?? 0) + 1);
  }
  return new Map(
    results.flatMap((r) =>
      r.toolCallId !== null && counts.get(r.toolCallId) === 1 ? [[r.toolCallId, r] as const] : [],
    ),
  );
}

export function ThreadAppsProvider({ children }: { readonly children: ReactNode }) {
  const extras = useKaijuExtras();
  const { teamId } = useChatSession();
  const threadId = extras?.state.threadId ?? null;
  const ended = extras?.state.live?.terminal ? extras.state.live.runId : null;
  const markers = useLiveMarkers();
  const [read, setRead] = useState<{
    threadId: string;
    results: readonly AppResultView[];
  } | null>(null);
  const [live, setLive] = useState<readonly string[]>([]);
  const latest = useRef(0);

  const load = useCallback(() => {
    if (threadId === null) return;
    latest.current += 1;
    const ticket = latest.current;
    void listAppResults(threadId, teamId).then((res) => {
      if (ticket !== latest.current) return;
      // Apps are a nicety on top of the text cards: a failed read leaves them as text.
      if (res.ok) setRead({ threadId, results: res.data.results });
    });
  }, [threadId, teamId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (ended !== null || markers !== "") load();
  }, [ended, markers, load]);
  // Another thread: no frame of the last one stays live.
  useEffect(() => setLive([]), [threadId]);

  const results = read !== null && read.threadId === threadId ? read.results : null;
  const byPrompt = useMemo(
    () =>
      results === null
        ? NONE
        : new Map(
            results.flatMap((r) =>
              r.toolCallId === null ? [] : [[approvalKey(r.userEntryId, r.toolCallId), r] as const],
            ),
          ),
    [results],
  );
  const byRun = useMemo(
    () =>
      results === null
        ? NONE
        : new Map(
            results.flatMap((r) =>
              r.toolCallId === null || r.runId === null
                ? []
                : [[runToolKey(r.runId, r.toolCallId), r] as const],
            ),
          ),
    [results],
  );
  const byTool = useMemo(() => (results === null ? NONE : uniqueByToolCall(results)), [results]);
  const byEntry = useMemo(
    () =>
      results === null
        ? NONE
        : new Map(
            results.flatMap((r) =>
              r.entryId === null || r.queued === true ? [] : [[r.entryId, r] as const],
            ),
          ),
    [results],
  );
  const placed = useMemo(() => placedCards(results), [results]);
  const opened = useRef(new Set<string>());
  useEffect(() => {
    opened.current = new Set();
  }, [threadId]);
  const autoOpened = useCallback((key: string) => opened.current.has(key), []);
  const markAutoOpened = useCallback((key: string) => {
    opened.current.add(key);
  }, []);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => setFailed(new Set()), [threadId]);
  const markFailed = useCallback(
    (key: string) => setFailed((prev) => (prev.has(key) ? prev : new Set([...prev, key]))),
    [],
  );
  const take = useCallback((key: string, force: boolean) => {
    setLive((prev) => takeSlot(prev, key, force));
  }, []);
  const release = useCallback((key: string) => setLive((prev) => releaseSlot(prev, key)), []);
  const value = useMemo<ThreadApps>(
    () => ({
      threadId,
      teamId,
      byPrompt,
      byRun,
      byTool,
      byEntry,
      live,
      take,
      release,
      placed,
      autoOpened,
      markAutoOpened,
      failed,
      markFailed,
    }),
    [
      failed,
      markFailed,
      placed,
      autoOpened,
      markAutoOpened,
      threadId,
      teamId,
      byPrompt,
      byRun,
      byTool,
      byEntry,
      live,
      take,
      release,
    ],
  );
  return <ThreadAppsContext.Provider value={value}>{children}</ThreadAppsContext.Provider>;
}

/** The newest cards placed in the artifact column that render as apps (KOBE-531), oldest first. */
function placedCards(results: readonly AppResultView[] | null): readonly string[] {
  if (results === null) return [];
  const placed = results.filter(
    (r) => r.view === "app" && r.queued !== true && r.app?.placement === "artifacts",
  );
  return placed.slice(-MAX_LIVE_FRAMES).map((r) => r.resultRef);
}
