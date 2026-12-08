"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import type { CollapsedColumns } from "@kaiju/protocol";
import {
  collapseBlocker,
  collapsedOnScreen,
  columnBandOf,
  paneCollapseBlocker,
  panesCollapsed,
  withCollapsed,
  withoutPane,
  withPaneCollapsed,
  withSecondShown,
  type CollapsibleColumn,
  type PanesCollapsed,
} from "../../lib/shell/columns";
import { useStoredPreference, type LayoutPreferences } from "../../lib/shell/preferences";
import { ArtifactPanelRequest, useArtifactPanel } from "../chat/artifact-state";
import { useFocusedPane, type PaneId } from "../chat/pane-context";
import { useShellBand } from "./shell-band";

/**
 * The collapsed artifact and conversation columns (KOBE-913; the rules in `lib/shell/columns.ts`).
 * The member's choice is stored per window band in their layout preferences (CE8: loaded once,
 * saved debounced); the provider applies it once loaded unless the member already toggled on this
 * page. Opening something in the artifact column (a tab chosen, a file or artifact opened) expands
 * it on this page only, unsaved, like the rail's programmatic expansions.
 */
export interface ColumnsApi {
  /** The artifact column shows as its strip on its left edge. */
  readonly artifactCollapsed: boolean;
  /** The conversation shows as its strip on the window's right edge. */
  readonly conversationCollapsed: boolean;
  /** Why neither can collapse here (no artifact column, a narrow window); null when they can. */
  readonly blocker: string | null;
  /** The member's toggle (button, strip, shortcut, palette): saved for this window band. */
  collapse(column: CollapsibleColumn, collapsed: boolean): void;
  /**
   * Split conversations (SC-C, KOBE-918): which of two panes show as strips (neither without a
   * second pane). Both is the column collapsed (`conversationCollapsed`).
   */
  readonly panes: PanesCollapsed;
  /** Why `pane` can't collapse here; null when it can. */
  paneBlocker(pane: PaneId): string | null;
  /** A pane's own toggle (its button, its strip): saved for this window band. */
  collapsePane(pane: PaneId, collapsed: boolean): void;
  /** A conversation opened in the second pane: it shows (saved). */
  showSecond(): void;
  /** A pane closed: the one left is not collapsed on its own (saved). */
  forgetPane(): void;
}

const NO_PANES: PanesCollapsed = { primary: false, secondary: false };

const ColumnsContext = createContext<ColumnsApi | null>(null);

/** Null outside the chat shell (the agent builder's test pane): nothing collapses there. */
export function useColumns(): ColumnsApi | null {
  return useContext(ColumnsContext);
}

export function ColumnsProvider({
  children,
  preferences = null,
  onSave,
  split = false,
}: {
  readonly children: ReactNode;
  readonly preferences?: LayoutPreferences | null;
  readonly onSave?: ((change: LayoutPreferences) => void) | undefined;
  /** Two conversation panes are open (KOBE-918). */
  readonly split?: boolean;
}) {
  const band = useShellBand();
  const focused = useFocusedPane();
  const panel = useArtifactPanel();
  const artifactShown = panel !== null && panel.openId !== null && !panel.hidden;
  const stored = useStoredPreference<CollapsedColumns>({
    initial: {},
    ready: preferences !== null,
    resolve: () => preferences?.collapsedColumns ?? null,
    save: onSave && ((collapsedColumns) => onSave({ collapsedColumns })),
  });
  const { commit, set, current } = stored;
  const place = useMemo(() => ({ band, artifactShown }), [band, artifactShown]);
  const shown = collapsedOnScreen(stored.value, place);
  const collapse = useCallback(
    (column: CollapsibleColumn, collapsed: boolean) => {
      const columnBand = columnBandOf(place.band);
      if (columnBand === null || !place.artifactShown) return;
      commit(withCollapsed(current(), columnBand, column, collapsed, split ? focused : undefined));
    },
    [place, commit, current, split, focused],
  );
  const value = stored.value;
  const panes = useMemo(
    () => (split ? panesCollapsed(value, place) : NO_PANES),
    [split, value, place],
  );
  const collapsePane = useCallback(
    (pane: PaneId, collapsed: boolean) => {
      const columnBand = columnBandOf(place.band);
      if (columnBand === null) return;
      const next = withPaneCollapsed(current(), columnBand, pane, collapsed, place.artifactShown);
      if (next !== current()) commit(next);
    },
    [place, commit, current],
  );
  const change = useCallback(
    (how: typeof withSecondShown) => {
      const columnBand = columnBandOf(place.band);
      if (columnBand === null) return;
      const next = how(current(), columnBand);
      if (next !== current()) commit(next);
    },
    [place, commit, current],
  );
  // The split went away however it closed (the ×, the address, another Workspace): the pane
  // collapsed in it is forgotten, so the next split opens with both expanded (KOBE-918).
  const wasSplit = useRef(split);
  useEffect(() => {
    const closed = wasSplit.current && !split;
    wasSplit.current = split;
    if (closed) change(withoutPane);
  }, [split, change]);
  const paneBlocker = useCallback(
    (pane: PaneId) => paneCollapseBlocker(value, place, pane),
    [value, place],
  );
  // Something opened in the collapsed artifact column: it expands, unsaved.
  const request = useContext(ArtifactPanelRequest);
  const seq = request?.seq;
  const seen = useRef(seq);
  useEffect(() => {
    const fresh = seq !== undefined && seen.current !== seq;
    seen.current = seq;
    if (!fresh) return;
    const columnBand = columnBandOf(band);
    if (columnBand === null || !current()[columnBand]?.artifact) return;
    set(withCollapsed(current(), columnBand, "artifact", false));
  }, [seq, band, current, set]);
  const api = useMemo<ColumnsApi>(
    () => ({
      artifactCollapsed: shown.artifact,
      conversationCollapsed: shown.conversation,
      blocker: collapseBlocker(place),
      collapse,
      panes,
      paneBlocker,
      collapsePane,
      showSecond: () => change(withSecondShown),
      forgetPane: () => change(withoutPane),
    }),
    [shown.artifact, shown.conversation, place, collapse, panes, paneBlocker, collapsePane, change],
  );
  return <ColumnsContext.Provider value={api}>{children}</ColumnsContext.Provider>;
}
