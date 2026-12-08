/**
 * How two conversation panes share the conversation column (split conversations SC-B, KOBE-917;
 * Chris's SC-2, SC-3, SC-6). Pure; `components/chat/split-state.tsx` holds the state and
 * `split-layout.tsx` draws it.
 *
 * - With the artifact column open the panes are stacked (SC-2), the divider draggable.
 * - With it closed or collapsed (KOBE-913) they may sit side by side (SC-3): they start side by
 *   side in windows 1,280 px wide and wider, stacked below that, and the member can switch (SC-6).
 * - The member's choice and divider positions are stored per window band (`split_panes`, like
 *   KOBE-913's `collapsed_columns`): wide (1100 px and up) and medium (820 to 1100 px).
 * - Below 820 px there is no split: one pane on screen and a switcher to the other.
 */
import {
  SPLIT_SHARE_BOUNDS,
  type ColumnBand,
  type SplitArrangement,
  type SplitPanes,
} from "@kaiju/protocol";
import { columnBandOf } from "../shell/columns";
import type { ShellBand } from "../shell/layout";

export type { SplitArrangement, SplitPanes };

/** From this width two panes start side by side (SC-6) when both arrangements are possible. */
export const SIDE_BY_SIDE_FROM_PX = 1280;
export const SIDE_BY_SIDE_QUERY = `(width >= ${SIDE_BY_SIDE_FROM_PX}px)`;

export interface SplitPlace {
  readonly band: ShellBand;
  /** The window is at least `SIDE_BY_SIDE_FROM_PX` wide. */
  readonly wideWindow: boolean;
  /** Something is open in the artifact column and not hidden. */
  readonly artifactShown: boolean;
  /** The artifact column is collapsed to its strip (KOBE-913). */
  readonly artifactCollapsed: boolean;
}

export type SplitView =
  /** Below 820 px: one pane on screen, a switcher to the other. */
  | { readonly kind: "switcher" }
  | {
      readonly kind: "split";
      readonly band: ColumnBand;
      readonly arrangement: SplitArrangement;
      /** Both arrangements are possible here: the member may switch. */
      readonly canSwitch: boolean;
      /** The first pane's share of the column along the divider's axis. */
      readonly share: number;
    };

const HALF = 0.5;

/** The view of two panes at `place`, from the member's stored choice. */
export function splitViewAt(stored: SplitPanes, place: SplitPlace): SplitView {
  const band = columnBandOf(place.band);
  if (band === null) return { kind: "switcher" };
  const chosen = stored[band] ?? {};
  const canSwitch = !place.artifactShown || place.artifactCollapsed;
  const arrangement: SplitArrangement = !canSwitch
    ? "stacked"
    : (chosen.arrangement ?? (place.wideWindow ? "side_by_side" : "stacked"));
  const share = (arrangement === "stacked" ? chosen.stacked : chosen.side) ?? HALF;
  return { kind: "split", band, arrangement, canSwitch, share };
}

export const ONLY_STACKED = "Close or collapse the artifact column to put them side by side.";
export const NO_SPLIT_HERE = "Conversations split in windows 820 pixels wide and wider.";

/** Why the arrangement can't switch now, or null when it can. */
export function splitBlocker(view: SplitView): string | null {
  if (view.kind === "switcher") return NO_SPLIT_HERE;
  return view.canSwitch ? null : ONLY_STACKED;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** A share kept within the bounds (neither pane squeezed out). */
export function clampShare(share: number): number {
  return round3(Math.min(SPLIT_SHARE_BOUNDS.max, Math.max(SPLIT_SHARE_BOUNDS.min, share)));
}

/** The stored value with `arrangement` chosen in `band`. */
export function withArrangement(
  stored: SplitPanes,
  band: ColumnBand,
  arrangement: SplitArrangement,
): SplitPanes {
  return { ...stored, [band]: { ...stored[band], arrangement } };
}

/** The stored value with the divider of `arrangement` at `share` in `band`. */
export function withShare(
  stored: SplitPanes,
  band: ColumnBand,
  arrangement: SplitArrangement,
  share: number,
): SplitPanes {
  const key = arrangement === "stacked" ? "stacked" : "side";
  return { ...stored, [band]: { ...stored[band], [key]: clampShare(share) } };
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * A thread dropped on the column (from the Threads panel) opens in split when it lands on the
 * second pane's half: the lower half stacked, the right half side by side; else it replaces the
 * first pane's conversation.
 */
export function dropOpensSplit(box: Box, point: Point, arrangement: SplitArrangement): boolean {
  return arrangement === "stacked"
    ? point.y >= box.top + box.height / 2
    : point.x >= box.left + box.width / 2;
}
