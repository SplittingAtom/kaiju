"use client";

import {
  AppWindowIcon,
  BotIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileTypeIcon,
  GlobeIcon,
  NotebookPenIcon,
  SparklesIcon,
  WandSparklesIcon,
  WorkflowIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import {
  canvasTabKind,
  hiddenTabCount,
  tabOverlapPx,
  tabsRightOf,
  type CanvasTabKind,
} from "../../lib/chat/canvas-tab-kind";
import { copyText } from "../../lib/clipboard";
import { tabDomId } from "../../lib/files/preview";
import { IconAction } from "../shell/icon-action";
import { chatPortalContainer } from "../ui/chat-portal";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import styles from "./canvas-tab-strip.module.css";

export interface CanvasTabView {
  readonly id: string;
  readonly title: string;
  /** The icon before the title (CT-3); from the id when not given. */
  readonly kind?: CanvasTabKind | undefined;
  /** The full path or name (CT-3); the title when not given. */
  readonly tooltip?: string | undefined;
  /** Unsaved changes (CT-4): a dot in the close icon's place, and "unsaved" in the tab's name. */
  readonly dirty?: boolean | undefined;
  /** "Copy path" or "Copy link" in the tab menu (CT-6), for items that have one. */
  readonly copy?: { readonly label: string; readonly text: string } | undefined;
}

export const artifactTabId = (id: string) => `kaiju-artifact-tab-${tabDomId(id)}`;
export const artifactTabpanelId = (id: string) => `kaiju-artifact-tabpanel-${tabDomId(id)}`;

const KIND_ICONS: Readonly<Record<CanvasTabKind, LucideIcon>> = {
  file: FileIcon,
  code: FileCodeIcon,
  markdown: FileTextIcon,
  table: FileSpreadsheetIcon,
  pdf: FileTypeIcon,
  image: FileImageIcon,
  html: GlobeIcon,
  diagram: WorkflowIcon,
  note: NotebookPenIcon,
  skill: WandSparklesIcon,
  agent: BotIcon,
  app: AppWindowIcon,
  artifact: SparklesIcon,
};

const MENU = "bg-background text-foreground z-50 min-w-44 rounded-lg border p-1 text-sm shadow-md";
const ITEM =
  "hover:bg-muted focus:bg-muted flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50";

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The canvas's tabs (CE6, KOBE-200) as overlapping cards (KOBE-1132, CT-1..CT-6): WAI-ARIA tabs
 * with automatic activation, one tab stop; Arrow keys, Home and End move, Delete closes the
 * focused tab, Shift+F10 (or the Menu key, or a right-click or long press) opens its menu. Each
 * card's close icon is out of the tab order. When cards no longer fit at their minimum width the
 * strip scrolls, the selected card kept in view, and "… N more" lists every tab.
 */
export function CanvasTabStrip({
  tabs,
  active,
  onSelect,
  onClose,
}: {
  readonly tabs: readonly CanvasTabView[];
  readonly active: string;
  onSelect(id: string): void;
  onClose(id: string): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  /**
   * Set by the strip's own keys, close icons and menus, only when they change the tabs: the new
   * active tab takes focus. Never left set, or a later auto-open would take focus from the composer.
   */
  const refocus = useRef(false);
  const focusSelected = useCallback(() => {
    list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    focusSelected();
  }, [active, tabs.length, focusSelected]);

  // CT-2: the selected card stays in view.
  useEffect(() => {
    const strip = list.current;
    const el = cards.current.get(active);
    if (!strip || !el) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = right - strip.clientWidth;
  }, [active, tabs.length]);

  const hidden = useHiddenCount(list, tabs.length);
  useSlideOnClose(cards, tabs);

  const [copied, setCopied] = useState("");
  const close = (id: string) => {
    refocus.current = true;
    onClose(id);
  };
  const closeMany = (ids: readonly string[], keep: string) => {
    refocus.current = true;
    for (const id of ids) onClose(id);
    if (ids.includes(active)) onSelect(keep);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const target: Readonly<Record<string, number>> = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    };
    const tab = tabs[index];
    if (e.key === "Delete" && tab) {
      e.preventDefault();
      close(tab.id);
      return;
    }
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      e.currentTarget.dispatchEvent(
        new window.MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 8,
          clientY: rect.bottom,
        }),
      );
      return;
    }
    const next = target[e.key] === undefined ? undefined : tabs[target[e.key] ?? 0];
    if (!next) return;
    e.preventDefault();
    if (next.id === active) return;
    refocus.current = true;
    onSelect(next.id);
  };

  const ids = tabs.map((t) => t.id);
  const overlap = { "--kaiju-tab-overlap": `${tabOverlapPx(tabs.length)}px` } as CSSProperties;
  return (
    <div className={styles.strip}>
      <div
        ref={list}
        role="tablist"
        aria-label="Open artifacts"
        className={styles.list}
        style={overlap}
      >
        {tabs.map((tab, index) => {
          const selected = tab.id === active;
          const kind = tab.kind ?? canvasTabKind(tab.id);
          const Icon = KIND_ICONS[kind];
          const right = tabsRightOf(ids, tab.id);
          return (
            <ContextMenu.Root key={tab.id}>
              <ContextMenu.Trigger asChild>
                <div
                  ref={(el) => {
                    if (el) cards.current.set(tab.id, el);
                    else cards.current.delete(tab.id);
                  }}
                  className={styles.card}
                  data-kaiju-tab-card=""
                  data-selected={selected ? "" : undefined}
                  data-dirty={tab.dirty ? "" : undefined}
                  style={{ zIndex: selected ? tabs.length + 1 : tabs.length - index }}
                  onMouseDown={(e: MouseEvent) => {
                    if (e.button === 1) e.preventDefault(); // no autoscroll
                  }}
                  onAuxClick={(e: MouseEvent) => {
                    if (e.button !== 1) return;
                    e.preventDefault();
                    close(tab.id);
                  }}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        role="tab"
                        id={artifactTabId(tab.id)}
                        aria-selected={selected}
                        aria-label={tab.dirty ? `${tab.title}, unsaved` : undefined}
                        aria-controls={artifactTabpanelId(tab.id)}
                        aria-keyshortcuts="Delete Shift+F10"
                        tabIndex={selected ? 0 : -1}
                        className={styles.tab}
                        onClick={() => onSelect(tab.id)}
                        onKeyDown={(e) => onKeyDown(e, index)}
                      >
                        <Icon aria-hidden className={styles.icon} data-tab-kind={kind} />
                        <span className={styles.title}>{tab.title}</span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{tab.tooltip ?? tab.title}</TooltipContent>
                  </Tooltip>
                  <IconAction
                    command="artifact-close"
                    label={`Close ${tab.title}`}
                    size="sm"
                    tabIndex={-1}
                    tooltip={false}
                    className={styles.close}
                    onClick={() => close(tab.id)}
                  >
                    <XIcon aria-hidden className={styles.x} />
                    {tab.dirty && <span aria-hidden className={styles.dot} data-unsaved-dot="" />}
                  </IconAction>
                </div>
              </ContextMenu.Trigger>
              <ContextMenu.Portal container={chatPortalContainer()}>
                <ContextMenu.Content
                  data-kaiju-portal
                  className={MENU}
                  aria-label={`${tab.title} tab`}
                  onCloseAutoFocus={(e) => {
                    e.preventDefault();
                    focusSelected();
                  }}
                >
                  <ContextMenu.Item className={ITEM} onSelect={() => close(tab.id)}>
                    Close
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className={ITEM}
                    disabled={tabs.length < 2}
                    onSelect={() =>
                      closeMany(
                        ids.filter((id) => id !== tab.id),
                        tab.id,
                      )
                    }
                  >
                    Close others
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className={ITEM}
                    disabled={right.length === 0}
                    onSelect={() => closeMany(right, tab.id)}
                  >
                    Close to the right
                  </ContextMenu.Item>
                  {tab.copy && (
                    <>
                      <ContextMenu.Separator className="bg-border my-1 h-px" />
                      <ContextMenu.Item
                        className={ITEM}
                        onSelect={() => {
                          const what = tab.copy?.label === "Copy link" ? "link" : "path";
                          void copyText(tab.copy?.text ?? "").then(
                            () => setCopied(`Copied the ${what} of ${tab.title}.`),
                            () => setCopied(`Could not copy the ${what} of ${tab.title}.`),
                          );
                        }}
                      >
                        {tab.copy.label}
                      </ContextMenu.Item>
                    </>
                  )}
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          );
        })}
      </div>
      {hidden > 0 && <MoreTabs tabs={tabs} active={active} hidden={hidden} onSelect={onSelect} />}
      <span role="status" className="sr-only">
        {copied}
      </span>
    </div>
  );
}

/** CT-2: "… N more", a menu of every tab (the selected one checked). */
function MoreTabs({
  tabs,
  active,
  hidden,
  onSelect,
}: {
  readonly tabs: readonly CanvasTabView[];
  readonly active: string;
  readonly hidden: number;
  onSelect(id: string): void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={styles.more} aria-label={`… ${hidden} more tabs`}>
        … {hidden} more
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={chatPortalContainer()}>
        <DropdownMenu.Content
          data-kaiju-portal
          align="end"
          sideOffset={4}
          className={`${MENU} max-h-80 overflow-y-auto`}
          // Radix labels the menu by its trigger ("… N more tabs"), which wins over aria-label:
          // the menu gets its own name instead (KOBE-1151).
          aria-labelledby={undefined}
          aria-label="All open tabs"
        >
          <DropdownMenu.RadioGroup value={active} onValueChange={onSelect}>
            {tabs.map((tab) => {
              const Icon = KIND_ICONS[tab.kind ?? canvasTabKind(tab.id)];
              return (
                <DropdownMenu.RadioItem key={tab.id} value={tab.id} className={ITEM}>
                  <Icon aria-hidden className="text-icon size-4 shrink-0" />
                  {tab.title}
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** How many cards are scrolled out of the strip's view, kept current on scroll and resize. */
function useHiddenCount(list: RefObject<HTMLDivElement | null>, count: number): number {
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    const strip = list.current;
    if (!strip) return;
    const measure = () => {
      const box = strip.getBoundingClientRect();
      const rects = [...strip.children].map((c) => c.getBoundingClientRect());
      setHidden(hiddenTabCount(box, rects));
    };
    measure();
    strip.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [list, count]);
  return hidden;
}

/** CT-5: on a close, the cards that moved slide from where they were (none under reduced motion). */
function useSlideOnClose(
  cards: RefObject<Map<string, HTMLDivElement>>,
  tabs: readonly CanvasTabView[],
) {
  const lefts = useRef(new Map<string, number>());
  const key = tabs.map((t) => t.id).join("\n");
  useLayoutEffect(() => {
    const before = lefts.current;
    const now = new Map<string, number>();
    for (const [id, el] of cards.current) now.set(id, el.offsetLeft);
    const closed = [...before.keys()].some((id) => !now.has(id));
    if (closed && !reducedMotion()) {
      for (const [id, el] of cards.current) {
        const was = before.get(id);
        const dx = was === undefined ? 0 : was - (now.get(id) ?? was);
        if (dx === 0 || typeof el.animate !== "function") continue;
        el.animate([{ translate: `${dx}px 0` }, { translate: "0 0" }], {
          duration: 120,
          easing: "ease-out",
        });
      }
    }
    lefts.current = now;
  }, [cards, key]);
}
