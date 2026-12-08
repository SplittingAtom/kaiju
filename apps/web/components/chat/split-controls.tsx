"use client";

/**
 * The split's controls (split conversations SC-B, KOBE-917): the title line's Split menu (Open in
 * split, New conversation in split, Side by side or stacked, Close this pane), its × and, below
 * 820 px, the switch to the other conversation; the same actions in the command palette (on the
 * focused pane); and the Threads panel row's Open in split.
 */
import { splitBlocker } from "../../lib/chat/split-layout";
import type { MenuBinding, MenuBindings } from "../../lib/shell/menu";
import { useBindCommands } from "../shell/command-bindings";
import { IconAction } from "../shell/icon-action";
import { ActionMenu } from "../ui/action-menu";
import { useColumns, type ColumnsApi } from "../shell/column-state";
import { COMPOSER_ID, paneDomId, usePane, type PaneId } from "./pane-context";
import { useSplit, type SplitApi } from "./split-state";

export const ON_SCREEN = "It is on screen already.";
export const NO_SPLIT = "Only one conversation is open.";
const NO_OTHER = "There are no other conversations to open.";

const other = (pane: PaneId): PaneId => (pane === "primary" ? "secondary" : "primary");

/** Close this pane: the other fills the column; the focus goes to its message box. */
function closeBinding(split: SplitApi, pane: PaneId): MenuBinding {
  return {
    onSelect: () => {
      split.close(pane);
      requestAnimationFrame(() => document.getElementById("kaiju-composer")?.focus());
    },
    blocker: split.split ? null : NO_SPLIT,
    movesFocus: true,
  };
}

type SplitBindings = Readonly<
  Record<
    | "open-in-split"
    | "new-conversation-in-split"
    | "toggle-split-arrangement"
    | "close-pane"
    | "switch-pane",
    MenuBinding
  >
>;

/** The Split menu's and the palette's bindings; `pane` is the pane they act on. */
export function splitBindings(split: SplitApi, pane: PaneId): SplitBindings {
  const choices = split.threads
    .filter((t) => !split.onScreen.includes(t.id))
    .map((t) => ({ key: t.id, label: t.title, onSelect: () => split.openInSplit(t.id) }));
  const side = split.view.kind === "split" && split.view.arrangement === "side_by_side";
  return {
    // The second pane's composer takes the focus: the menu does not give it back to its button
    // (in the first pane, which would make that pane the focused one again).
    "open-in-split": choices.length > 0 ? { choices, movesFocus: true } : { blocker: NO_OTHER },
    "new-conversation-in-split": { onSelect: split.newInSplit, movesFocus: true },
    "toggle-split-arrangement": {
      label: side ? "Stacked" : "Side by side",
      onSelect: () => split.setArrangement(side ? "stacked" : "side_by_side"),
      blocker: !split.split ? NO_SPLIT : splitBlocker(split.view),
    },
    "close-pane": closeBinding(split, pane),
    "switch-pane": {
      label: "Show the other conversation",
      onSelect: () => split.focus(other(pane)),
      blocker: !split.split
        ? NO_SPLIT
        : split.view.kind === "switcher"
          ? null
          : "Both are on screen.",
    },
  };
}

const COLLAPSED_LABEL = "Open this conversation";

/**
 * The split's keys (SC-D, KOBE-919): Mod+Alt+1 and 2 put the cursor in that pane's message box
 * (a collapsed pane opens first); Mod+Alt+. collapses the focused pane, or opens it again.
 */
export function paneKeyBindings(
  split: SplitApi,
  columns: ColumnsApi | null,
): Readonly<Record<"focus-first-pane" | "focus-second-pane" | "collapse-pane", MenuBinding>> {
  const go = (pane: PaneId): MenuBinding => ({
    onSelect: () => {
      if (columns?.panes[pane] === true) columns.collapsePane(pane, false);
      split.focus(pane);
      requestAnimationFrame(() => document.getElementById(paneDomId(COMPOSER_ID, pane))?.focus());
    },
    blocker: split.split ? null : NO_SPLIT,
    movesFocus: true,
    quietKeyWhenBlocked: true,
  });
  const pane = split.focused;
  const collapsed = columns?.panes[pane] === true;
  return {
    "focus-first-pane": go("primary"),
    "focus-second-pane": go("secondary"),
    "collapse-pane": {
      label: collapsed ? COLLAPSED_LABEL : undefined,
      onSelect: () => columns?.collapsePane(pane, !collapsed),
      blocker: !split.split
        ? NO_SPLIT
        : columns === null
          ? NO_SPLIT
          : collapsed
            ? null
            : columns.paneBlocker(pane),
      // With one conversation the key is Collapse the conversation's to keep (Mod+Shift+.).
      quietKeyWhenBlocked: !split.split,
    },
  };
}

/** The split's actions for the palette and keys (unscoped: they act on the focused pane). */
export function SplitCommands() {
  const split = useSplit();
  const columns = useColumns();
  useBindCommands(split ? splitKeyBindings(split, columns) : {});
  return null;
}

/** The palette's and keys' bindings: Close this pane's key is quiet with one pane (KOBE-919). */
function splitKeyBindings(split: SplitApi, columns: ColumnsApi | null): MenuBindings {
  const menu = splitBindings(split, split.focused);
  return {
    ...menu,
    "close-pane": { ...menu["close-pane"], quietKeyWhenBlocked: true },
    ...paneKeyBindings(split, columns),
  };
}

/**
 * The pane's split controls at the end of its title line: below 820 px the switch to the other
 * conversation, the Split menu, and the × that closes this pane.
 */
export function PaneSplitControls() {
  const split = useSplit();
  const pane = usePane();
  if (split === null) return null;
  const {
    "switch-pane": switchPane,
    "toggle-split-arrangement": arrange,
    "close-pane": close,
    ...opens
  } = splitBindings(split, pane);
  // With one pane the menu only opens a second; arranging and closing need two.
  const menu: MenuBindings = split.split
    ? { ...opens, "toggle-split-arrangement": arrange, "close-pane": close }
    : opens;
  const number = pane === "primary" ? 1 : 2;
  return (
    <span className="ms-auto flex items-center gap-1">
      {split.split && split.view.kind === "switcher" && (
        <IconAction
          command="switch-pane"
          size="sm"
          label={`Show the other conversation (this is ${number} of 2)`}
          onClick={switchPane.onSelect}
        />
      )}
      <ActionMenu trigger="split-actions" label="Split" scope="split-menu" bindings={menu} />
      {split.split && (
        <IconAction
          command="close-pane"
          size="sm"
          label="Close this pane"
          onClick={close.onSelect}
        />
      )}
    </span>
  );
}

/** A Threads panel row's Open in split (its thread in the second pane). */
export function useRowSplitBinding(threadId: string | undefined): MenuBindings {
  const split = useSplit();
  if (split === null || threadId === undefined) return {};
  return {
    "open-thread-in-split": {
      onSelect: () => split.openInSplit(threadId),
      blocker: split.onScreen.includes(threadId) ? ON_SCREEN : null,
      movesFocus: true,
    },
  };
}
