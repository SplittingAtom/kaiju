"use client";

import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  Activity,
  Bot,
  Database,
  FileText,
  KeyRound,
  Plug,
  Shield,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import type { AuditLogEvent } from "../../../lib/admin/api/audit-log";
import { cn } from "../../../lib/utils";
import { FOCUS_RING } from "../../ui/console";
import { actorLabel, categoryOf, targetSummary } from "./event-text";

/** One dense log line (AL-1). Rows are fixed height so the list can be virtualised. */
export const ROW_PX = 32;
/** Rows drawn beyond the viewport, and how near the end the next page is read. */
const OVERSCAN = 10;
const LOAD_AHEAD = 15;
/** Viewport height used until the list has been measured (and in tests, which have no layout). */
const FALLBACK_HEIGHT = 640;

/** An icon and colour per category group, so the eye finds kinds of events (theme tokens only). */
const GROUPS: readonly (readonly [readonly string[], LucideIcon, string])[] = [
  [["auth", "identity"], KeyRound, "text-status-running"],
  [
    ["governance", "audit", "retention", "policy", "approval", "agent_question"],
    Shield,
    "text-status-attention",
  ],
  [["sandbox", "egress", "platform", "site"], Activity, "text-status-failed"],
  [["mcp", "git", "quick_setup"], Plug, "text-status-done"],
  [["agent", "skill", "registry", "models", "schedule", "run"], Bot, "text-console-accent"],
  [["memory", "project", "workspace"], Database, "text-status-done"],
  [["thread", "thread_folder"], FileText, "text-console-muted"],
  [["team"], Users, "text-console-muted"],
];

function categoryStyle(action: string): readonly [LucideIcon, string] {
  const category = categoryOf(action);
  const group = GROUPS.find(([names]) => names.includes(category));
  return group ? [group[1], group[2]] : [Wrench, "text-console-muted"];
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function rowTime(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "—" : timeFormat.format(date);
}

/** Measures the scroller, standing in a fallback height while it has none (no layout yet). */
function observeWithFallback(
  instance: Virtualizer<HTMLDivElement, Element>,
  cb: (rect: Rect) => void,
) {
  return observeElementRect(instance, (rect) =>
    cb(rect.height > 0 ? rect : { width: rect.width, height: FALLBACK_HEIGHT }),
  );
}

export const rowDomId = (gridId: string, id: string) => `${gridId}-row-${id}`;

/**
 * The audit events as a virtualised grid of one-line rows (KOBE-972): when, who, what, the target
 * in short, and the Workspace on the Site log. One tab stop: the grid itself, whose active row
 * (`aria-activedescendant`) moves with j/k or the arrow keys, Home and End; Enter or a click opens
 * the row. Reading near the end asks for the next page (`onNearEnd`), so the log scrolls on as
 * far as it goes. `onScrolledChange` tells the page whether the list is scrolled away from the
 * top (Follow pauses then).
 */
export function LogList({
  gridId,
  events,
  complete,
  active,
  onActiveChange,
  onOpen,
  onNearEnd,
  onScrolledChange,
  teamName,
  scrollRef,
}: {
  readonly gridId: string;
  readonly events: readonly AuditLogEvent[];
  /** Every event of the view is loaded (no older page). */
  readonly complete: boolean;
  /** Index of the active row. */
  readonly active: number;
  readonly onActiveChange: (index: number) => void;
  readonly onOpen: (index: number) => void;
  readonly onNearEnd: () => void;
  readonly onScrolledChange: (scrolled: boolean) => void;
  /** The Site log's Workspace column; absent in a Workspace's own view. */
  readonly teamName?: (teamId: string | null) => string;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const virtualizer = useVirtualizer({
    count: events.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: OVERSCAN,
    initialRect: { width: 1024, height: FALLBACK_HEIGHT },
    observeElementRect: observeWithFallback,
    // The active row is always drawn, so `aria-activedescendant` never names a missing row,
    // even before the scroll to it has landed.
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      return active >= 0 && active < range.count && !indexes.includes(active)
        ? [...indexes, active].sort((a, b) => a - b)
        : indexes;
    },
  });
  const items = virtualizer.getVirtualItems();
  const last = items.at(-1)?.index ?? -1;
  const nearEnd = useRef(onNearEnd);
  nearEnd.current = onNearEnd;

  useEffect(() => {
    if (!complete && events.length > 0 && last >= events.length - LOAD_AHEAD) nearEnd.current();
  }, [last, events.length, complete]);

  useEffect(() => {
    if (active >= 0 && active < events.length) virtualizer.scrollToIndex(active, { align: "auto" });
  }, [active, events.length, virtualizer]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const move = (to: number) => {
      e.preventDefault();
      onActiveChange(Math.max(0, Math.min(events.length - 1, to)));
    };
    switch (e.key) {
      case "j":
      case "ArrowDown":
        return move(active + 1);
      case "k":
      case "ArrowUp":
        return move(active - 1);
      case "Home":
        return move(0);
      case "End":
        return move(events.length - 1);
      case "PageDown":
        return move(active + 10);
      case "PageUp":
        return move(active - 10);
      case "Enter":
      case " ":
        if (active >= 0 && active < events.length) {
          e.preventDefault();
          onOpen(active);
        }
        return;
    }
  }

  const activeEvent = events[active];
  const site = teamName !== undefined;
  const columns = site
    ? "grid-cols-[10.5rem_minmax(8rem,14rem)_minmax(8rem,12rem)_minmax(10rem,18rem)_1fr]"
    : "grid-cols-[10.5rem_minmax(8rem,14rem)_minmax(10rem,18rem)_1fr]";
  const cell = "truncate px-2";

  return (
    <div
      ref={scrollRef}
      id={gridId}
      role="grid"
      aria-label="Audit events, newest first"
      aria-rowcount={complete ? events.length + 1 : -1}
      aria-colcount={site ? 5 : 4}
      aria-activedescendant={activeEvent ? rowDomId(gridId, activeEvent.id) : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onScroll={(e) => onScrolledChange(e.currentTarget.scrollTop > ROW_PX / 2)}
      data-kaiju-audit-log=""
      className={cn(
        "relative h-[min(70vh,48rem)] overflow-auto rounded-md border border-console-border bg-console-bg font-mono text-xs",
        FOCUS_RING,
      )}
    >
      <div role="rowgroup" className="sticky top-0 z-10 bg-console-panel">
        <div
          role="row"
          aria-rowindex={1}
          className={cn("grid h-8 items-center border-b border-console-border", columns)}
        >
          <div role="columnheader" className={cell}>
            When
          </div>
          <div role="columnheader" className={cell}>
            Who
          </div>
          {site && (
            <div role="columnheader" className={cell}>
              Workspace
            </div>
          )}
          <div role="columnheader" className={cell}>
            Action
          </div>
          <div role="columnheader" className={cell}>
            Target
          </div>
        </div>
      </div>
      <div role="rowgroup" className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {items.map((item) => {
          const e = events[item.index];
          if (!e) return null;
          const [Icon, tone] = categoryStyle(e.action);
          const isActive = item.index === active;
          return (
            <div
              key={e.id}
              id={rowDomId(gridId, e.id)}
              role="row"
              aria-rowindex={item.index + 2}
              aria-selected={isActive}
              data-seq={e.seq}
              onClick={() => {
                onActiveChange(item.index);
                onOpen(item.index);
              }}
              className={cn(
                "absolute top-0 left-0 grid w-full cursor-pointer items-center border-b border-console-border/50 hover:bg-console-panel",
                item.index % 2 === 1 && "bg-console-panel/40",
                isActive && "bg-console-panel outline-2 -outline-offset-2 outline-status-accent",
                columns,
              )}
              style={{ height: ROW_PX, transform: `translateY(${item.start}px)` }}
            >
              <div role="gridcell" className={cell}>
                <time dateTime={e.at} title={e.at}>
                  {rowTime(e.at)}
                </time>
              </div>
              <div role="gridcell" className={cell} title={actorLabel(e)}>
                {actorLabel(e)}
              </div>
              {site && (
                <div role="gridcell" className={cell}>
                  {teamName(e.teamId)}
                </div>
              )}
              <div role="gridcell" className={cn(cell, "flex items-center gap-1.5")}>
                <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
                <span className="truncate">{e.action}</span>
              </div>
              <div role="gridcell" className={cn(cell, "text-console-muted")}>
                {targetSummary(e.target)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
