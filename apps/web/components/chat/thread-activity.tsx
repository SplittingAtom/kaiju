"use client";

import { useAuiState } from "@assistant-ui/react";
import { useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ChatSession } from "../../lib/chat/session";
import {
  ACTIVITY_POLL_MS,
  activityIn,
  overallOf,
  readActivity,
  stripTitlePrefix,
  threadSignals,
  TITLE_PREFIX,
  type ActivitySnapshot,
  type OverallActivity,
  type ThreadActivity,
  type ThreadActivityStore,
  type ThreadPlace,
  type ThreadSignal,
} from "../../lib/chat/thread-activity";
import { StatusDot } from "../ui/status";
import { ChatSessionContext } from "./kaiju-runtime";
import styles from "./chat.module.css";

const EMPTY: ActivitySnapshot = { live: new Map(), polled: null, unread: new Set() };
const noopSubscribe = () => () => {};

/** Held threads live and the last activity read (empty outside a chat session). */
function useActivitySnapshot(store: ThreadActivityStore | undefined): ActivitySnapshot {
  return useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.snapshot ?? (() => EMPTY),
    () => EMPTY,
  );
}

/** Whether a row's thread has new activity the member has not seen (KOBE-453). */
export function useRowUnread(): boolean {
  const snapshot = useActivitySnapshot(useContext(ChatSessionContext)?.activity);
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  return remoteId !== undefined && snapshot.unread.has(remoteId);
}

/** One rail row's activity: live while this tab holds it, else as the server last said. */
export function useRowActivity(): ThreadActivity {
  const snapshot = useActivitySnapshot(useContext(ChatSessionContext)?.activity);
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const listed = useAuiState((s) => readActivity(s.threadListItem.custom));
  return (remoteId === undefined ? undefined : activityIn(snapshot, remoteId)) ?? listed;
}

const ROW_LABEL: Record<ThreadActivity, string> = {
  idle: "",
  running: "Running",
  approval: "Waiting for your approval",
};

/**
 * The red dot of new activity (KOBE-915): the Threads button's own dot, beside a row's title.
 * Decorative: the row or folder says it in words.
 */
export function NewActivityDot({ className }: { readonly className?: string | undefined }) {
  return (
    <span
      data-kaiju-new-activity=""
      aria-hidden="true"
      className={`${styles.newActivityDot}${className ? ` ${className}` : ""}`}
    />
  );
}

/**
 * The rail row's dot (KOBE-301): green and pulsing while a run goes, amber while an approval waits
 * for the member, red (the Threads button's dot, KOBE-915) for new activity not seen yet, with the
 * state in words for screen readers: the row's button names `id` as its description, so its name
 * stays the title.
 */
export function ThreadActivityDot({
  activity,
  id,
  unread = false,
}: {
  readonly activity: ThreadActivity;
  readonly id: string;
  /** New activity not seen yet (KOBE-453): the red dot once nothing runs or waits (KOBE-915). */
  readonly unread?: boolean;
}) {
  if (activity === "idle") {
    if (!unread) return null;
    return (
      <>
        <NewActivityDot className={styles.railDot} />
        <span id={id} className={styles.visuallyHidden}>
          New activity
        </span>
      </>
    );
  }
  return (
    <>
      <StatusDot
        tone={activity === "running" ? "running" : "attention"}
        pulse={activity === "running"}
        className={styles.railDot}
      />
      <span id={id} className={styles.visuallyHidden}>
        {ROW_LABEL[activity]}
      </span>
    </>
  );
}

/**
 * The browser tab's title while the tab is hidden (KOBE-301): `● ` while a run goes and `(!) `
 * while an approval waits, in any of the member's threads. A visible tab never has a prefix; it
 * is taken off when the tab shows again, gets focus, or the state ends.
 */
export function useTabTitle(prefix: string): void {
  useEffect(() => {
    const apply = () => {
      const plain = stripTitlePrefix(document.title);
      const next = document.visibilityState === "hidden" && prefix !== "" ? prefix + plain : plain;
      if (next !== document.title) document.title = next;
    };
    apply();
    document.addEventListener("visibilitychange", apply);
    window.addEventListener("focus", apply);
    return () => {
      document.removeEventListener("visibilitychange", apply);
      window.removeEventListener("focus", apply);
      document.title = stripTitlePrefix(document.title);
    };
  }, [prefix]);
}

/**
 * Reads `GET /v1/threads/activity` into the session's store: at once, every `pollMs` while the tab
 * is visible, when it shows again or gets focus, and when a held thread that ran is let go. Older
 * answers never overwrite newer ones; a failed read keeps the last state.
 */
function useActivityPoll(session: ChatSession | null, pollMs: number): void {
  useEffect(() => {
    if (!session) return;
    let alive = true;
    let asked = 0;
    let answered = 0;
    const poll = () => {
      if (document.visibilityState === "hidden") return;
      const mine = ++asked;
      session.api.threadActivity().then(
        (res) => {
          if (!alive || mine < answered) return;
          answered = mine;
          if (res.ok) {
            session.activity.setPolled(
              new Map(res.data.threads.map((t) => [t.threadId, t.activity] as const)),
              new Map(
                res.data.threads.map(
                  (t) => [t.threadId, { folderId: t.folderId, archived: t.archived }] as const,
                ),
              ),
            );
          } else console.warn("threads: could not read the activity", res.error.code);
        },
        (err: unknown) => console.warn("threads: could not read the activity", err),
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") poll();
    };
    poll();
    const timer = setInterval(poll, pollMs);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", poll);
    const offStale = session.activity.onStale(poll);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", poll);
      offStale();
    };
  }, [session, pollMs]);
}

/**
 * Keeps the rail's activity current and puts it in the tab title (KOBE-301): one cheap read of
 * the member's active threads (never the thread lists), merged into the rail without reloading
 * its pages.
 */
export function ThreadActivityWatch({
  pollMs = ACTIVITY_POLL_MS,
}: {
  readonly pollMs?: number | undefined;
}) {
  const session = useContext(ChatSessionContext);
  useActivityPoll(session, pollMs);
  const overall = useOverallActivity();
  useTabTitle(overall === "running" || overall === "approval" ? TITLE_PREFIX[overall] : "");
  return null;
}

export type { OverallActivity, ThreadSignal };

/**
 * Every thread of the member's with activity and its signal (KOBE-915): the one source the
 * Threads button, the Threads panel's rows and its folders read, so they always agree. Live for
 * the threads this tab holds, else as the server last said, else as the list said.
 */
export function useThreadSignals(): ReadonlyMap<string, ThreadSignal> {
  const snapshot = useActivitySnapshot(useContext(ChatSessionContext)?.activity);
  const items = useAuiState((s) => s.threads.threadItems);
  return useMemo(() => {
    const listed = new Map(
      items.flatMap((i) =>
        i.remoteId === undefined ? [] : [[i.remoteId, readActivity(i.custom)] as const],
      ),
    );
    return threadSignals(snapshot, listed);
  }, [items, snapshot]);
}

const NO_PLACES: ReadonlyMap<string, ThreadPlace> = new Map();

/** Where the threads the activity read listed are (KOBE-915), for the Threads panel's folders. */
export function useActivityPlaces(): ReadonlyMap<string, ThreadPlace> {
  return useActivitySnapshot(useContext(ChatSessionContext)?.activity).places ?? NO_PLACES;
}

/**
 * The member's threads at a glance (KOBE-301, KOBE-453): "approval" while any waits for the
 * member, else "running" while any runs, else "unread" while any has new activity the member has
 * not seen, else "idle". The tab title shows the first two; the rail's Threads button all three.
 */
export function useOverallActivity(): OverallActivity {
  const signals = useThreadSignals();
  return useMemo(() => overallOf(signals), [signals]);
}

/** The words for the overall activity, for a badge on the Threads button. */
export const OVERALL_LABEL: Readonly<Record<Exclude<OverallActivity, "idle">, string>> = {
  running: "a conversation is running",
  approval: "a conversation is waiting for your approval",
  unread: "a conversation has new activity",
};
