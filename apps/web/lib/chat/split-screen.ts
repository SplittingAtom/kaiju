/**
 * Split conversations SC-D (KOBE-919), the pure half: which threads on screen are not seen (spec
 * §4.4: a collapsed pane does not count as seen, nor, alike, the collapsed conversation column of
 * KOBE-913, nor below 820 px the pane the switcher hides), the browser tab's title naming both
 * panes, and announcements that say which conversation they belong to.
 */
import type { PanesCollapsed } from "../shell/columns";

type PaneId = "primary" | "secondary";

export interface PaneThreads {
  /** The first pane's thread (undefined: a new conversation). */
  readonly first: string | undefined;
  /** The second pane's (null: a new conversation; undefined: no second pane). */
  readonly second: string | null | undefined;
}

export interface PaneVisibility {
  /** The conversation column is collapsed to its strip (KOBE-913). */
  readonly conversationCollapsed: boolean;
  /** Which of two panes show as strips (KOBE-918). */
  readonly panes: PanesCollapsed;
  /** Below 820 px: one pane on screen, the focused one. */
  readonly switcher: boolean;
  readonly focused: PaneId;
}

/** The threads on screen that are not seen: their activity may still become unread. */
export function notSeen(on: PaneThreads, how: PaneVisibility): readonly string[] {
  const split = on.second !== undefined;
  const hidden = (pane: PaneId): boolean => {
    if (!split) return pane === "primary" && how.conversationCollapsed;
    if (how.switcher) return pane !== how.focused;
    return how.conversationCollapsed || how.panes[pane];
  };
  const out: string[] = [];
  if (on.first !== undefined && hidden("primary")) out.push(on.first);
  if (typeof on.second === "string" && hidden("secondary")) out.push(on.second);
  return out;
}

/** Each title's length in the tab while two are open, so the site name stays in view. */
const TAB_TITLE_MAX = 40;

const cut = (title: string) =>
  [...title].length <= TAB_TITLE_MAX
    ? title
    : `${[...title].slice(0, TAB_TITLE_MAX - 1).join("")}…`;

/** The tab's title while two conversations are open: both, the first pane's first. */
export function splitDocumentTitle(first: string | null, second: string | null): string | null {
  if (first !== null && second !== null) return `${cut(first)} | ${cut(second)}`;
  return first ?? second;
}

/** A pane's announcement, naming its conversation while two are open. */
export function paneAnnouncement(text: string, title: string, split: boolean): string {
  return split && text !== "" ? `${title}: ${text}` : text;
}
