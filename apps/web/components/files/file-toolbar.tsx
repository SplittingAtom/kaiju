"use client";

/**
 * The artifact column's file toolbar (KOBE-970): one row of fixed height under the tab strip,
 * never wrapping, with the tools of the open file's kind in groups (file, view, the viewer's
 * own), status chips on the right and a More (⋯) menu. A ResizeObserver measures the row; when
 * the tools do not fit, the lowest-ranked ones fold into More one by one (`foldTools`), so Save,
 * the Rendered/Raw switch and a running kernel's Interrupt stay in the row.
 *
 * WAI-ARIA toolbar pattern: one Tab stop (roving tabindex); Left and Right move between the
 * controls (wrapping), Home and End go to the first and last. In a text field the arrows stay
 * with the field.
 */
import { MoreHorizontalIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  foldTools,
  toolsOf,
  toolsShape,
  type FoldItem,
  type Tool,
  type ToolGroup,
} from "../../lib/files/toolbar";
import { TOOLTIP_DELAY_MS } from "../shell/icon-action";
import { chatPortalContainer } from "../ui/chat-portal";
import { TooltipProvider } from "../ui/tooltip";
import {
  hasMenuEntry,
  MENU,
  MenuEntry,
  stopsOf,
  TOOL,
  ToolControl,
  ToolFace,
  type Stop,
} from "./toolbar-tools";

/** `gap-1` between controls, and a separator (`mx-1 w-px`) with its gap. */
const GAP = 4;
const SEPARATOR = 13;
/** The More button (`w-7`). */
const MORE_WIDTH = 28;
/** The row's inline padding (`px-1`), both sides. */
const PADDING = 8;
const MORE_ID = "more";
const NONE: ReadonlySet<string> = new Set();

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

const widthOf = (el: Element | null | undefined) => el?.getBoundingClientRect().width ?? 0;

/**
 * The tools to fold: each foldable tool's width comes from the hidden layer (where it always is),
 * every other tool's from the row. A row with no width yet (a hidden tab) folds nothing.
 */
function useFold(
  row: RefObject<HTMLDivElement | null>,
  layer: RefObject<HTMLDivElement | null>,
  status: RefObject<HTMLSpanElement | null>,
  groups: readonly ToolGroup[],
): ReadonlySet<string> {
  const [folded, setFolded] = useState<ReadonlySet<string>>(NONE);
  const latest = useRef(groups);
  latest.current = groups;
  const measure = useCallback(() => {
    const total = widthOf(row.current);
    if (total <= 0) {
      setFolded((f) => (f.size === 0 ? f : NONE));
      return;
    }
    const find = (root: HTMLElement | null, id: string) =>
      root?.querySelector(`[data-measure-id="${CSS.escape(id)}"]`);
    const items: FoldItem[] = latest.current.flatMap((g) =>
      g.tools.map((t) => ({
        id: t.id,
        group: g.id,
        fold: t.fold,
        unit: t.unit,
        width: widthOf(find(t.fold === undefined ? row.current : layer.current, t.id)),
      })),
    );
    const statusWidth = widthOf(status.current);
    const available = total - PADDING - (statusWidth > 0 ? statusWidth + GAP : 0);
    const next = foldTools(items, {
      available,
      more: MORE_WIDTH,
      gap: GAP,
      separator: SEPARATOR,
    });
    setFolded((f) => (sameSet(f, next) ? f : next));
  }, [row, layer, status]);
  const shape = toolsShape(groups);
  useLayoutEffect(measure, [measure, shape]);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    for (const el of [row.current, layer.current, status.current]) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  return folded;
}

function MoreMenu({ tools, stop }: { readonly tools: readonly Tool[]; readonly stop: Stop }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-kaiju-tool={MORE_ID}
          tabIndex={stop.tabIndex}
          aria-label="More file actions"
          title="More file actions"
          className={`${TOOL} w-7 shrink-0 px-0`}
          onFocus={() => stop.onFocus(MORE_ID)}
        >
          <MoreHorizontalIcon aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={chatPortalContainer()}>
        <DropdownMenu.Content data-kaiju-portal align="end" sideOffset={4} className={MENU}>
          {tools.map((tool) => (
            <MenuEntry key={tool.id} tool={tool} />
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const MOVES: Record<string, (at: number, n: number) => number> = {
  ArrowRight: (at, n) => (at + 1) % n,
  ArrowLeft: (at, n) => (at - 1 + n) % n,
  Home: () => 0,
  End: (_at, n) => n - 1,
};

const focusStop = (row: HTMLElement | null, id: string) =>
  row?.querySelector<HTMLElement>(`[data-kaiju-tool="${CSS.escape(id)}"]`)?.focus();

/**
 * Roving tabindex over the row's stops. When the focused control folds into More or goes away
 * (the preview's tools leave with Rendered), focus moves to More, or to the first stop without
 * one, instead of dropping to the page.
 */
function useRoving(row: RefObject<HTMLDivElement | null>, stops: readonly string[]) {
  const [active, setActive] = useState<string | null>(null);
  const current = active !== null && stops.includes(active) ? active : (stops[0] ?? null);
  // Whether focus is in the row; a control removed while focused leaves it true.
  const inside = useRef(false);
  useLayoutEffect(() => {
    if (!inside.current || active === null || stops.includes(active)) return;
    const focused = document.activeElement;
    // Focus is somewhere else (the menu, the page): leave it there.
    if (focused && focused !== document.body) return;
    const next = stops.includes(MORE_ID) ? MORE_ID : stops[0];
    if (next === undefined) return;
    setActive(next);
    focusStop(row.current, next);
  });
  const focusEvents = {
    onFocus: () => {
      inside.current = true;
    },
    onBlur: (e: FocusEvent<HTMLDivElement>) => {
      const to = e.relatedTarget as Node | null;
      if (to !== null) {
        inside.current = row.current?.contains(to) ?? false;
        return;
      }
      // No new target: the member left for the page, or the control was removed. A removed
      // control is no longer connected once the commit is done.
      const from = e.target;
      queueMicrotask(() => {
        if (from.isConnected) inside.current = false;
      });
    },
  };
  const stop = (id: string): Stop => ({
    tabIndex: id === current ? 0 : -1,
    onFocus: setActive,
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = MOVES[e.key];
    if (!move || stops.length === 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true']")) return;
    const from = target.closest<HTMLElement>("[data-kaiju-tool]")?.dataset.kaijuTool;
    if (from === undefined) return;
    e.preventDefault();
    const next = stops[move(Math.max(0, stops.indexOf(from)), stops.length)];
    if (next === undefined) return;
    setActive(next);
    focusStop(row.current, next);
  };
  return { stop, onKeyDown, focusEvents };
}

export interface FileToolbarProps {
  /** The toolbar's accessible name ("notes.md tools"). */
  readonly label: string;
  readonly groups: readonly ToolGroup[];
  /** Status chips at the row's end (the kernel's state, an image's size). */
  readonly status?: ReactNode;
}

export function FileToolbar({ label, groups, status }: FileToolbarProps) {
  const row = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const shown = groups.filter((g) => g.tools.length > 0);
  const folded = useFold(row, layer, statusRef, shown);
  const inRow = shown
    .map((g) => ({ ...g, tools: g.tools.filter((t) => !folded.has(t.id)) }))
    .filter((g) => g.tools.length > 0);
  const inMore = toolsOf(shown).filter((t) => folded.has(t.id) && hasMenuEntry(t));
  const stops = [...toolsOf(inRow).flatMap(stopsOf), ...(inMore.length > 0 ? [MORE_ID] : [])];
  const { stop, onKeyDown, focusEvents } = useRoving(row, stops);
  const foldable = toolsOf(shown).filter((t) => t.fold !== undefined);
  return (
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <div className="relative w-full min-w-0 shrink-0">
        <div
          ref={row}
          role="toolbar"
          aria-label={label}
          aria-orientation="horizontal"
          data-kaiju-file-toolbar=""
          data-kaiju-folded={folded.size}
          className="bg-background flex h-9 min-w-0 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden border-b px-1 [scrollbar-width:thin]"
          onKeyDown={onKeyDown}
          {...focusEvents}
        >
          {inRow.map((g, i) => (
            <Fragment key={g.id}>
              {i > 0 && <span aria-hidden className="bg-border mx-1 h-4 w-px shrink-0" />}
              {g.tools.map((t) => (
                <span key={t.id} data-measure-id={t.id} className="inline-flex shrink-0">
                  <ToolControl tool={t} stop={stop} />
                </span>
              ))}
            </Fragment>
          ))}
          <span
            ref={statusRef}
            className="ms-auto flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap empty:hidden"
          >
            {status}
          </span>
          {inMore.length > 0 && <MoreMenu tools={inMore} stop={stop(MORE_ID)} />}
        </div>
        <div
          ref={layer}
          aria-hidden
          inert
          className="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max gap-1 overflow-hidden"
        >
          {foldable.map((t) => (
            <span key={t.id} data-measure-id={t.id} className="inline-flex shrink-0">
              <ToolFace tool={t} />
            </span>
          ))}
        </div>
      </div>
    </TooltipProvider>
  );
}
