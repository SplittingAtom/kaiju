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

/**
 * A chat of its own inside a pane (KOBE-982: a skill's test chat in the artifact column): its
 * element ids get this suffix, so they never repeat the conversation's (two `kaiju-composer`
 * boxes named each other's label). Only ids: it is not a pane, so the focused pane, the split and
 * the commands never see it, and `isComposerInput` does not count its message box.
 */
export const DomIdScopeContext = createContext<string | null>(null);

/**
 * An element id unique per pane: `base` in the first pane, `base-2` in the second; inside a
 * `DomIdScopeContext` scope, `base-<scope>`.
 */
export function paneDomId(base: string, pane: PaneId, scope: string | null = null): string {
  if (scope !== null) return `${base}-${scope}`;
  return pane === "primary" ? base : `${base}-2`;
}

export function usePaneDomId(base: string): string {
  return paneDomId(base, usePane(), useContext(DomIdScopeContext));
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
