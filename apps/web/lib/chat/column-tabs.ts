/**
 * The artifact column with split conversations (KOBE-947), the pure half. Each pane's thread keeps
 * its own open tabs (`artifact-tabs.ts`); the column lists those of the panes on screen: both
 * panes, the union (the first pane's tabs first); one collapsed (KOBE-918) or hidden by the
 * switcher below 820 px, only the other's. Both collapsed (the column takes the width) or the
 * conversation column collapsed (KOBE-913) count as both on screen, so the column is never
 * emptied by its own width.
 */
import { NO_TABS, type ArtifactTabs } from "./artifact-tabs";
import type { PaneThreads, PaneVisibility } from "./split-screen";

export type PaneId = "primary" | "secondary";

export const PANE_IDS: readonly PaneId[] = ["primary", "secondary"];

/** The panes whose tabs the column lists. */
export function artifactPanes(on: PaneThreads, how: PaneVisibility): readonly PaneId[] {
  if (on.second === undefined) return ["primary"];
  if (how.switcher) return [how.focused];
  if (how.conversationCollapsed) return PANE_IDS;
  const open = PANE_IDS.filter((p) => !how.panes[p]);
  return open.length === 0 ? PANE_IDS : open;
}

export type PaneTabs = Readonly<Record<PaneId, ArtifactTabs>>;

/**
 * The column's tabs: the union of `shown` panes' open tabs in pane order, and the active one of
 * the pane the member (or the agent) last moved in, else the other shown pane's.
 */
export function columnTabs(sets: PaneTabs, shown: readonly PaneId[], last: PaneId): ArtifactTabs {
  const open = [...new Set(shown.flatMap((p) => sets[p].open))];
  if (open.length === 0) return NO_TABS;
  const order = shown.includes(last) ? [last, ...shown.filter((p) => p !== last)] : shown;
  const active = order.map((p) => sets[p].active).find((a) => a !== null) ?? null;
  return { open, active: active ?? open.at(-1) ?? null };
}

/** The shown panes holding tab `id` (a tab open in both is both threads'). */
export function panesHolding(sets: PaneTabs, shown: readonly PaneId[], id: string): PaneId[] {
  return shown.filter((p) => sets[p].open.includes(id));
}

/**
 * The pane whose active tab changed last: a pane whose active tab moved to another tab (an open,
 * an activation, an auto-open) becomes the last; otherwise it stays.
 */
export function lastMoved(
  before: Readonly<Record<PaneId, string | null>>,
  after: Readonly<Record<PaneId, string | null>>,
  last: PaneId,
): PaneId {
  if (after.secondary !== before.secondary && after.secondary !== null) return "secondary";
  if (after.primary !== before.primary && after.primary !== null) return "primary";
  return last;
}
