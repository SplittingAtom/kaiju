"use client";

/**
 * Split conversations SC-B (KOBE-917): the layout of the conversation column's two panes, and the
 * actions that open, close and arrange them (the rules in `lib/chat/split-layout.ts`). The member's
 * arrangement and divider positions are stored per window band in their layout preferences
 * (`split_panes`, as KOBE-913 stores `collapsed_columns`): loaded once, saved debounced.
 */
import { useAuiState } from "@assistant-ui/react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { placementOf } from "../../lib/chat/thread-groups";
import {
  SIDE_BY_SIDE_QUERY,
  splitViewAt,
  withArrangement,
  withShare,
  type SplitArrangement,
  type SplitPanes,
  type SplitView,
} from "../../lib/chat/split-layout";
import { useStoredPreference, type LayoutPreferences } from "../../lib/shell/preferences";
import { useColumns } from "../shell/column-state";
import { useShellBand } from "../shell/shell-band";
import { useThreadGroups } from "../shell/thread-groups";
import { useArtifactPanel } from "./artifact-state";
import type { PaneId } from "./pane-context";

/** What the workspace does for the split (it owns the panes' threads and the address). */
export interface SplitActions {
  /** Opens a thread in the second pane (focusing it); a thread on screen focuses its pane. */
  openInSplit(threadId: string): void;
  /** Opens a thread in the first pane (a drop on its half), as a rail row does. */
  openInFirst(threadId: string): void;
  /** A new conversation in the second pane (SC-7), focused. */
  newInSplit(): void;
  /** Closes a pane; the other fills the column. */
  close(pane: PaneId): void;
  /** Makes a pane the focused one (below 820 px: the one on screen). */
  focus(pane: PaneId): void;
}

export interface SplitThread {
  readonly id: string;
  readonly title: string;
}

export interface SplitApi extends SplitActions {
  readonly view: SplitView;
  /** Two panes are open. */
  readonly split: boolean;
  readonly focused: PaneId;
  /**
   * Counts Open in split and New conversation in split: each change asks the second pane's
   * composer to take the focus (0: never asked, so it leaves the focus where it is).
   */
  readonly secondFocus: number;
  /**
   * The pane the member's last action meant to hold the focus, read when a composer would take
   * the focus on its own: only that pane's composer may (SC-B).
   */
  focusTarget(): PaneId;
  /** The threads on screen, first then second (null: a new conversation). */
  readonly onScreen: readonly (string | null | undefined)[];
  /** The member's listed threads (not archived, not Trash), for Open in split's choices. */
  readonly threads: readonly SplitThread[];
  /** The member's switch (saved for this band). */
  setArrangement(arrangement: SplitArrangement): void;
  /** The divider while it is dragged: this page only. */
  previewShare(share: number): void;
  /** The divider let go, or moved by a key: saved for this band. */
  commitShare(share: number): void;
}

const PRIMARY = (): PaneId => "primary";

const SplitContext = createContext<SplitApi | null>(null);

/** Null outside the chat shell (the agent builder's test pane): no split there. */
export function useSplit(): SplitApi | null {
  return useContext(SplitContext);
}

function subscribeWide(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(SIDE_BY_SIDE_QUERY);
  list.addEventListener?.("change", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    list.removeEventListener?.("change", onChange);
    window.removeEventListener("resize", onChange);
  };
}

function wideNow(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(SIDE_BY_SIDE_QUERY).matches;
}

/** The window is at least 1,280 px wide (SC-6); false on the server and the first render. */
function useWideWindow(): boolean {
  return useSyncExternalStore(subscribeWide, wideNow, () => false);
}

const UNTITLED = "Untitled conversation";

/** The member's listed threads with their titles, in list order. */
function useSplitThreads(): readonly SplitThread[] {
  const { listed } = useThreadGroups();
  const items = useAuiState((s) => s.threads.threadItems);
  return useMemo(() => {
    const titles = new Map(items.map((i) => [i.id, i.title]));
    return listed
      .filter((t) => !placementOf(t.custom).archived)
      .map((t) => ({ id: t.id, title: titles.get(t.id) || UNTITLED }));
  }, [listed, items]);
}

export function SplitProvider({
  preferences = null,
  onSave,
  actions,
  focused,
  secondFocus = 0,
  focusTarget = PRIMARY,
  first,
  second,
  children,
}: {
  readonly preferences?: LayoutPreferences | null;
  readonly onSave?: ((change: LayoutPreferences) => void) | undefined;
  readonly actions: SplitActions;
  readonly focused: PaneId;
  readonly secondFocus?: number;
  readonly focusTarget?: () => PaneId;
  readonly first: string | undefined;
  readonly second: string | null | undefined;
  readonly children: ReactNode;
}) {
  const band = useShellBand();
  const wideWindow = useWideWindow();
  const panel = useArtifactPanel();
  const columns = useColumns();
  const artifactShown = panel !== null && panel.openId !== null && !panel.hidden;
  const artifactCollapsed = columns?.artifactCollapsed ?? false;
  const stored = useStoredPreference<SplitPanes>({
    initial: {},
    ready: preferences !== null,
    resolve: () => preferences?.splitPanes ?? null,
    save: onSave && ((splitPanes) => onSave({ splitPanes })),
  });
  const { commit, set, current } = stored;
  const value = stored.value;
  const view = useMemo(
    () => splitViewAt(value, { band, wideWindow, artifactShown, artifactCollapsed }),
    [value, band, wideWindow, artifactShown, artifactCollapsed],
  );
  const setArrangement = useCallback(
    (arrangement: SplitArrangement) => {
      if (view.kind !== "split" || !view.canSwitch) return;
      commit(withArrangement(current(), view.band, arrangement));
    },
    [view, commit, current],
  );
  const share = useCallback(
    (save: boolean) => (value: number) => {
      if (view.kind !== "split") return;
      (save ? commit : set)(withShare(current(), view.band, view.arrangement, value));
    },
    [view, commit, set, current],
  );
  const threads = useSplitThreads();
  // A conversation opened in split shows, even from a collapsed column; a pane closed leaves the
  // other expanded (SC-C, KOBE-918).
  const showSecond = columns?.showSecond;
  const forgetPane = columns?.forgetPane;
  const shownActions = useMemo<SplitActions>(
    () => ({
      ...actions,
      openInSplit: (id) => {
        showSecond?.();
        actions.openInSplit(id);
      },
      newInSplit: () => {
        showSecond?.();
        actions.newInSplit();
      },
      close: (pane) => {
        forgetPane?.();
        actions.close(pane);
      },
    }),
    [actions, showSecond, forgetPane],
  );
  const api = useMemo<SplitApi>(
    () => ({
      ...shownActions,
      view,
      split: second !== undefined,
      focused,
      secondFocus,
      focusTarget,
      onScreen: [first, second],
      threads,
      setArrangement,
      previewShare: share(false),
      commitShare: share(true),
    }),
    [
      shownActions,
      view,
      second,
      first,
      focused,
      secondFocus,
      focusTarget,
      threads,
      setArrangement,
      share,
    ],
  );
  return <SplitContext.Provider value={api}>{children}</SplitContext.Provider>;
}
