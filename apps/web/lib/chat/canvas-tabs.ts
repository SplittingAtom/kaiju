/**
 * The canvas's tabs and width (CE6, CE7, KOBE-200), kept free of React. The open set and
 * the active tab are remembered per thread in this browser (localStorage, CE6: transient state);
 * missing, blocked or garbled storage reads as no tabs. Every function returns a new value.
 */
import { isAppTab } from "../apps/app-tabs";
import { filePathOfTab, fileTabId } from "../files/preview";
import { isSkillTab } from "../skills/skill-tabs";
import { isAgentTab } from "../agents/agent-tabs";
import { isNoteTab } from "../memory/note-tabs";

export interface CanvasTabs {
  /** Artifact ids and file tab ids (`lib/files/preview.ts`) in order of opening. */
  readonly open: readonly string[];
  /** One of `open`, or null when nothing is open. */
  readonly active: string | null;
}

export const NO_TABS: CanvasTabs = { open: [], active: null };

/** More than this and the oldest tab closes: a thread rarely has this many artifacts. */
export const MAX_TABS = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An artifact id, a workspace file's tab (`file:<path>`, KOBE-268), a skill builder's
 * (`skill:<draftId>`, KOBE-963), an agent builder's (`agent:<agentId>`, KOBE-1035) or a memory
 * note's (`note:<docId>`, KOBE-1053).
 */
const isTabId = (id: string) =>
  UUID.test(id) || filePathOfTab(id) !== null || isSkillTab(id) || isAgentTab(id) || isNoteTab(id);

/** Opens `id` (at the end, unless it is open already) and makes it active. */
export function openTab(tabs: CanvasTabs, id: string): CanvasTabs {
  if (tabs.open.includes(id)) return tabs.active === id ? tabs : { ...tabs, active: id };
  const open = [...tabs.open, id];
  return { open: open.slice(Math.max(0, open.length - MAX_TABS)), active: id };
}

/**
 * Opens `id` beside the others without taking the active place (KOBE-531: an older app placed in
 * the canvas); it becomes active only when nothing is.
 */
export function addTab(tabs: CanvasTabs, id: string): CanvasTabs {
  if (tabs.open.includes(id)) return tabs;
  const open = [...tabs.open, id];
  const kept = open.slice(Math.max(0, open.length - MAX_TABS));
  const active = tabs.active !== null && kept.includes(tabs.active) ? tabs.active : id;
  return { open: kept, active };
}

export function activateTab(tabs: CanvasTabs, id: string): CanvasTabs {
  return tabs.open.includes(id) && tabs.active !== id ? { ...tabs, active: id } : tabs;
}

/** Closes `id`; when it was active, its right neighbour (or else its left) becomes active. */
export function closeTab(tabs: CanvasTabs, id: string): CanvasTabs {
  const index = tabs.open.indexOf(id);
  if (index < 0) return tabs;
  const open = tabs.open.filter((t) => t !== id);
  if (tabs.active !== id) return { ...tabs, open };
  return { open, active: open[Math.min(index, open.length - 1)] ?? null };
}

/**
 * Drops tabs of artifacts that no longer exist (the thread's list is the record). File tabs
 * (KOBE-268) are not the list's: the file viewer drops one when its file is gone.
 */
export function retainTabs(tabs: CanvasTabs, existing: ReadonlySet<string>): CanvasTabs {
  // App tabs (KOBE-438) are not the list's either: they close with their card. Nor skill
  // builders (KOBE-963) or agent builders (KOBE-1035): the builder closes its tab when its draft
  // is gone. Nor memory notes (KOBE-1053): the note tab says when its note is gone.
  const open = tabs.open.filter(
    (id) =>
      existing.has(id) ||
      filePathOfTab(id) !== null ||
      isAppTab(id) ||
      isSkillTab(id) ||
      isAgentTab(id) ||
      isNoteTab(id),
  );
  if (open.length === tabs.open.length) return tabs;
  return normalise(open, tabs.active);
}

/**
 * A workspace file or folder moved from `from` to `to` (KOBE-304): its file tabs follow, keeping
 * their place and whether they are active. A tab that would duplicate one already open merges. The
 * tabs of the paths in `stay` keep their unsaved text at the old path (`EditDraftStore.move`).
 */
export function retargetFileTabs(
  tabs: CanvasTabs,
  from: string,
  to: string,
  stay?: ReadonlySet<string>,
): CanvasTabs {
  const map = (id: string) => {
    const path = filePathOfTab(id);
    if (path === null || (path !== from && !path.startsWith(`${from}/`))) return id;
    if (stay?.has(path)) return id;
    return fileTabId(`${to}${path.slice(from.length)}`);
  };
  const open = [...new Set(tabs.open.map(map))];
  const active = tabs.active === null ? null : map(tabs.active);
  if (open.every((id, i) => id === tabs.open[i]) && open.length === tabs.open.length) return tabs;
  return normalise(open, active);
}

function normalise(open: readonly string[], active: unknown): CanvasTabs {
  if (open.length === 0) return NO_TABS;
  const kept = typeof active === "string" && open.includes(active) ? active : open.at(-1);
  return { open, active: kept ?? null };
}

/**
 * Persisted name (KOBE-1131): the canvas was "the canvas" when this key was chosen, and
 * browsers keep tabs under it, so it keeps the old name (renaming it would lose every member's
 * open tabs).
 */
export const TABS_KEY_PREFIX = "kaiju.artifactTabs:";

export function tabsKey(teamId: string, threadId: string): string {
  return `${TABS_KEY_PREFIX}${teamId}:${threadId}`;
}

/** The remembered tabs of one thread; anything unreadable is no tabs. */
export function readTabs(key: string): CanvasTabs {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return NO_TABS; // storage blocked
  }
  if (raw === null) return NO_TABS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return NO_TABS;
  }
  if (typeof value !== "object" || value === null) return NO_TABS;
  const { open, active } = value as Record<string, unknown>;
  if (!Array.isArray(open)) return NO_TABS;
  const ids = [
    ...new Set(open.filter((id): id is string => typeof id === "string" && isTabId(id))),
  ];
  return normalise(ids.slice(Math.max(0, ids.length - MAX_TABS)), active);
}

/** Remembers a thread's tabs; no tabs forgets the thread. Blocked storage is ignored. */
export function writeTabs(key: string, tabs: CanvasTabs): void {
  // An expanded app (KOBE-438) is transient: it is never remembered.
  const open = tabs.open.filter((id) => !isAppTab(id));
  const active =
    tabs.active !== null && isAppTab(tabs.active) ? (open.at(-1) ?? null) : tabs.active;
  try {
    if (open.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ open, active }));
  } catch {
    // Storage blocked or full: the tabs last for this page only.
  }
}

/** CE7: the canvas never under 360 px, the conversation never under 400 px. */
export const CANVAS_FLOOR_PX = 360;
export const CONVERSATION_FLOOR_PX = 400;

/** The shell grid's custom property for a dragged width (`components/shell/shell.module.css`). */
export const CANVAS_WIDTH_VAR = "--kaiju-canvas-width";

/** The widest the canvas may be when the two columns share `available` px. */
export function maxCanvasWidth(available: number): number {
  return Math.max(CANVAS_FLOOR_PX, Math.round(available) - CONVERSATION_FLOOR_PX);
}

/**
 * A width that holds both floors in `available` px (the space right of the rail). When the two
 * floors don't both fit, the artifact floor wins here; A5 (KOBE-201) turns the column into an
 * overlay sheet at those widths.
 */
export function clampCanvasWidth(width: number, available: number): number {
  const max = maxCanvasWidth(available);
  if (!Number.isFinite(width)) return Math.max(CANVAS_FLOOR_PX, Math.min(max, available / 2));
  return Math.round(Math.min(max, Math.max(CANVAS_FLOOR_PX, width)));
}
