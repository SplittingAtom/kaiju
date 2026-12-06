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
  withCollapsed,
  type CollapsibleColumn,
} from "../../lib/shell/columns";
import { useStoredPreference, type LayoutPreferences } from "../../lib/shell/preferences";
import { ArtifactPanelRequest, useArtifactPanel } from "../chat/artifact-state";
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
}

const ColumnsContext = createContext<ColumnsApi | null>(null);

/** Null outside the chat shell (the agent builder's test pane): nothing collapses there. */
export function useColumns(): ColumnsApi | null {
  return useContext(ColumnsContext);
}

export function ColumnsProvider({
  children,
  preferences = null,
  onSave,
}: {
  readonly children: ReactNode;
  readonly preferences?: LayoutPreferences | null;
  readonly onSave?: ((change: LayoutPreferences) => void) | undefined;
}) {
  const band = useShellBand();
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
      commit(withCollapsed(current(), columnBand, column, collapsed));
    },
    [place, commit, current],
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
    }),
    [shown.artifact, shown.conversation, place, collapse],
  );
  return <ColumnsContext.Provider value={api}>{children}</ColumnsContext.Provider>;
}
