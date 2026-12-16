"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  listAuditLog,
  type AuditLogEvent,
  type AuditLogPage,
  type AuditScope,
} from "../../../lib/admin/api/audit-log";
import type { AuditFilters } from "../../../lib/admin/api/site/audit";
import { CLIENT_ERROR } from "../use-resource";

/** Rows the viewer keeps (KOBE-972 review): past it Follow drops the oldest, scrolling stops. */
export const MAX_ROWS = 5_000;

/** The newest `max` rows (newest first) and how many older ones did not fit. */
export function capRows<T>(
  rows: readonly T[],
  max: number,
): { rows: readonly T[]; dropped: number } {
  return rows.length <= max
    ? { rows, dropped: 0 }
    : { rows: rows.slice(0, max), dropped: rows.length - max };
}

/** How often Follow asks for newer events. */
export const FOLLOW_POLL_MS = 5_000;
/** Newer events read per request while following, and requests per poll at most. */
const TAIL_PAGE = 200;
const TAIL_PAGES_PER_POLL = 5;

export type FeedState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | {
      readonly status: "ready";
      /** Newest first. */
      readonly events: readonly AuditLogEvent[];
      /** Pass as `before` for older events; null when the whole view is loaded. */
      readonly cursor: string | null;
      readonly renamed: Readonly<Record<string, string>> | undefined;
    };

export interface AuditFeed {
  readonly state: FeedState;
  readonly loadingMore: boolean;
  readonly moreError: ApiError | null;
  /** The list holds {@link MAX_ROWS} rows: Follow dropped older ones, or scrolling stopped. */
  readonly full: boolean;
  /** Reads the next older page (infinite scroll, or the Load older button). */
  readonly loadMore: () => Promise<void>;
}

/**
 * The events of one view of the audit log (KOBE-972): its first page whenever `viewKey` changes
 * (a late answer for an older view is dropped, so two views never mix), older pages on request,
 * and, while `follow` is on and not `paused`, the newer events every {@link FOLLOW_POLL_MS} put on
 * top (`after` the newest one shown). `filtersAt` turns the view into server filters at a time,
 * so a "last hour" preset is the hour before each load. `announce` is told what each load brought.
 */
export function useAuditFeed({
  scope,
  viewKey,
  filtersAt,
  follow,
  paused,
  announce,
}: {
  readonly scope: AuditScope;
  readonly viewKey: string;
  readonly filtersAt: (now: number) => AuditFilters;
  readonly follow: boolean;
  readonly paused: boolean;
  readonly announce: (message: string) => void;
}): AuditFeed {
  const [state, setState] = useState<FeedState>({ status: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ApiError | null>(null);
  const generation = useRef(0);
  const filters = useRef<AuditFilters>({});
  const latest = useRef({ filtersAt, announce });
  latest.current = { filtersAt, announce };
  const stateRef = useRef(state);
  stateRef.current = state;
  const polling = useRef(false);
  const tailFrom = useRef<{ readonly generation: number; readonly seq: number } | null>(null);
  const [trimmed, setTrimmed] = useState(false);

  useEffect(() => {
    const id = ++generation.current;
    filters.current = latest.current.filtersAt(Date.now());
    setState({ status: "loading" });
    setMoreError(null);
    setTrimmed(false);
    listAuditLog(scope, filters.current).then(
      (res) => {
        if (id !== generation.current) return;
        if (!res.ok) {
          setState({ status: "error", error: res.error });
          return;
        }
        setState(readyOf(res.data, res.data.events));
        latest.current.announce(firstPageMessage(res.data));
      },
      () => {
        if (id === generation.current) setState({ status: "error", error: CLIENT_ERROR });
      },
    );
  }, [scope, viewKey]);

  const loadMore = useCallback(async () => {
    const current = stateRef.current;
    if (current.status !== "ready" || current.cursor === null || loadingMore) return;
    if (current.events.length >= MAX_ROWS) return;
    const id = generation.current;
    setLoadingMore(true);
    const res = await listAuditLog(scope, filters.current, { before: current.cursor }).catch(
      () => null,
    );
    if (id !== generation.current) return;
    setLoadingMore(false);
    if (res === null || !res.ok) {
      setMoreError(res === null ? CLIENT_ERROR : res.error);
      return;
    }
    setMoreError(null);
    const total = stateRef.current.status === "ready" ? stateRef.current.events.length : 0;
    setState((now) =>
      now.status !== "ready"
        ? now
        : { ...now, events: [...now.events, ...res.data.events], cursor: res.data.nextCursor },
    );
    latest.current.announce(
      `Loaded ${eventCount(res.data.events.length)} more: ` +
        `${eventCount(total + res.data.events.length)} shown` +
        (res.data.nextCursor === null ? ", the whole log for these filters." : "."),
    );
  }, [scope, loadingMore]);

  // Follow: newer events on top, while not paused (scrolled down or an event open). One poll at a
  // time (a slow answer is never overtaken by the next tick); an empty view starts after the
  // newest event of the whole log, read once, so it never replays the log from the start.
  useEffect(() => {
    if (!follow || paused) return;
    let stopped = false;
    const id = generation.current;
    const current = () => (id === generation.current && !stopped ? stateRef.current : null);
    const startAfter = async (now: FeedState & { status: "ready" }): Promise<number | null> => {
      const top = now.events[0]?.seq;
      if (top !== undefined) return top;
      if (tailFrom.current?.generation === id) return tailFrom.current.seq;
      const head = await listAuditLog(scope, {}, null, 1).catch(() => null);
      if (head === null || !head.ok) return null;
      const seq = head.data.events[0]?.seq ?? 0;
      tailFrom.current = { generation: id, seq };
      return seq;
    };
    const poll = async () => {
      if (polling.current) return;
      polling.current = true;
      try {
        const now = current();
        if (now?.status !== "ready") return;
        let after = await startAfter(now);
        for (let i = 0; i < TAIL_PAGES_PER_POLL && after !== null; i++) {
          const res = await listAuditLog(scope, filters.current, { after }, TAIL_PAGE).catch(
            () => null,
          );
          if (current() === null || res === null || !res.ok || res.data.events.length === 0) return;
          const newer = [...res.data.events].reverse();
          after = newer[0]?.seq ?? after;
          if (tailFrom.current?.generation === id)
            tailFrom.current = { generation: id, seq: after };
          let dropped = 0;
          setState((was) => {
            if (was.status !== "ready") return was;
            const top = was.events[0]?.seq ?? 0;
            const fresh = newer.filter((e) => e.seq > top);
            if (fresh.length === 0) return was;
            const capped = capRows([...fresh, ...was.events], MAX_ROWS);
            dropped = capped.dropped;
            const last = capped.rows.at(-1);
            return {
              ...was,
              events: capped.rows,
              // Dropped rows are older ones: scrolling down reads them again.
              cursor: capped.dropped > 0 && last ? String(last.seq) : was.cursor,
            };
          });
          if (dropped > 0) setTrimmed(true);
          latest.current.announce(
            `${eventCount(res.data.events.length)} new ${res.data.events.length === 1 ? "is" : "are"} at the top.`,
          );
          if (res.data.nextCursor === null) return;
        }
      } finally {
        polling.current = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), FOLLOW_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [follow, paused, scope, viewKey]);

  const full = trimmed || (state.status === "ready" && state.events.length >= MAX_ROWS);
  return { state, loadingMore, moreError, loadMore, full };
}

function readyOf(page: AuditLogPage, events: readonly AuditLogEvent[]): FeedState {
  return {
    status: "ready",
    events,
    cursor: page.nextCursor,
    renamed: page.renamedToolSegments,
  };
}

/** "50 events", "1 event". */
export const eventCount = (n: number) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? "event" : "events"}`;

function firstPageMessage(page: AuditLogPage): string {
  const n = page.events.length;
  if (n === 0) return "No events match these filters.";
  return `Showing ${eventCount(n)}${page.nextCursor === null ? "." : "; scroll for older events."}`;
}
