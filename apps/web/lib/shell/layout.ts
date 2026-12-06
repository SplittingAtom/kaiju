/**
 * The shell's breakpoints and yield order (CE7, CE8, KOBE-201). As the window narrows: the rail
 * collapses to 48 px, then the artifact column shrinks to its 360 px floor, then it becomes an
 * overlay sheet over the conversation, and under 768 px everything is one column (the rail a
 * drawer, artifacts a full-screen sheet). The conversation never gets under 400 px beside them.
 *
 * `shell.module.css` lays this out with media queries on the same numbers; `layoutAt` states the
 * same rules as arithmetic, so tests can check the table without a layout engine. From 820 px the
 * member may collapse the artifact column or the conversation to a 48 px strip (KOBE-913,
 * `lib/shell/columns.ts`); the other column takes the rest.
 */
import { RAIL_WIDTH_BOUNDS } from "@kaiju/protocol";
import { ARTIFACT_FLOOR_PX, CONVERSATION_FLOOR_PX } from "../chat/artifact-tabs";

/** Lower edge of each band, in CSS px. */
export const BREAKPOINTS = { overlay: 768, medium: 820, wide: 1100 } as const;

/**
 * The rail's column: 280 px expanded by default, 48 px collapsed. On wide windows the member can
 * drag it between `min` (names still readable) and `max` (KOBE-305); the conversation's 400 px
 * floor, and the artifact column's 360 px one while it is open, come first.
 */
export const RAIL_PX = {
  expanded: 280,
  collapsed: 48,
  min: RAIL_WIDTH_BOUNDS.min,
  max: RAIL_WIDTH_BOUNDS.max,
} as const;

/**
 * The columns are floating cards (KOBE-554, after Catalyst's query tool): a page gutter around the
 * grid and a gap between the cards, both 16 px at every band (`--kaiju-shell-gutter`,
 * `--kaiju-shell-gap` in shell.module.css). Layout, not theme tokens (docs/theming.md §9).
 */
export const SHELL_SPACING_PX = { gutter: 16, gap: 16 } as const;

/**
 * The widest the expanded rail may be when the columns share `columns` px (the grid's width less
 * its gutters and gaps): the conversation keeps its floor, and the artifact column its own while
 * it is a column. Never under `RAIL_PX.min`.
 */
export function maxRailWidth(
  columns: number,
  artifactColumn: boolean,
  /** KOBE-913: the column collapsed to its strip (it then needs only the strip's width). */
  collapsed: "artifact" | "conversation" | null = null,
): number {
  const room = !artifactColumn
    ? CONVERSATION_FLOOR_PX
    : collapsed === "conversation"
      ? ARTIFACT_FLOOR_PX + RAIL_PX.collapsed
      : collapsed === "artifact"
        ? CONVERSATION_FLOOR_PX + RAIL_PX.collapsed
        : CONVERSATION_FLOOR_PX + ARTIFACT_FLOOR_PX;
  return Math.max(RAIL_PX.min, Math.min(RAIL_PX.max, Math.round(columns) - room));
}

/**
 * - `wide` (≥ 1100): rail, artifact column, conversation; the member's sizes are honoured;
 * - `medium` (820–1100): the rail is collapsed (expanding it opens a drawer), the column shrinks;
 * - `overlay` (768–820): the artifact column is a sheet over the conversation;
 * - `single` (< 768): one column (CE8).
 */
export type ShellBand = "wide" | "medium" | "overlay" | "single";

/** Range syntax, as in the CSS: `width < 768px` and `width >= 768px` meet at fractional widths. */
export const BAND_QUERIES = {
  wide: `(width >= ${BREAKPOINTS.wide}px)`,
  medium: `(width >= ${BREAKPOINTS.medium}px)`,
  overlay: `(width >= ${BREAKPOINTS.overlay}px)`,
} as const;

export function bandFromMatches(m: {
  readonly wide: boolean;
  readonly medium: boolean;
  readonly overlay: boolean;
}): ShellBand {
  if (m.wide) return "wide";
  if (m.medium) return "medium";
  return m.overlay ? "overlay" : "single";
}

export function bandFor(width: number): ShellBand {
  return bandFromMatches({
    wide: width >= BREAKPOINTS.wide,
    medium: width >= BREAKPOINTS.medium,
    overlay: width >= BREAKPOINTS.overlay,
  });
}

/** The rail keeps its own width (the member's choice) only on wide windows. */
export const railDocked = (band: ShellBand): boolean => band === "wide";

/** Artifacts open as a sheet (overlay or full screen) rather than a column. */
export const artifactAsSheet = (band: ShellBand): boolean =>
  band === "overlay" || band === "single";

export type ArtifactMode = "none" | "column" | "overlay" | "sheet";

export interface LayoutInput {
  readonly width: number;
  /** The member's choice for the rail (applies on wide windows only). */
  readonly railCollapsed: boolean;
  readonly artifactOpen: boolean;
  /** A dragged width in px; null is the default, half the space right of the rail. */
  readonly artifactWidth: number | null;
  /** The rail's dragged width in px (KOBE-305); null or absent is the default, 280 px. */
  readonly railWidth?: number | null;
  /** KOBE-913: the artifact column is collapsed to a strip on its left edge (columns only). */
  readonly artifactCollapsed?: boolean;
  /** KOBE-913: the conversation is collapsed to a strip on the right edge (columns only). */
  readonly conversationCollapsed?: boolean;
}

export interface ShellLayout {
  readonly band: ShellBand;
  /** The rail's column in px (0: one column, the rail is a drawer). */
  readonly rail: number;
  readonly artifactMode: ArtifactMode;
  /** The artifact column in px; 0 unless it is a column. */
  readonly artifact: number;
  readonly conversation: number;
}

function artifactModeOf(band: ShellBand, open: boolean): ArtifactMode {
  if (!open) return "none";
  if (band === "single") return "sheet";
  return band === "overlay" ? "overlay" : "column";
}

/** The columns' widths at `width`, as `shell.module.css` lays them out. */
export function layoutAt({
  width,
  railCollapsed,
  artifactOpen,
  artifactWidth,
  railWidth = null,
  artifactCollapsed = false,
  conversationCollapsed = false,
}: LayoutInput): ShellLayout {
  const band = bandFor(width);
  const artifactMode = artifactModeOf(band, artifactOpen);
  const column = artifactMode === "column";
  // Never both (lib/shell/columns.ts): the conversation's strip wins.
  const collapsed = !column
    ? null
    : conversationCollapsed
      ? "conversation"
      : artifactCollapsed
        ? "artifact"
        : null;
  // The grid's content box, then the gaps between the cards it holds.
  const content = width - 2 * SHELL_SPACING_PX.gutter;
  const gaps = band === "single" ? 0 : (column ? 2 : 1) * SHELL_SPACING_PX.gap;
  // min(var(--kaiju-rail-expanded-width, 280px), 100% - var(--kaiju-rail-room))
  const expanded = Math.min(
    railWidth ?? RAIL_PX.expanded,
    maxRailWidth(content - gaps, column, collapsed),
  );
  const rail =
    band === "single" ? 0 : railDocked(band) && !railCollapsed ? expanded : RAIL_PX.collapsed;
  const space = content - gaps - rail;
  if (!column) {
    return { band, rail, artifactMode, artifact: 0, conversation: space };
  }
  // A collapsed column is a strip as wide as the collapsed rail; the other takes the rest.
  if (collapsed === "conversation") {
    return {
      band,
      rail,
      artifactMode,
      artifact: space - RAIL_PX.collapsed,
      conversation: RAIL_PX.collapsed,
    };
  }
  if (collapsed === "artifact") {
    return {
      band,
      rail,
      artifactMode,
      artifact: RAIL_PX.collapsed,
      conversation: space - RAIL_PX.collapsed,
    };
  }
  // minmax(min(360px, room), min(var(--kaiju-artifact-width), room)) minmax(400px, 1fr), where
  // room = 100% - rail - gaps - 400px: the column yields to the conversation's floor when the
  // gutters leave less than both floors (820–871 px).
  const room = space - CONVERSATION_FLOOR_PX;
  const wanted = artifactWidth ?? space / 2;
  const artifact = Math.max(Math.min(ARTIFACT_FLOOR_PX, room), Math.min(wanted, room));
  return { band, rail, artifactMode, artifact, conversation: space - artifact };
}
