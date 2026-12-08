"use client";

import { useEffect } from "react";
import { artifactPanes } from "../../lib/chat/column-tabs";
import { notSeen } from "../../lib/chat/split-screen";
import { useColumns } from "../shell/column-state";
import type { ChatSession } from "../../lib/chat/session";
import { useReportArtifactPanes } from "./artifact-state";
import type { PaneId } from "./pane-context";
import { useSplit } from "./split-state";

const NO_PANES = { primary: false, secondary: false } as const;

/**
 * The threads on screen are seen: never "new activity" (KOBE-453, the Threads button's dot), up to
 * two with split conversations (SC-A). A collapsed pane, the collapsed conversation column
 * (KOBE-913) and, below 820 px, the pane the switcher hides are on screen but not seen (spec §4.4,
 * KOBE-919): what finishes there still becomes new activity.
 */
export function OnScreenThreads({
  session,
  first,
  second,
  focused,
}: {
  readonly session: ChatSession;
  readonly first: string | undefined;
  readonly second: string | null | undefined;
  readonly focused: PaneId;
}) {
  const columns = useColumns();
  const switcher = useSplit()?.view.kind === "switcher";
  const conversationCollapsed = columns?.conversationCollapsed ?? false;
  const panes = columns?.panes ?? NO_PANES;
  const hidden = notSeen(
    { first, second },
    { conversationCollapsed, panes, switcher, focused },
  ).join(" ");
  useEffect(
    () =>
      session.activity.setOnScreen(
        second === undefined ? (first ?? null) : [first ?? null, second],
        hidden === "" ? [] : hidden.split(" "),
      ),
    [session, first, second, hidden],
  );
  return null;
}

/**
 * The panes whose open tabs the artifact column lists (KOBE-947, `artifactPanes`): both on screen,
 * one collapsed or hidden by the switcher below 820 px, the other only.
 */
export function ArtifactColumnPanes({
  first,
  second,
  focused,
}: {
  readonly first: string | undefined;
  readonly second: string | null | undefined;
  readonly focused: PaneId;
}) {
  const columns = useColumns();
  const switcher = useSplit()?.view.kind === "switcher";
  const report = useReportArtifactPanes();
  const panes = artifactPanes(
    { first, second },
    {
      conversationCollapsed: columns?.conversationCollapsed ?? false,
      panes: columns?.panes ?? NO_PANES,
      switcher,
      focused,
    },
  ).join(" ");
  useEffect(() => report?.(panes.split(" ") as PaneId[]), [report, panes]);
  return null;
}
