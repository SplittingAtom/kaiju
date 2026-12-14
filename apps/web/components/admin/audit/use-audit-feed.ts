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

  useEffect(() => {
    const id = ++generation.current;
    filters.current = latest.current.filtersAt(Date.now());
    setState({ status: "loading" });
    setMoreError(null);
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

  // Follow: newer events on top, while not paused (scrolled down or an event open).
  useEffect(() => {
    if (!follow || paused) return;
    let stopped = false;
    const id = generation.current;
    const poll = async () => {
      for (let i = 0; i < TAIL_PAGES_PER_POLL && !stopped; i++) {
        const current = stateRef.current;
        if (current.status !== "ready" || id !== generation.current) return;
        const after = current.events[0]?.seq ?? 0;
        const res = await listAuditLog(scope, filters.current, { after }, TAIL_PAGE).catch(
          () => null,
        );
        if (stopped || id !== generation.current || res === null || !res.ok) return;
        if (res.data.events.length === 0) return;
        const newer = [...res.data.events].reverse();
        setState((now) => {
          if (now.status !== "ready") return now;
          const top = now.events[0]?.seq ?? 0;
          const fresh = newer.filter((e) => e.seq > top);
          return fresh.length === 0 ? now : { ...now, events: [...fresh, ...now.events] };
        });
        latest.current.announce(
          `${eventCount(res.data.events.length)} new ${res.data.events.length === 1 ? "is" : "are"} at the top.`,
        );
        if (res.data.nextCursor === null) return;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), FOLLOW_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [follow, paused, scope, viewKey]);

  return { state, loadingMore, moreError, loadMore };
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
