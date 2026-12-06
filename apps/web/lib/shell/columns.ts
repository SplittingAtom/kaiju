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
 */
import { COLUMN_BANDS, type CollapsedColumns, type ColumnBand } from "@kaiju/protocol";
import { RAIL_PX, type ShellBand } from "./layout";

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
  readonly artifactShown: boolean;
}

/** The band whose choice applies, where the columns sit side by side; else null. */
export function columnBandOf(band: ShellBand): ColumnBand | null {
  return (COLUMN_BANDS as readonly string[]).includes(band) ? (band as ColumnBand) : null;
}

const NONE: ColumnsCollapsed = { artifact: false, conversation: false };

/** What shows collapsed at `place`, from the member's stored choice. */
export function collapsedOnScreen(stored: CollapsedColumns, place: ColumnsPlace): ColumnsCollapsed {
  const band = columnBandOf(place.band);
  if (band === null || !place.artifactShown) return NONE;
  const chosen = stored[band] ?? {};
  const conversation = chosen.conversation === true;
  return { conversation, artifact: chosen.artifact === true && !conversation };
}

/** The stored value with `column` collapsed (or expanded) in `band`; collapsing expands the other. */
export function withCollapsed(
  stored: CollapsedColumns,
  band: ColumnBand,
  column: CollapsibleColumn,
  collapsed: boolean,
): CollapsedColumns {
  const current = stored[band] ?? {};
  const other: CollapsibleColumn = column === "artifact" ? "conversation" : "artifact";
  const next = {
    [other]: collapsed ? false : current[other] === true,
    [column]: collapsed,
  } as { artifact: boolean; conversation: boolean };
  return { ...stored, [band]: { artifact: next.artifact, conversation: next.conversation } };
}

export const NO_COLUMN = "Open something in the artifact column first.";
export const TOO_NARROW = "Columns collapse in windows 820 pixels wide and wider.";

/** Why neither column can collapse at `place`, or null when they can. */
export function collapseBlocker(place: ColumnsPlace): string | null {
  if (columnBandOf(place.band) === null) return TOO_NARROW;
  return place.artifactShown ? null : NO_COLUMN;
}
