"use client";

import { useAui, useAuiState } from "@assistant-ui/react";
import { useContext, useEffect, useMemo } from "react";
import { adjacentThread, threadOrder } from "../../lib/chat/thread-groups";
import { onShowFilesRequest } from "../../lib/shell/files-request";
import type { MenuBinding, MenuBindings } from "../../lib/shell/menu";
import { useArtifactPanel, type ArtifactPanelApi } from "../chat/artifact-state";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { useDetail } from "../chat/detail";
import { useEndDraftProject } from "../chat/use-draft-project";
import { useColumns, type ColumnsApi } from "./column-state";
import { useBindCommands } from "./command-bindings";
import { useRail, type RailApi } from "./rail-state";
import { toggleTheme, useTheme } from "./use-theme";
import { useThreadGroups } from "./thread-groups";

const NO_ARTIFACTS = "This conversation has no artifacts yet.";
const FIRST = "This is the first conversation.";
const LAST = "This is the last conversation.";
const NO_THREADS = "There are no other conversations.";

/** The rail's own toggle (Mod+B): collapses or expands it, as its button does (saved when docked). */
function railBinding(rail: RailApi): MenuBinding {
  return {
    label: rail.collapsed ? "Expand the rail" : "Collapse the rail",
    onSelect: () => rail.toggle(!rail.collapsed),
  };
}

/** Hiding the column with the focus in it puts the focus back on the conversation. */
function artifactsBinding(panel: ArtifactPanelApi): MenuBinding {
  const showing = panel.openId !== null && !panel.hidden;
  return {
    label: showing ? "Hide the artifact column" : "Show the artifact column",
    onSelect: () => {
      const column = document.getElementById("kaiju-artifact-column");
      const inside = column?.contains(document.activeElement) === true;
      if (panel.toggleColumn() && inside) document.getElementById("kaiju-chat-main")?.focus();
    },
    blocker: panel.openId === null && !panel.artifacts?.length ? NO_ARTIFACTS : null,
  };
}

/**
 * Collapse or expand a column (KOBE-913: Mod+Shift+, and Mod+Shift+.), as its button and strip do
 * (saved per window band). Unavailable, with the reason, without an artifact column on screen or
 * below 820 px.
 */
function columnsBindings(columns: ColumnsApi): MenuBindings {
  return {
    "collapse-artifacts": {
      label: columns.artifactCollapsed
        ? "Expand the artifact column"
        : "Collapse the artifact column",
      onSelect: () => columns.collapse("artifact", !columns.artifactCollapsed),
      blocker: columns.blocker,
    },
    "collapse-conversation": {
      label: columns.conversationCollapsed
        ? "Expand the conversation"
        : "Collapse the conversation",
      onSelect: () => columns.collapse("conversation", !columns.conversationCollapsed),
      blocker: columns.blocker,
    },
  };
}

/**
 * The workspace's own actions for the command listings and the shortcuts (KOBE-224, KOBE-225),
 * bound once for the chat whatever the layout shows (collapsed rail, drawer, one column): Files
 * (Mod+Shift+F, `/files`), the rail's toggle, the artifact column, Detail, the theme, and
 * collapsing the artifact column or the conversation (KOBE-913). New conversation and
 * previous/next conversation act on a pane: `PaneCommands`.
 */
export function AppCommands() {
  const rail = useRail();
  const panel = useArtifactPanel();
  const columns = useColumns();
  const detail = useDetail();
  const theme = useTheme();
  // KOBE-819: a Repo conversion notice in the bell (outside the rail) shows the Files panel.
  useEffect(() => (rail ? onShowFilesRequest(() => rail.reveal("files")) : undefined), [rail]);
  useBindCommands({
    ...(rail
      ? { files: { onSelect: () => rail.reveal("files") }, "toggle-rail": railBinding(rail) }
      : {}),
    ...(panel ? { "toggle-artifacts": artifactsBinding(panel) } : {}),
    ...(columns ? columnsBindings(columns) : {}),
    detail: {
      label: detail.expanded ? "Hide all details" : "Show all details",
      onSelect: detail.toggle,
    },
    theme: { label: theme === "dark" ? "Light theme" : "Dark theme", onSelect: toggleTheme },
  });
  return null;
}

/**
 * Previous and next conversation (Mod+[ and Mod+]) in the rail's exact order (its groups, from
 * the same provider), folded groups included, Archived and Trash left out; no wrapping.
 */
function useThreadSteps(): MenuBindings {
  const aui = useAui();
  const { groups } = useThreadGroups();
  const current = useAuiState((s) => s.threads.mainThreadId);
  const activity = useContext(ChatSessionContext)?.activity;
  // Never onto the other pane's thread (split conversations SC-A: one view per thread).
  const order = useMemo(
    () => threadOrder(groups).filter((id) => id === current || !activity?.isOnScreen(id)),
    [groups, current, activity],
  );
  const step = (dir: -1 | 1, end: string): MenuBinding => {
    const target = adjacentThread(order, current, dir);
    const others = order.some((id) => id !== current);
    return {
      onSelect: () => {
        if (target !== null) aui.threads.switchToThread(target);
      },
      blocker: !others ? NO_THREADS : target === null ? end : null,
    };
  };
  return { "previous-thread": step(-1, FIRST), "next-thread": step(1, LAST) };
}

/**
 * A conversation pane's own actions (split conversations SC-A, KOBE-916): New conversation (what
 * `ThreadListPrimitive.New` calls; SC-7: it replaces the focused pane) and previous/next
 * conversation, on the pane's runtime. Rendered inside each pane's `CommandScope`, so the palette
 * and the shortcuts act on the focused pane.
 */
export function PaneCommands() {
  const aui = useAui();
  const steps = useThreadSteps();
  const endDraftProject = useEndDraftProject();
  useBindCommands({
    "new-thread": {
      onSelect: () => {
        endDraftProject();
        aui.threads.switchToNewThread();
      },
    },
    ...steps,
  });
  return null;
}
