/**
 * The collapsed artifact and conversation columns (KOBE-913, Chris 2026-12-06): either may fold to
 * a slim strip, the artifact column on its left edge (beside the rail), the conversation on the
 * window's right edge, so the other takes the width. Pure; `components/shell/column-state.tsx`
 * holds the state and `shell.module.css` lays the strips out.
 *
 * - Per member and per window band (`collapsed_columns` in the layout preferences): the wide band
 *   (1100 px and up) and the medium band (820 to 1100 px) each keep their own choice. Below 820 px
 *   the artifact column is a sheet over the conversation, and below 768 px everything is one
 *   column (the drawer layout): nothing collapses there and the stored choice is left alone.
 * - At most one is collapsed: collapsing one expands the other, so there is always a column to
 *   read.
 * - Only with an artifact column on screen (something open in it and not hidden): without it the
 *   conversation is all there is beside the rail and stays expanded (the stored choice comes back
 *   when something opens), and the artifact column has nothing to collapse.
 * - With two conversation panes (split conversations SC-C, KOBE-918) each collapses to a strip on
 *   the column's right edge: one collapsed (`pane`) leaves the other the whole column, with or
 *   without an artifact column (SC-4); both collapsed is the column collapsed (`conversation`),
 *   two strips stacked on the window's right edge, and needs an artifact column (SC-5).
 *   Collapsing the artifact column while both are collapsed opens the focused pane.
 */
import {
  COLUMN_BANDS,
  type CollapsedColumns,
  type ColumnBand,
  type SplitPaneId,
} from "@kaiju/protocol";
import { RAIL_PX, type ShellBand } from "./layout";

/**
 * "artifact" is the canvas (KOBE-1131): a persisted name, the key of `collapsed_columns` in every
 * member's stored preferences, so it keeps the column's pre-rename name.
 */
export type CollapsibleColumn = "artifact" | "conversation";

/** Which column shows as a strip; never both. */
export interface ColumnsCollapsed {
  readonly artifact: boolean;
  readonly conversation: boolean;
}

/** A collapsed column's strip: as wide as the collapsed rail. */
export const COLLAPSED_COLUMN_PX = RAIL_PX.collapsed;

export interface ColumnsPlace {
  readonly band: ShellBand;
  /** Something is open in the artifact column and the member has not hidden it. */
  readonly canvasShown: boolean;
}

/** The band whose choice applies, where the columns sit side by side; else null. */
export function columnBandOf(band: ShellBand): ColumnBand | null {
  return (COLUMN_BANDS as readonly string[]).includes(band) ? (band as ColumnBand) : null;
}

const NONE: ColumnsCollapsed = { artifact: false, conversation: false };

/** What shows collapsed at `place`, from the member's stored choice. */
export function collapsedOnScreen(stored: CollapsedColumns, place: ColumnsPlace): ColumnsCollapsed {
  const band = columnBandOf(place.band);
  if (band === null || !place.canvasShown) return NONE;
  const chosen = stored[band] ?? {};
  const conversation = chosen.conversation === true;
  return { conversation, artifact: chosen.artifact === true && !conversation };
}

type BandColumns = NonNullable<CollapsedColumns[ColumnBand]>;

const otherPane = (pane: SplitPaneId): SplitPaneId =>
  pane === "primary" ? "secondary" : "primary";

function withoutPaneKey(band: BandColumns): BandColumns {
  const { pane: _pane, ...rest } = band;
  return rest;
}

/**
 * The stored value with `column` collapsed (or expanded) in `band`; collapsing expands the other.
 * `focused`, with two panes (KOBE-918): collapsing the artifact column while both panes are
 * collapsed opens the focused one; expanding the conversation opens both.
 */
export function withCollapsed(
  stored: CollapsedColumns,
  band: ColumnBand,
  column: CollapsibleColumn,
  collapsed: boolean,
  focused?: SplitPaneId,
): CollapsedColumns {
  const current = stored[band] ?? {};
  const other: CollapsibleColumn = column === "artifact" ? "conversation" : "artifact";
  const next = {
    [other]: collapsed ? false : current[other] === true,
    [column]: collapsed,
  } as { artifact: boolean; conversation: boolean };
  let rest: BandColumns = current;
  if (column === "conversation" && !collapsed) rest = withoutPaneKey(current);
  if (column === "artifact" && collapsed && current.conversation === true && focused) {
    rest = { ...current, pane: otherPane(focused) };
  }
  return {
    ...stored,
    [band]: { ...rest, artifact: next.artifact, conversation: next.conversation },
  };
}

export type PanesCollapsed = Readonly<Record<SplitPaneId, boolean>>;

const NO_PANE: PanesCollapsed = { primary: false, secondary: false };

/** Which of two split panes show as strips at `place` (KOBE-918). */
export function panesCollapsed(stored: CollapsedColumns, place: ColumnsPlace): PanesCollapsed {
  const band = columnBandOf(place.band);
  if (band === null) return NO_PANE;
  if (collapsedOnScreen(stored, place).conversation) return { primary: true, secondary: true };
  const pane = stored[band]?.pane;
  return pane === undefined ? NO_PANE : { ...NO_PANE, [pane]: true };
}

export const ONE_PANE_OPEN =
  "Open something in the artifact column first: one conversation stays open otherwise.";

/** Why `pane` can't collapse at `place` (KOBE-918), or null when it can. */
export function paneCollapseBlocker(
  stored: CollapsedColumns,
  place: ColumnsPlace,
  pane: SplitPaneId,
): string | null {
  if (columnBandOf(place.band) === null) return TOO_NARROW;
  const shown = panesCollapsed(stored, place);
  return shown[otherPane(pane)] && !place.canvasShown ? ONE_PANE_OPEN : null;
}

/**
 * The stored value with one split pane collapsed (or expanded) in `band` (KOBE-918). The second
 * pane to collapse collapses the column (refused without an artifact column); expanding one of
 * two collapsed panes leaves the other collapsed.
 */
export function withPaneCollapsed(
  stored: CollapsedColumns,
  band: ColumnBand,
  pane: SplitPaneId,
  collapsed: boolean,
  canvasShown: boolean,
): CollapsedColumns {
  const current = stored[band] ?? {};
  const both = current.conversation === true && canvasShown;
  let next: BandColumns;
  if (collapsed) {
    if (both) return stored;
    if (current.pane === otherPane(pane)) {
      if (!canvasShown) return stored;
      next = { ...current, artifact: false, conversation: true };
    } else {
      next = { ...current, conversation: false, pane };
    }
  } else if (both) {
    next = { ...current, conversation: false, pane: otherPane(pane) };
  } else if (current.pane === pane) {
    next = withoutPaneKey(current);
  } else {
    return stored;
  }
  return { ...stored, [band]: next };
}

/**
 * A conversation opened in the second pane shows (KOBE-918): a collapsed column expands, leaving
 * the first pane a strip; otherwise both panes open (a `pane` left from an earlier split never
 * collapses the new one unasked).
 */
export function withSecondShown(stored: CollapsedColumns, band: ColumnBand): CollapsedColumns {
  const current = stored[band] ?? {};
  if (current.conversation === true) {
    return { ...stored, [band]: { ...current, conversation: false, pane: "primary" } };
  }
  return withoutPane(stored, band);
}

/** No pane collapsed in `band` (a pane closed: the one left fills the column). */
export function withoutPane(stored: CollapsedColumns, band: ColumnBand): CollapsedColumns {
  const current = stored[band];
  if (current?.pane === undefined) return stored;
  return { ...stored, [band]: withoutPaneKey(current) };
}

export const NO_COLUMN = "Open something in the artifact column first.";
export const TOO_NARROW = "Columns collapse in windows 820 pixels wide and wider.";

/** Why neither column can collapse at `place`, or null when they can. */
export function collapseBlocker(place: ColumnsPlace): string | null {
  if (columnBandOf(place.band) === null) return TOO_NARROW;
  return place.canvasShown ? null : NO_COLUMN;
}
