/**
 * The conversation panes (split conversations SC-A, KOBE-916): which pane a thread opens in.
 */
import { NEW_DRAFT } from "./attachments";
import type { PaneThreads } from "./use-thread-url";

/** The first pane (the only one without a split) or the second. */
export type PaneId = "primary" | "secondary";

/**
 * Where a thread chosen from outside the panes (the palette, the search) or from a pane goes: a
 * thread already on screen in a pane focuses that pane (one view per thread: two runtimes would
 * share one controller), any other opens in `from` (the focused pane, or the pane it was chosen
 * in), the first when there is no second pane.
 */
export function paneForThread(
  id: string,
  panes: PaneThreads,
  from: PaneId,
): { readonly pane: PaneId; readonly open: boolean } {
  if (id === panes.first) return { pane: "primary", open: false };
  if (id === panes.second) return { pane: "secondary", open: false };
  return { pane: panes.second === undefined ? "primary" : from, open: true };
}

/**
 * The key of a pane's new-conversation draft (files, mentions, skill picks, app items, page picks):
 * each pane has its own, so a send in one never clears the other's.
 */
export function newDraftKey(pane: PaneId): string {
  return pane === "primary" ? NEW_DRAFT : `${NEW_DRAFT}-2`;
}
