/**
 * Where the toaster sits (KOBE-1115, TS-2): on a desktop, bottom centre of the conversation
 * column just above its composer (never over the canvas or the rail); on a phone (the single
 * column band, under 768 px), top centre, clear of the keyboard and the composer. Without a
 * conversation column on screen (it is collapsed, or nothing renders it) the toasts sit at the
 * bottom centre of the window. Pure: `components/shell/kaiju-toaster.tsx` measures and applies it.
 */

/** The gap between the toasts and what they sit above (px). */
export const TOAST_GAP_PX = 8;
/** The widest a toast gets (px), and the margin it keeps inside the column on each side. */
export const TOAST_MAX_WIDTH_PX = 420;
export const TOAST_SIDE_MARGIN_PX = 16;
/** The window edge offset when there is no column to sit in (px). */
export const TOAST_EDGE_PX = 24;

export interface ToastPlacement {
  readonly position: "bottom-center" | "top-center";
  /** The toaster's centre from the window's left edge (px); undefined: the window's centre. */
  readonly centerX?: number;
  /** Its width (px); undefined: sonner's own. */
  readonly width?: number;
  /** Distance from the window's bottom (bottom-center) or top (top-center), px. */
  readonly offset: number;
}

export interface PlacementInput {
  readonly phone: boolean;
  readonly viewportHeight: number;
  /** The conversation column's box, if it is on screen. */
  readonly column: { readonly left: number; readonly width: number } | null;
  /** The top of the highest composer in it, if any. */
  readonly composerTop: number | null;
}

export function toastPlacement(input: PlacementInput): ToastPlacement {
  if (input.phone) return { position: "top-center", offset: TOAST_GAP_PX };
  const { column, composerTop, viewportHeight } = input;
  if (column === null || column.width <= 0)
    return { position: "bottom-center", offset: TOAST_EDGE_PX };
  const width = Math.max(0, Math.min(TOAST_MAX_WIDTH_PX, column.width - 2 * TOAST_SIDE_MARGIN_PX));
  const above = composerTop === null ? TOAST_EDGE_PX : viewportHeight - composerTop + TOAST_GAP_PX;
  return {
    position: "bottom-center",
    centerX: column.left + column.width / 2,
    width,
    offset: Math.max(TOAST_GAP_PX, Math.round(above)),
  };
}
