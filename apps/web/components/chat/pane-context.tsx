"use client";

import { createContext, useContext } from "react";
import { newDraftKey, type PaneId } from "../../lib/chat/panes";

export type { PaneId };

/**
 * Which conversation pane a component is in (split conversations, SC-A, KOBE-916): the first
 * (`primary`, the only one without a split) or the second (`secondary`).
 */
export const PaneContext = createContext<PaneId>("primary");

export function usePane(): PaneId {
  return useContext(PaneContext);
}

/** An element id unique per pane: `base` in the first pane, `base-2` in the second. */
export function paneDomId(base: string, pane: PaneId): string {
  return pane === "primary" ? base : `${base}-2`;
}

export function usePaneDomId(base: string): string {
  return paneDomId(base, usePane());
}

/** The draft key of this pane's new conversation (`newDraftKey`). */
export function useNewDraftKey(): string {
  return newDraftKey(usePane());
}

export const COMPOSER_ID = "kaiju-composer";
export const COMPOSER_HINT_ID = "kaiju-composer-hint";
export const THREAD_TITLE_ID = "kaiju-thread-title";

/** Whether an element is a pane's message box (either pane's). */
export function isComposerInput(el: Element | null): boolean {
  return el !== null && (el.id === COMPOSER_ID || el.id === paneDomId(COMPOSER_ID, "secondary"));
}

/**
 * The focused pane (SC-A): the one the member last clicked or typed in; always the first without
 * a second pane. Read outside the panes (the rail's New conversation, SC-7).
 */
export const FocusedPaneContext = createContext<PaneId>("primary");

export function useFocusedPane(): PaneId {
  return useContext(FocusedPaneContext);
}
