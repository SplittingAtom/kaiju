"use client";

import { Download, Pause, Play, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  exportAuditLog,
  getAuditLogEvent,
  type AuditLogEvent,
  type AuditScope,
  type ExportFormat,
} from "../../../lib/admin/api/audit-log";
import type { ApiError } from "../../../lib/api/client";
import { saveBytes } from "../../../lib/files/save";
import { Button, EmptyState, Notice } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import { EventDetailPanel, type FilterPatch } from "./event-detail";
import { LogFilters, type FilterOption } from "./log-filters";
import { LogList } from "./log-list";
import { MAX_ROWS, useAuditFeed } from "./use-audit-feed";
import {
  filterChips,
  filtersOf,
  readViewState,
  writeViewState,
  type ViewState,
} from "./view-state";

/** An event opened from a permalink that the loaded pages do not hold (yet). */
type Linked =
  | { readonly status: "none" }
  | { readonly status: "loading"; readonly id: string }
  | { readonly status: "ready"; readonly event: AuditLogEvent }
  | { readonly status: "error"; readonly error: ApiError };

const shortDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * The audit log viewer shared by the Site log and a Workspace's own view (KOBE-972, AL-1..AL-3):
 * a filter bar with search and time presets, the active filters as removable chips, a dense
 * virtualised list that loads older events as it scrolls, Follow (newer events every few seconds,
 * paused while the list is scrolled or an event is open), export of the filtered view as CSV or
 * NDJSON, and a detail panel per event with its JSON and a permalink. The filters, search and open
 * event live in the URL (`?q=…&range=24h&event=<id>`), so a view can be bookmarked and shared.
 * Keys: `/` focuses the search, j/k or arrows move, Enter opens, Escape closes.
 */
export function LogViewer({
  scope,
  actors,
  teams,
  piiHours,
  onViewError,
}: {
  readonly scope: AuditScope;
  readonly actors: readonly FilterOption[];
  /** The Site log's Workspaces (filter and column); null in a Workspace's own view. */
  readonly teams: readonly FilterOption[] | null;
  /** Hours the Site shows client details; null when unknown or in a Workspace view. */
  readonly piiHours: number | null;
  /** Renders a failed first load (the Site page explains an unknown action). */
  readonly onViewError?: (error: ApiError, view: ViewState) => ReactNode;
}) {
  const site = scope.kind === "site";
  const gridId = useId().replace(/:/g, "");
  const initial = useMemo(
    () =>
      readViewState(typeof window === "undefined" ? "" : window.location.search, {
        teamFilter: site,
      }),
    [site],
  );
  const [view, setView] = useState<ViewState>(initial.view);
  const [openId, setOpenId] = useState<string | undefined>(initial.eventId);
  const [linked, setLinked] = useState<Linked>(
    initial.eventId ? { status: "loading", id: initial.eventId } : { status: "none" },
  );
  const [active, setActive] = useState(0);
  const [follow, setFollow] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [message, setMessage] = useState("");
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<ApiError | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Identifies the view for reloads: the URL form plus the search, which the URL leaves out.
  const viewKey = `${writeViewState(view)} ${JSON.stringify(view.q ?? "")}`;

  const feed = useAuditFeed({
    scope,
    viewKey,
    filtersAt: (now) => filtersOf(view, now),
    follow,
    paused: scrolled || openId !== undefined,
    announce: setMessage,
  });
  const events = feed.state.status === "ready" ? feed.state.events : [];

  // The URL follows the view and the open event (replace: filtering is not navigation), never the
  // search (it may name people).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = writeViewState(view, openId);
    const url = `${window.location.pathname}${query}${window.location.hash}`;
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, "", url);
    }
  }, [view, openId]);

  // A permalink: read the event itself, as it may be older than the pages loaded.
  useEffect(() => {
    if (linked.status !== "loading") return;
    let live = true;
    void getAuditLogEvent(scope, linked.id).then((res) => {
      if (!live) return;
      if (res.ok) {
        setLinked({ status: "ready", event: res.data.event });
      } else {
        setLinked({ status: "error", error: res.error });
        setOpenId(undefined);
      }
    });
    return () => {
      live = false;
    };
  }, [linked, scope]);

  // `/` focuses the search from anywhere on the page except a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const field = "input, textarea, select, [contenteditable=true]";
      // Not from a field, nor from inside the event's detail panel.
      if (target?.closest(`${field}, [data-slot=console-side-panel]`)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const apply = useCallback((next: ViewState) => {
    setView(next);
    setActive(0);
    setOpenId(undefined);
    setLinked({ status: "none" });
    scrollRef.current?.scrollTo?.({ top: 0 });
    setScrolled(false);
  }, []);

  const addFilter = (patch: FilterPatch) => {
    // The panel closes; focus goes to the list, which now shows the narrower view.
    opener.current = scrollRef.current;
    apply({ ...view, ...patch });
  };

  const teamName = useCallback(
    (id: string | null) =>
      id === null ? "Site" : (teams?.find((t) => t.id === id)?.label ?? id.slice(0, 8)),
    [teams],
  );
  const chips = filterChips(view, {
    actor: (id) => actors.find((a) => a.id === id)?.label ?? id,
    team: (id) => teamName(id),
    date: shortDate,
  });

  const openEvent =
    openId === undefined
      ? null
      : (events.find((e) => e.id === openId) ??
        (linked.status === "ready" && linked.event.id === openId ? linked.event : null));

  const permalink = (e: AuditLogEvent) =>
    typeof window === "undefined"
      ? writeViewState(view, e.id)
      : `${window.location.origin}${window.location.pathname}${writeViewState(view, e.id)}`;

  async function download(format: ExportFormat) {
    setExporting(format);
    setExportError(null);
    const res = await exportAuditLog(scope, filtersOf(view, Date.now()), format);
    setExporting(null);
    if (!res.ok) {
      setExportError(res.error);
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    saveBytes(`kaiju-audit-${stamp}.${format}`, res.data);
    setMessage(`Exported the filtered view as ${format === "csv" ? "CSV" : "NDJSON"}.`);
  }

  const paused = follow && (scrolled || openId !== undefined);

  return (
    <div className="flex flex-col gap-3" data-kaiju-audit-viewer={scope.kind}>
      <LogFilters
        key={viewKey}
        view={view}
        actors={actors}
        teams={teams}
        busy={feed.state.status === "loading"}
        searchRef={searchRef}
        onApply={apply}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul aria-label="Active filters" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {chips.length === 0 ? (
            <li className="text-sm text-console-muted">No filters: the whole log.</li>
          ) : (
            chips.map((chip) => (
              <li key={chip.key}>
                <Button
                  size="sm"
                  aria-label={`Remove filter ${chip.label}`}
                  onClick={() => apply(chip.without)}
                >
                  {chip.label}
                  <X aria-hidden />
                </Button>
              </li>
            ))
          )}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            aria-pressed={follow}
            onClick={() => {
              setFollow((f) => !f);
              setMessage(follow ? "Follow is off." : "Following: new events appear at the top.");
            }}
          >
            {follow ? <Pause aria-hidden /> : <Play aria-hidden />}
            Follow
          </Button>
          {paused && (
            <span className="text-xs text-console-muted">
              Paused while {openId !== undefined ? "an event is open" : "scrolled down"}
            </span>
          )}
          <div
            role="group"
            aria-label="Export the filtered view"
            className="flex items-center gap-1"
          >
            <Download aria-hidden className="size-4 text-console-muted" />
            <Button size="sm" loading={exporting === "csv"} onClick={() => void download("csv")}>
              CSV
            </Button>
            <Button
              size="sm"
              loading={exporting === "jsonl"}
              onClick={() => void download("jsonl")}
            >
              NDJSON
            </Button>
          </div>
        </div>
      </div>
      {exportError && <ErrorNotice error={exportError} />}
      {linked.status === "error" && (
        <Notice tone="warn" role="status">
          <p>The linked event could not be opened: it is not in this log, or no longer exists.</p>
        </Notice>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {message}
      </div>
      {feed.state.status === "loading" && <p aria-hidden="true">Loading audit events…</p>}
      {feed.state.status === "error" &&
        (onViewError?.(feed.state.error, view) ?? <ErrorNotice error={feed.state.error} />)}
      {feed.state.status === "ready" && events.length === 0 && (
        <EmptyState title="No events match these filters." />
      )}
      {feed.state.status === "ready" && events.length > 0 && (
        <>
          <LogList
            gridId={gridId}
            events={events}
            complete={feed.state.cursor === null}
            active={Math.min(active, events.length - 1)}
            onActiveChange={setActive}
            onOpen={(index) => {
              const e = events[index];
              if (!e) return;
              opener.current = scrollRef.current;
              setOpenId(e.id);
            }}
            onNearEnd={() => void feed.loadMore()}
            onScrolledChange={setScrolled}
            {...(site ? { teamName } : {})}
            scrollRef={scrollRef}
          />
          <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-console-muted">
            {feed.state.cursor === null
              ? `${events.length.toLocaleString("en-US")} ${events.length === 1 ? "event" : "events"}: the whole log for these filters.`
              : `${events.length.toLocaleString("en-US")} events loaded; older ones load as you scroll.`}
            {feed.state.cursor !== null && !feed.full && (
              <Button size="sm" loading={feed.loadingMore} onClick={() => void feed.loadMore()}>
                Load older events
              </Button>
            )}
          </p>
          {feed.moreError && <ErrorNotice error={feed.moreError} />}
          {feed.full && (
            <Notice tone="warn" role="status">
              <p>
                The list holds the newest {MAX_ROWS.toLocaleString("en-US")} events; older ones are
                left out. Narrow the filters or export the view for more.
              </p>
            </Notice>
          )}
        </>
      )}
      <EventDetailPanel
        event={openEvent}
        open={openId !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setOpenId(undefined);
            setLinked({ status: "none" });
          }
        }}
        site={site}
        teamName={(id) => teamName(id)}
        piiHours={site ? piiHours : null}
        renamed={feed.state.status === "ready" ? feed.state.renamed : undefined}
        permalink={permalink}
        onFilter={addFilter}
        returnFocus={() => opener.current}
      />
    </div>
  );
}
