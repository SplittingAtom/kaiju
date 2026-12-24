"use client";

/**
 * The artifact column's state (CE6, KOBE-200; the panel itself is KOBE-130): the tabs open in the
 * thread on screen, which one is active, the thread's artifacts and the column's width.
 *
 * - Tabs are in order of opening; artifacts the agent creates during a run open by themselves and
 *   become active (without taking focus from the member).
 * - The open set and active tab are remembered per thread in this browser (localStorage,
 *   `use-artifact-tabs.ts`); a thread switch swaps them, and tabs of artifacts the thread no
 *   longer lists are dropped.
 * - The column's width is per user, server-side (CE8, KOBE-202, `lib/shell/preferences.ts`): the
 *   stored width applies once it loads if it still fits this window beside the conversation's
 *   floor (else the default, half the space), and a resize is saved when it is released.
 * - Under 820 px the column is a sheet (CE7, CE8, KOBE-201): it shows when the member opens an
 *   artifact and hides with Back, keeping the tabs; the agent's new artifacts join the tabs
 *   without covering the conversation. The width is neither applied nor saved there.
 * - Workspace files open as tabs too (KOBE-268, `lib/files/preview.ts`: `file:<path>` ids, so they
 *   never collide with artifact ids); one whose file is gone is dropped with a notice.
 * - The files the agent wrote in the thread (KOBE-488, `GET /v1/threads/{id}/files`) are listed
 *   beside its artifacts, for the badge row under the title.
 * - Split conversations (KOBE-947): each pane's thread keeps its own tabs (`use-pane-artifacts.ts`;
 *   the second pane's are read in its own runtime, `SecondPaneArtifacts`), and the column lists
 *   those of the panes on screen (`lib/chat/column-tabs.ts`). Inside a pane (`PaneArtifactScope`)
 *   an open goes to that pane's thread; outside the panes (the rail, the palette, the column
 *   itself) to the focused pane's. Closing a tab closes it in every pane on screen holding it.
 * - A skill draft's builder opens as a tab too (KOBE-963, `lib/skills/skill-tabs.ts`:
 *   `skill:<draftId>`), in the thread it was opened from (SB-D1); a Skills page in the panel over
 *   the chat asks for one with `requestOpenSkill` (it opens in the focused pane's thread).
 * - An agent's builder opens as a tab the same way (KOBE-1035, `lib/agents/agent-tabs.ts`:
 *   `agent:<agentId>`); pages over the chat ask with `requestOpenAgent`.
 */
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { NO_TABS, type ArtifactTabs } from "../../lib/chat/artifact-tabs";
import type { ArtifactSummaryView } from "../../lib/chat/artifacts";
import {
  columnTabs,
  lastMoved,
  PANE_IDS,
  panesHolding,
  type PaneId,
  type PaneTabs,
} from "../../lib/chat/column-tabs";
import type { FileEntry } from "../../lib/files/api";
import { PendingOpens } from "../../lib/chat/pending-opens";
import {
  applyArtifactWidth,
  holdsBothFloors,
  shellGrid,
  spaceRightOfRail,
  useStoredPreference,
  type LayoutPreferences,
} from "../../lib/shell/preferences";
import { artifactAsSheet } from "../../lib/shell/layout";
import { fileTabId } from "../../lib/files/preview";
import { appTabId, isAppTab, type AppTabSpec } from "../../lib/apps/app-tabs";
import { onOpenSkillRequest, skillTabId } from "../../lib/skills/skill-tabs";
import { agentTabId, onOpenAgentRequest } from "../../lib/agents/agent-tabs";
import { noteTabId, onOpenNoteRequest } from "../../lib/memory/note-tabs";
import { useRail } from "../shell/rail-state";
import { useShellBand } from "../shell/shell-band";
import { useChatSession } from "./kaiju-runtime";
import { useFocusedPane } from "./pane-context";
import type { OpenRequest } from "./use-artifact-tabs";
import { useFollowMoves } from "./use-follow-moves";
import { usePaneArtifacts, type PaneArtifacts } from "./use-pane-artifacts";
import type { ArtifactTabsApi } from "./use-artifact-tabs";

export type { OpenRequest };

export interface ArtifactPanelApi {
  /** The active tab's artifact. */
  readonly openId: string | null;
  readonly tabs: ArtifactTabs;
  /** The thread's artifacts; null while they load or when the list could not be read. */
  readonly artifacts: readonly ArtifactSummaryView[] | null;
  /**
   * Workspace files the agent wrote in the thread (KOBE-488), first written first; empty while they
   * load, when the list could not be read, and for anyone but the thread's owner.
   */
  readonly files: readonly FileEntry[];
  /** Titles the run announced (`artifact.created`), for tabs the list doesn't have yet. */
  readonly createdTitles: Readonly<Record<string, string>>;
  /** The column's dragged width in px; null is the default (half the space right of the rail). */
  readonly width: number | null;
  /** Under 820 px: the artifact sheet is showing (the member opened one there). Else false. */
  readonly sheetOpen: boolean;
  /** Back to the conversation: hides the sheet, keeps the tabs. */
  hideSheet(): void;
  /** The member opens an artifact: its tab becomes active and the column takes focus. */
  openArtifact(id: string, version?: number): void;
  /** The member opens a workspace file (KOBE-268): like an artifact, keyed by its path. */
  openFile(path: string, by?: "agent"): void;
  /**
   * Whether a file's editor may take the cursor when it opens (KOBE-802): not for a tab the agent
   * opened (`autoOpenFile`, `openFile(path, "agent")`), so a member typing elsewhere keeps focus.
   */
  focusOnOpen(path: string): boolean;
  /**
   * Opens a workspace file's tab by itself (KOBE-489: a proposed edit with auto-open on): the tab
   * opens and becomes active, the column shows if hidden, focus stays where it is.
   */
  autoOpenFile(path: string): void;
  /** The file's tab closes: it is no longer in the workspace (`goneFile` names it). */
  dropFile(path: string): void;
  /**
   * A workspace file or folder moved or was renamed (KOBE-304): open file tabs of it follow, on
   * the thread on screen (tabs remembered on other threads find the file gone and say so).
   */
  moveFiles(from: string, to: string): void;
  /** The last file whose tab was dropped, until the member dismisses the notice. */
  readonly goneFile: string | null;
  dismissGone(): void;
  activate(id: string): void;
  closeTab(id: string): void;
  /** Closes the active tab. */
  close(): void;
  setWidth(width: number): void;
  /**
   * The member hid the column with its key or the palette (CE23, KOBE-225): its tabs stay and it
   * takes no space until shown again or an artifact is opened.
   */
  readonly hidden: boolean;
  /** Hides or shows the column (the sheet, under 820 px); false when there is nothing to show. */
  toggleColumn(): boolean;
  /**
   * MCP Apps (KOBE-438, spec MA3): expands a card's app into a transient `app` tab (or the sheet
   * under 820 px). Until the tab closes, its card is one line that brings the tab forward
   * (KOBE-976); also that line's click (the tab reopens if it closed meanwhile).
   */
  openApp(spec: AppTabSpec): void;
  /**
   * An app a site admin placed in the artifact column (KOBE-531): its tab opens by itself, focus
   * stays where it is; `activate` false leaves the active tab (a newer app's) as it is. Not used
   * under 820 px, where the card keeps its Expand button.
   */
  autoOpenApp(spec: AppTabSpec, activate: boolean): void;
  /**
   * The skill builder of a Workbench draft (KOBE-963): its tab opens and becomes active, in the
   * thread it is opened from, and the column takes focus.
   */
  openSkill(draftId: string): void;
  /**
   * An agent's builder (KOBE-1035): its tab opens and becomes active, in the thread it is opened
   * from, and the column takes focus (the sheet shows under 820 px).
   */
  openAgent(agentId: string): void;
  /**
   * A memory note (KOBE-1053, MN-1), read-only: its `note` tab opens and becomes active, in the
   * thread it is opened from, and the column takes focus (the sheet shows under 820 px). From
   * outside the column's provider, `requestOpenNote` (`lib/memory/note-tabs.ts`) does the same in
   * the conversation on screen.
   */
  openNote(docId: string): void;
  /** The open app tabs' specs, by tab id. */
  readonly appTabs: ReadonlyMap<string, AppTabSpec>;
  /**
   * Whose messages send tab `id`'s file as viewed (KOBE-947): the thread ids (or new-draft keys)
   * of the panes on screen that hold the tab.
   */
  viewersOf(id: string): readonly string[];
  /**
   * Artifact events on the live runs of the panes (of `id`): a change means that artifact moved
   * on, whichever pane's agent changed it (KOBE-947 review).
   */
  artifactEvents(id: string): number;
}

const ArtifactPanelContext = createContext<ArtifactPanelApi | null>(null);
export const ArtifactPanelRequest = createContext<OpenRequest | null>(null);

/** Null outside a provider (slots rendered on their own show no Open button). */
export function useArtifactPanel(): ArtifactPanelApi | null {
  return useContext(ArtifactPanelContext);
}

/**
 * The column's width: the member's stored width, applied once the rail on screen is settled if it
 * fits the space right of it (measured), and saved on release. A width chosen on a narrow screen,
 * or where the two floors don't both fit, stays on this page (it would not fit elsewhere).
 */
function useArtifactWidth(
  preferences: LayoutPreferences | null,
  onSave: ((change: LayoutPreferences) => void) | undefined,
) {
  const rail = useRail();
  // A sheet has no column to measure: the stored width waits for a window with one.
  const sheet = artifactAsSheet(useShellBand());
  const width = useStoredPreference<number | null>({
    initial: null,
    ready: preferences !== null && (rail === null || rail.settled) && !sheet,
    resolve: () => {
      const space = spaceRightOfRail(shellGrid());
      return space === null ? null : applyArtifactWidth(preferences?.artifactWidth, space);
    },
    save: onSave && ((artifactWidth) => onSave({ artifactWidth })),
  });
  const { set, commit } = width;
  const setWidth = useCallback(
    (next: number) => {
      const space = spaceRightOfRail(shellGrid());
      const local = sheet || (space !== null && !holdsBothFloors(space));
      return local ? set(next) : commit(next);
    },
    [sheet, set, commit],
  );
  return [width.value, setWidth] as const;
}

/**
 * Whether the artifact sheet shows (under 820 px): from the member's open on a sheet width until
 * Back, the last tab closing, a switch of the threads on screen (`screen`) or the window crossing
 * 820 px. Opens on a column width and the agent's auto-opens never show it, so narrowing the
 * window never pops one up. A second pane's tab reaches the column a render after its open, so
 * only tabs going away (not tabs not there yet) close it.
 */
function useSheet(screen: string, hasTabs: boolean, asSheet: boolean) {
  const [state, setState] = useState({ open: false, screen, asSheet, hadTabs: hasTabs });
  if (state.screen !== screen || state.asSheet !== asSheet) {
    setState({ open: false, screen, asSheet, hadTabs: hasTabs });
  } else if (state.hadTabs !== hasTabs) {
    setState({ ...state, open: state.open && hasTabs, hadTabs: hasTabs });
  }
  const show = useCallback(
    () => setState((prev) => ({ ...prev, open: asSheet, screen, asSheet })),
    [screen, asSheet],
  );
  const hide = useCallback(
    () => setState((prev) => ({ ...prev, open: false, screen, asSheet })),
    [screen, asSheet],
  );
  const open = state.open && state.screen === screen && state.asSheet === asSheet && hasTabs;
  return useMemo(() => ({ open, show, hide, asSheet }), [open, show, hide, asSheet]);
}

/** The newest artifact of the panes' threads, with the pane whose thread lists it. */
function newestArtifact(
  panes: readonly PaneArtifacts[],
): { readonly pane: PaneId; readonly id: string } | undefined {
  const all = panes.flatMap((p) => (p.artifacts ?? []).map((a) => ({ pane: p.pane, a })));
  const top = all.sort((x, y) => y.a.updatedAt.localeCompare(x.a.updatedAt))[0];
  return top && { pane: top.pane, id: top.a.id };
}

/** The pane whose active tab moved last (KOBE-947): its active tab is the column's. */
function useLastPane(sets: PaneTabs) {
  const actives = { primary: sets.primary.active, secondary: sets.secondary.active };
  const [track, setTrack] = useState({ ...actives, last: "primary" as PaneId });
  const last = lastMoved(track, actives, track.last);
  if (track.primary !== actives.primary || track.secondary !== actives.secondary) {
    setTrack({ ...actives, last });
  }
  const choose = useCallback(
    (pane: PaneId) => setTrack((prev) => (prev.last === pane ? prev : { ...prev, last: pane })),
    [],
  );
  return [last, choose] as const;
}

/** What the column shows of the panes (`lib/chat/column-tabs.ts`) and whose tab is whose. */
interface ColumnShare {
  readonly artifacts: readonly ArtifactSummaryView[] | null;
  readonly files: readonly FileEntry[];
  readonly createdTitles: Readonly<Record<string, string>>;
}

function unionOf(panes: readonly PaneArtifacts[]): ColumnShare {
  const lists = panes.flatMap((p) => (p.artifacts === null ? [] : [p.artifacts]));
  return {
    artifacts: lists.length === 0 ? null : lists.flat(),
    files: panes.flatMap((p) => p.files),
    createdTitles: Object.assign({}, ...panes.map((p) => p.createdTitles)) as Record<
      string,
      string
    >,
  };
}

/** The second pane's share and the panes the column lists, reported from below (KOBE-947). */
interface PaneRouting {
  readonly apis: Readonly<Record<PaneId, ArtifactPanelApi>>;
  register(own: PaneArtifacts | null): void;
  setShown(panes: readonly PaneId[]): void;
}

const RoutingContext = createContext<PaneRouting | null>(null);

/** Reports the panes on screen (`artifactPanes`); undefined outside a provider. */
export function useReportArtifactPanes(): ((panes: readonly PaneId[]) => void) | undefined {
  return useContext(RoutingContext)?.setShown;
}

/**
 * The second pane's share of the column, read inside its own runtime (its live run, its thread's
 * artifacts) and handed to the provider.
 */
export function SecondPaneArtifacts({
  teamId,
  threadId,
}: {
  readonly teamId: string;
  readonly threadId: string | undefined;
}) {
  const own = usePaneArtifacts(teamId, threadId, "secondary");
  const register = useContext(RoutingContext)?.register;
  useLayoutEffect(() => register?.(own), [register, own]);
  useLayoutEffect(() => () => register?.(null), [register]);
  return null;
}

/**
 * Inside a pane: `useArtifactPanel()` opens into that pane's thread and lists that thread's
 * artifacts and files (the badge row); the tabs and the rest are the column's.
 */
export function PaneArtifactScope({
  pane,
  children,
}: {
  readonly pane: PaneId;
  readonly children: ReactNode;
}) {
  const outer = useContext(ArtifactPanelContext);
  const routing = useContext(RoutingContext);
  return (
    <ArtifactPanelContext.Provider value={routing?.apis[pane] ?? outer}>
      {children}
    </ArtifactPanelContext.Provider>
  );
}

const ONLY_FIRST: readonly PaneId[] = ["primary"];

export function ArtifactPanelProvider({
  teamId,
  threadId,
  second,
  preferences = null,
  onSavePreferences,
  children,
}: {
  readonly teamId: string;
  /** The first pane's thread; undefined for a new conversation (nothing to remember yet). */
  readonly threadId: string | undefined;
  /** The second pane's thread (null: a new conversation; undefined: no second pane). */
  readonly second?: string | null | undefined;
  /** The member's stored layout (null while it loads). */
  readonly preferences?: LayoutPreferences | null;
  /** Saves a width the member chose (debounced by the caller). */
  readonly onSavePreferences?: (change: LayoutPreferences) => void;
  readonly children: ReactNode;
}) {
  const primary = usePaneArtifacts(teamId, threadId, "primary");
  const [registered, register] = useState<PaneArtifacts | null>(null);
  const secondary = second === undefined ? null : registered;
  const [reported, setReported] = useState<readonly PaneId[] | null>(null);
  const setShown = useCallback(
    (panes: readonly PaneId[]) =>
      setReported((prev) => (prev?.join(" ") === panes.join(" ") ? prev : panes)),
    [],
  );
  const shown = second === undefined ? ONLY_FIRST : (reported ?? PANE_IDS);
  const sets = useMemo<PaneTabs>(
    () => ({ primary: primary.tabs.tabs, secondary: secondary?.tabs.tabs ?? NO_TABS }),
    [primary.tabs.tabs, secondary?.tabs.tabs],
  );
  const [last, chooseLast] = useLastPane(sets);
  const tabs = useMemo(() => columnTabs(sets, shown, last), [sets, shown, last]);
  const everyTab = useMemo(() => columnTabs(sets, PANE_IDS, last), [sets, last]);
  const focused = useFocusedPane();
  const target: PaneId = shown.includes(focused) ? focused : (shown[0] ?? "primary");
  const paneOf = (p: PaneId) => (p === "primary" ? primary : secondary);
  const shownPanes = shown.flatMap((p) => paneOf(p) ?? []);
  // The threads on screen: another one resets the sheet, the hidden column and the gone notice.
  const screen = shownPanes.map((p) => p.owner).join("|");
  // The latest of everything, for stable callbacks.
  const cur = useRef({ primary, secondary, shown, sets, target, tabs, second });
  cur.current = { primary, secondary, shown, sets, target, tabs, second };
  const ops = useCallback(
    (p: PaneId) => (p === "primary" ? cur.current.primary : cur.current.secondary)?.tabs,
    [],
  );
  // An open aimed at the second pane before it registered waits for it (review LOW).
  const pending = useRef(new PendingOpens<ArtifactTabsApi>());
  const inPane = useCallback(
    (p: PaneId, open: (t: ArtifactTabsApi) => void) => {
      const t = ops(p);
      if (t !== undefined || p === "primary" || cur.current.second === undefined) {
        if (t !== undefined) open(t);
        return;
      }
      pending.current.run(null, open);
    },
    [ops],
  );
  const secondaryTabs = secondary?.tabs;
  useLayoutEffect(() => {
    if (secondaryTabs !== undefined) pending.current.flush(secondaryTabs);
    else if (second === undefined) pending.current.clear();
  }, [secondaryTabs, second]);
  const everyPane = useCallback(
    () => [cur.current.primary, cur.current.secondary].flatMap((p) => (p ? [p.tabs] : [])),
    [],
  );
  const [width, setWidth] = useArtifactWidth(preferences, onSavePreferences);
  const hasTabs = tabs.active !== null;
  const sheet = useSheet(screen, hasTabs, artifactAsSheet(useShellBand()));
  const { editDrafts, fileChanges } = useChatSession();
  // Unsaved edits follow a moved file (KOBE-463). The move's answer here, or the change stream for
  // a move from anywhere (KOBE-516), whichever comes first; the second finds nothing to move.
  const moveFiles = useCallback(
    (from: string, to: string) => {
      editDrafts.move(from, to);
      for (const t of everyPane()) t.retargetFiles(from, to);
    },
    [editDrafts, everyPane],
  );
  useFollowMoves(fileChanges, everyTab, moveFiles);
  const [hiddenIn, setHiddenIn] = useState<string | null>(null);
  // Hidden for the threads it was hidden on (`null`: shown); other threads show their own tabs.
  const hidden = hiddenIn !== null && hiddenIn === screen && !sheet.asSheet;
  // The member's last open request (the column takes focus), while its tab is in the column.
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const seq = useRef(0);
  const columnRequest = request !== null && tabs.open.includes(request.id) ? request : null;
  const { show: showSheet } = sheet;
  const openArtifactIn = useCallback(
    (pane: PaneId | null, id: string, version?: number) => {
      const p = pane ?? cur.current.target;
      setHiddenIn(null);
      showSheet();
      seq.current += 1;
      setRequest({ id, version, seq: seq.current });
      inPane(p, (t) => t.openArtifact(id, version));
      chooseLast(p);
    },
    [showSheet, inPane, chooseLast],
  );
  const newest = newestArtifact(shownPanes);
  const toggleColumn = useCallback((): boolean => {
    if (sheet.asSheet) {
      if (sheet.open) sheet.hide();
      else if (hasTabs) sheet.show();
      else if (newest) openArtifactIn(newest.pane, newest.id);
      else return false;
      return true;
    }
    if (hasTabs) {
      setHiddenIn(hidden ? null : screen);
      return true;
    }
    if (!newest) return false;
    openArtifactIn(newest.pane, newest.id);
    return true;
  }, [sheet, hasTabs, newest, openArtifactIn, hidden, screen]);
  const agentOpened = useRef(new Set<string>());
  const focusOnOpen = useCallback((path: string) => !agentOpened.current.has(path), []);
  const openFileIn = useCallback(
    (pane: PaneId | null, path: string, by?: "agent") => {
      if (by === "agent") agentOpened.current.add(path);
      else agentOpened.current.delete(path);
      openArtifactIn(pane, fileTabId(path));
    },
    [openArtifactIn],
  );
  const autoOpenFileIn = useCallback(
    (pane: PaneId | null, path: string) => {
      agentOpened.current.add(path);
      setHiddenIn(null);
      inPane(pane ?? cur.current.target, (t) => t.autoOpen(fileTabId(path)));
    },
    [inPane],
  );
  // "Open beside chat" on a Skills page over the chat (KOBE-963): the focused pane's thread.
  useLayoutEffect(
    () => onOpenSkillRequest((draftId) => openArtifactIn(null, skillTabId(draftId))),
    [openArtifactIn],
  );
  // KOBE-1035: an agent's builder asked for from a page over the chat.
  useLayoutEffect(
    () => onOpenAgentRequest((agentId) => openArtifactIn(null, agentTabId(agentId))),
    [openArtifactIn],
  );
  // KOBE-1053: a memory note asked for from outside the column (chat links, palette, viewer).
  useLayoutEffect(
    () => onOpenNoteRequest((docId) => openArtifactIn(null, noteTabId(docId))),
    [openArtifactIn],
  );
  const [appSpecs, setAppSpecs] = useState<ReadonlyMap<string, AppTabSpec>>(new Map());
  const openAppIn = useCallback(
    (pane: PaneId | null, spec: AppTabSpec) => {
      const id = appTabId(spec.cardKey);
      setAppSpecs((prev) => new Map(prev).set(id, spec));
      openArtifactIn(pane, id);
    },
    [openArtifactIn],
  );
  const autoOpenAppIn = useCallback(
    (pane: PaneId | null, spec: AppTabSpec, activate: boolean) => {
      const id = appTabId(spec.cardKey);
      setAppSpecs((prev) => new Map(prev).set(id, spec));
      setHiddenIn(null);
      inPane(pane ?? cur.current.target, (t) => (activate ? t.autoOpen(id) : t.add(id)));
    },
    [inPane],
  );
  // Only the tabs still open (a closed tab, or another thread's, has no spec).
  const openTabs = tabs.open;
  const appTabs = useMemo(
    () =>
      new Map([...appSpecs].filter(([id]) => isAppTab(id) && openTabs.includes(id))) as ReadonlyMap<
        string,
        AppTabSpec
      >,
    [appSpecs, openTabs],
  );
  // A tab both panes hold is both threads': the column's actions apply to each on screen.
  const holders = useCallback(
    (id: string) => panesHolding(cur.current.sets, cur.current.shown, id),
    [],
  );
  const activate = useCallback(
    (id: string) => {
      const panes = holders(id);
      for (const p of panes) ops(p)?.activate(id);
      const first = panes[0];
      if (first !== undefined) chooseLast(panes.includes(last) ? last : first);
    },
    [holders, ops, chooseLast, last],
  );
  const closeTab = useCallback(
    (id: string) => {
      for (const p of holders(id)) ops(p)?.closeTab(id);
      setRequest((prev) => (prev?.id === id ? null : prev));
    },
    [holders, ops],
  );
  const close = useCallback(() => {
    const active = cur.current.tabs.active;
    if (active !== null) closeTab(active);
    setRequest(null);
  }, [closeTab]);
  const [gone, setGone] = useState<{ readonly path: string; readonly screen: string } | null>(null);
  // The notice belongs to the threads it was raised on: others on screen clear it.
  const goneFile = gone !== null && gone.screen === screen ? gone.path : null;
  const dropFile = useCallback(
    (path: string) => {
      for (const t of everyPane()) t.drop(fileTabId(path));
      setRequest((prev) => (prev?.id === fileTabId(path) ? null : prev));
      editDrafts.clear(path);
      setGone({ path, screen });
    },
    [everyPane, screen, editDrafts],
  );
  const dismissGone = useCallback(() => setGone(null), []);
  const primaryOwner = primary.owner;
  const secondaryOwner = secondary?.owner;
  const viewersOf = useCallback(
    (id: string) =>
      panesHolding(sets, shown, id).flatMap((p) => {
        const owner = p === "primary" ? primaryOwner : secondaryOwner;
        return owner === undefined ? [] : [owner];
      }),
    [sets, shown, primaryOwner, secondaryOwner],
  );

  const primaryEvents = primary.events;
  const secondaryEvents = secondary?.events;
  const artifactEvents = useCallback(
    (id: string) => [...primaryEvents, ...(secondaryEvents ?? [])].filter((e) => e === id).length,
    [primaryEvents, secondaryEvents],
  );
  const base = useMemo(
    () => ({
      openId: tabs.active,
      tabs,
      width,
      sheetOpen: sheet.open,
      hideSheet: sheet.hide,
      focusOnOpen,
      dropFile,
      moveFiles,
      goneFile,
      dismissGone,
      activate,
      closeTab,
      close,
      setWidth,
      hidden,
      toggleColumn,
      appTabs,
      viewersOf,
      artifactEvents,
    }),
    [
      artifactEvents,
      tabs,
      width,
      sheet.open,
      sheet.hide,
      focusOnOpen,
      dropFile,
      moveFiles,
      goneFile,
      dismissGone,
      activate,
      closeTab,
      close,
      setWidth,
      hidden,
      toggleColumn,
      appTabs,
      viewersOf,
    ],
  );
  const bind = useCallback(
    (pane: PaneId | null, share: ColumnShare): ArtifactPanelApi => ({
      ...base,
      // Only the share's lists: a pane's own `tabs` are not the column's.
      artifacts: share.artifacts,
      files: share.files,
      createdTitles: share.createdTitles,
      openArtifact: (id, version) => openArtifactIn(pane, id, version),
      openFile: (path, by) => openFileIn(pane, path, by),
      autoOpenFile: (path) => autoOpenFileIn(pane, path),
      openApp: (spec) => openAppIn(pane, spec),
      openSkill: (draftId) => openArtifactIn(pane, skillTabId(draftId)),
      openAgent: (agentId) => openArtifactIn(pane, agentTabId(agentId)),
      openNote: (docId) => openArtifactIn(pane, noteTabId(docId)),
      autoOpenApp: (spec, activate) => autoOpenAppIn(pane, spec, activate),
    }),
    [base, openArtifactIn, openFileIn, autoOpenFileIn, openAppIn, autoOpenAppIn],
  );
  const shownKey = shown.join(" ");
  const columnShare = useMemo(
    () => unionOf(shownKey.split(" ").flatMap((p) => paneOf(p as PaneId) ?? [])),
    // `paneOf` reads these two.
    [shownKey, primary, secondary],
  );
  const api = useMemo(() => bind(null, columnShare), [bind, columnShare]);
  const primaryApi = useMemo(() => bind("primary", primary), [bind, primary]);
  const secondaryApi = useMemo(
    () => bind("secondary", secondary ?? unionOf([])),
    [bind, secondary],
  );
  const routing = useMemo<PaneRouting>(
    () => ({ apis: { primary: primaryApi, secondary: secondaryApi }, register, setShown }),
    [primaryApi, secondaryApi, setShown],
  );
  return (
    <RoutingContext.Provider value={routing}>
      <ArtifactPanelContext.Provider value={api}>
        <ArtifactPanelRequest.Provider value={columnRequest}>
          {children}
        </ArtifactPanelRequest.Provider>
      </ArtifactPanelContext.Provider>
    </RoutingContext.Provider>
  );
}
