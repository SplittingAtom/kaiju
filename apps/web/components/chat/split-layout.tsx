"use client";

/**
 * The conversation column's panes laid out (split conversations SC-B, KOBE-917): stacked or side
 * by side with a draggable divider, or, below 820 px, one pane on screen (the other mounted but
 * hidden, so its run and draft carry on). A thread dragged from the Threads panel opens in split
 * when dropped on the second pane's half, or in the first pane on the other half.
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import { SPLIT_SHARE_BOUNDS } from "@kaiju/protocol";
import { carriesThread, THREAD_DRAG_TYPE } from "../../lib/chat/organize";
import { clampShare, dropOpensSplit, type SplitArrangement } from "../../lib/chat/split-layout";
import { useColumns } from "../shell/column-state";
import { useSplitter, type SplitterRange } from "../shell/use-splitter";
import { useSplit, type SplitApi } from "./split-state";

const FIRST_VAR = "--kaiju-split-first";
const HALF = 0.5;
const KEY_STEP = 0.05;

function container(handle: HTMLElement | null): HTMLElement | null {
  return handle?.closest<HTMLElement>("[data-kaiju-split]") ?? null;
}

function lengthOf(box: DOMRect, arrangement: SplitArrangement): number {
  return arrangement === "stacked" ? box.height : box.width;
}

/**
 * The divider between the panes: a focusable window splitter (`use-splitter.ts`, as the artifact
 * column's edge) whose value is the first pane's size in px. Drag it, or use the arrow keys (Up
 * and Down stacked, Left and Right side by side), Home and End; Enter or a double-click goes back
 * to half and half. A drag commits once, on release; the share is saved for the window band.
 */
function SplitDivider({
  split,
  arrangement,
}: {
  readonly split: SplitApi;
  readonly arrangement: SplitArrangement;
}) {
  const stacked = arrangement === "stacked";
  const measure = (handle: HTMLElement | null): SplitterRange | null => {
    const box = container(handle)?.getBoundingClientRect();
    if (!box) return null;
    const length = lengthOf(box, arrangement);
    const first = container(handle)?.querySelector<HTMLElement>(
      ":scope > [data-kaiju-split-pane='primary']",
    );
    const value = first ? lengthOf(first.getBoundingClientRect(), arrangement) : length * HALF;
    return {
      value,
      min: Math.round(length * SPLIT_SHARE_BOUNDS.min),
      max: Math.round(length * SPLIT_SHARE_BOUNDS.max),
    };
  };
  const total = (handle: HTMLElement | null) => {
    const box = container(handle)?.getBoundingClientRect();
    return box ? Math.max(1, lengthOf(box, arrangement)) : 1;
  };
  const handle = useRef<HTMLElement | null>(null);
  const splitter = useSplitter({
    measure,
    observe: (h) => {
      const c = container(h);
      return c ? [c] : [];
    },
    pointerValue: (client, h) => {
      const box = container(h)?.getBoundingClientRect();
      if (!box) return null;
      return client - (stacked ? box.top : box.left);
    },
    preview: (px, h) => container(h)?.style.setProperty(FIRST_VAR, `${px}px`),
    commit: (px) => split.commitShare(clampShare(px / total(handle.current))),
    reset: () => split.commitShare(HALF),
    revert: () => container(handle.current)?.style.removeProperty(FIRST_VAR),
    step: Math.max(1, Math.round(total(handle.current) * KEY_STEP)),
    fallback: { value: 0, min: 0, max: 0 },
    orientation: stacked ? "horizontal" : "vertical",
  });
  useEffect(() => {
    handle.current = splitter.ref.current;
  });
  return (
    <div
      {...splitter}
      aria-label="Resize the two conversations"
      data-kaiju-split-divider=""
      className={
        stacked
          ? "bg-border hover:bg-primary focus-visible:bg-primary h-1.5 shrink-0 cursor-row-resize touch-none focus-visible:outline-none"
          : "bg-border hover:bg-primary focus-visible:bg-primary w-1.5 shrink-0 cursor-col-resize touch-none focus-visible:outline-none"
      }
    />
  );
}

/** Where a thread being dragged over the column would open. */
type DropTarget = "primary" | "secondary" | null;

function useThreadDrop(split: SplitApi | null, arrangement: SplitArrangement) {
  const [target, setTarget] = useState<DropTarget>(null);
  const over = (e: DragEvent<HTMLElement>) => {
    if (split === null || !carriesThread(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const box = e.currentTarget.getBoundingClientRect();
    const second = dropOpensSplit(box, { x: e.clientX, y: e.clientY }, arrangement);
    setTarget(second ? "secondary" : "primary");
  };
  const leave = (e: DragEvent<HTMLElement>) => {
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    setTarget(null);
  };
  const drop = (e: DragEvent<HTMLElement>) => {
    const id = e.dataTransfer.getData(THREAD_DRAG_TYPE);
    const at = target;
    setTarget(null);
    if (split === null || id === "") return;
    e.preventDefault();
    if (at === "primary") split.openInFirst(id);
    else split.openInSplit(id);
  };
  return { target, handlers: { onDragOver: over, onDragLeave: leave, onDrop: drop } };
}

/** The half a dragged thread would open in, named. */
function DropHint({
  target,
  arrangement,
}: {
  readonly target: DropTarget;
  readonly arrangement: SplitArrangement;
}) {
  if (target === null) return null;
  const stacked = arrangement === "stacked";
  const place =
    target === "secondary"
      ? stacked
        ? "inset-x-0 bottom-0 h-1/2"
        : "inset-y-0 right-0 w-1/2"
      : stacked
        ? "inset-x-0 top-0 h-1/2"
        : "inset-y-0 left-0 w-1/2";
  return (
    <div
      aria-hidden
      data-kaiju-split-drop={target}
      className={`border-primary bg-primary/10 text-foreground pointer-events-none absolute z-20 flex items-center justify-center rounded-lg border-2 border-dashed text-sm font-medium ${place}`}
    >
      {target === "secondary" ? "Open in split" : "Open here"}
    </div>
  );
}

const PANE_BOX = "flex min-h-0 min-w-0 flex-col";
/** A collapsed pane's strip beside the open one: as wide as the column's (KOBE-913). */
const STRIP_PX = 48;

type PaneName = "primary" | "secondary";

/**
 * Each pane's box style (KOBE-918): one collapsed is a strip at the right whatever the
 * arrangement and the other takes the column; both collapsed are two strips, stacked, sharing
 * the (collapsed) column's height.
 */
function paneStyle(
  pane: PaneName,
  folded: Readonly<Record<PaneName, boolean>>,
  laidOut: boolean,
): CSSProperties {
  const both = folded.primary && folded.secondary;
  const one = folded.primary !== folded.secondary;
  if (both) return { flex: "1 1 0" };
  if (one) return folded[pane] ? { flex: `0 0 ${STRIP_PX}px`, order: 1 } : { flex: "1 1 0" };
  return pane === "primary" && laidOut ? { flex: `0 0 var(${FIRST_VAR})` } : { flex: "1 1 0" };
}

/** A line between a strip and its neighbour: the open pane's edge, or the other strip. */
function edge(pane: PaneName, folded: Readonly<Record<PaneName, boolean>>): string {
  if (folded.primary && folded.secondary)
    return pane === "secondary" ? "border-border border-t" : "";
  return folded[pane] ? "border-border border-s" : "";
}

const NONE_FOLDED: Readonly<Record<PaneName, boolean>> = { primary: false, secondary: false };

/**
 * The column's one or two panes. `second` null: no second pane. In the switcher view (below
 * 820 px) only the focused pane is on screen.
 */
export function SplitColumn({
  first,
  second,
}: {
  readonly first: ReactNode;
  readonly second: ReactNode | null;
}) {
  const split = useSplit();
  const view = split?.view;
  const arrangement: SplitArrangement = view?.kind === "split" ? view.arrangement : "stacked";
  const { target, handlers } = useThreadDrop(split, arrangement);
  const two = second !== null;
  const switcher = view?.kind === "switcher";
  const laidOut = two && !switcher;
  const share = view?.kind === "split" ? view.share : HALF;
  const shown = (pane: PaneName) => !two || !switcher || split?.focused === pane;
  const style = laidOut ? ({ [FIRST_VAR]: `${share * 100}%` } as CSSProperties) : undefined;
  // SC-C (KOBE-918): collapsed panes (none outside the laid-out split).
  const columns = useColumns();
  const folded = laidOut && columns ? columns.panes : NONE_FOLDED;
  const both = folded.primary && folded.secondary;
  const one = folded.primary !== folded.secondary;
  const row = one || (laidOut && !both && arrangement === "side_by_side");
  const collapsedAttr = both
    ? "both"
    : folded.primary
      ? "primary"
      : folded.secondary
        ? "secondary"
        : undefined;
  return (
    <div
      data-kaiju-split={two ? (switcher ? "switcher" : arrangement) : "single"}
      data-kaiju-split-collapsed={collapsedAttr}
      className={`relative flex min-h-0 min-w-0 flex-1 ${row ? "flex-row" : "flex-col"}`}
      style={style}
      {...handlers}
    >
      <div
        data-kaiju-split-pane="primary"
        className={`${shown("primary") ? PANE_BOX : `${PANE_BOX} hidden`} ${edge("primary", folded)}`}
        hidden={!shown("primary")}
        style={paneStyle("primary", folded, laidOut)}
      >
        {first}
      </div>
      {laidOut && split && !one && !both && (
        <SplitDivider key={arrangement} split={split} arrangement={arrangement} />
      )}
      {two && (
        <div
          data-kaiju-split-pane="secondary"
          className={`${shown("secondary") ? PANE_BOX : `${PANE_BOX} hidden`} ${edge("secondary", folded)}`}
          hidden={!shown("secondary")}
          style={paneStyle("secondary", folded, laidOut)}
        >
          {second}
        </div>
      )}
      <DropHint target={target} arrangement={arrangement} />
    </div>
  );
}

/** A band no thinner than this where the panel leaves the column no margin (under 820 px). */
const MIN_BAND_PX = 40;

/** Where the band goes (fixed): the column's edge, as deep as the panel's margin there. */
export function bandBox(
  column: DOMRect,
  panel: DOMRect | null,
  side: boolean,
): CSSProperties {
  if (side) {
    const margin = panel === null ? 0 : column.right - panel.right;
    const width = Math.max(MIN_BAND_PX, Math.round(margin));
    return { top: column.top, height: column.height, left: column.right - width, width };
  }
  const margin = panel === null ? 0 : column.bottom - panel.bottom;
  const height = Math.max(MIN_BAND_PX, Math.round(margin));
  return { left: column.left, width: column.width, top: column.bottom - height, height };
}

interface BandRects {
  readonly column: DOMRect;
  readonly panel: DOMRect | null;
}

function measureBand(): BandRects | null {
  const column = document.getElementById("kaiju-chat-main")?.getBoundingClientRect();
  if (column === undefined) return null;
  const panel = document.querySelector("[data-kaiju-panel='threads']")?.getBoundingClientRect();
  return { column, panel: panel ?? null };
}

const sameRect = (a: DOMRect | null, b: DOMRect | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);

/**
 * The column and the panel while a thread is dragged (KOBE-940): measured at the drag's start
 * and again on a window resize or a drag moving over the page (a frame at most apart), so the band
 * follows the column when the artifact column opens or the window crosses a width mid-drag.
 * Ends with the drag, or with the next press when the browser lost the drag's end (its row went
 * away), so the band never stays over the column.
 */
function useDragRects(): readonly [BandRects | null, () => void] {
  const [rects, setRects] = useState<BandRects | null>(null);
  const dragging = useRef(false);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (!dragging.current) return;
      const next = measureBand();
      setRects((prev) =>
        prev !== null &&
        next !== null &&
        sameRect(prev.column, next.column) &&
        sameRect(prev.panel, next.panel)
          ? prev
          : next,
      );
    };
    const later = () => {
      if (dragging.current && frame === 0) frame = requestAnimationFrame(measure);
    };
    const start = (e: globalThis.DragEvent) => {
      if (!carriesThread(e.dataTransfer)) return;
      dragging.current = true;
      measure();
    };
    const end = () => {
      dragging.current = false;
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      setRects(null);
    };
    const listeners: readonly (readonly [EventTarget, string, EventListener])[] = [
      [document, "dragstart", start as EventListener],
      [document, "dragend", end],
      [document, "drop", end],
      [document, "pointerdown", end],
      [document, "dragover", later],
      [window, "resize", later],
    ];
    for (const [target, type, fn] of listeners) target.addEventListener(type, fn, true);
    return () => {
      for (const [target, type, fn] of listeners) target.removeEventListener(type, fn, true);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, []);
  const stop = () => {
    dragging.current = false;
    setRects(null);
  };
  return [rects, stop];
}

/**
 * While the Threads panel covers the column, a thread dragged out of it can still open in split:
 * a band along the column's lower edge (stacked) or right edge (side by side), over the panel's
 * margin, takes the drop. Shown only while a thread is being dragged; it covers the margin
 * outside the panel (at least 40 px), never the panel's own rows (KOBE-940).
 */
export function SplitDropBand() {
  const split = useSplit();
  const [rects, stop] = useDragRects();
  if (split === null || rects === null) return null;
  const side = split.view.kind === "split" && split.view.arrangement === "side_by_side";
  return (
    <DropBand
      split={split}
      stop={stop}
      style={{ position: "fixed", ...bandBox(rects.column, rects.panel, side) }}
    />
  );
}

/** The band of one drag (its hover state goes with it). */
function DropBand({
  split,
  stop,
  style,
}: {
  readonly split: SplitApi;
  readonly stop: () => void;
  readonly style: CSSProperties;
}) {
  const [over, setOver] = useState(false);
  // Rendered beside the panel, not portalled (only the shell's slots portal): `data-kaiju-portal`
  // keeps it out of the panel's inert sweep, and `fixed` places it over the column.
  return (
    <div
      data-kaiju-portal
      data-kaiju-split-band=""
      style={{ ...style, zIndex: 47 }}
      className={`border-primary text-foreground flex items-center justify-center rounded-lg border-2 border-dashed text-sm font-medium ${over ? "bg-primary/30" : "bg-background/90"}`}
      onDragOver={(e) => {
        if (!carriesThread(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(THREAD_DRAG_TYPE);
        stop();
        if (id === "") return;
        e.preventDefault();
        split.openInSplit(id);
      }}
    >
      Drop here to open in split
    </div>
  );
}
