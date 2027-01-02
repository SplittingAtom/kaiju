"use client";

/**
 * One conversation pane's share of the canvas (KOBE-947): its thread's open tabs
 * (remembered per thread, `use-canvas-tabs.ts`), the artifacts the agent creates on its live run
 * (opened by themselves), its thread's artifacts and the files the agent wrote there. Read inside
 * the pane's own runtime, so a second pane sees its own run, not the first pane's.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import type { ArtifactSummaryView } from "../../lib/chat/artifacts";
import type { LiveRun } from "../../lib/chat/live";
import { newDraftKey, type PaneId } from "../../lib/chat/panes";
import type { FileEntry } from "../../lib/files/api";
import { skillTabId } from "../../lib/skills/skill-tabs";
import { agentTabId } from "../../lib/agents/agent-tabs";
import { kaijuExtrasOf, useChatSession } from "./kaiju-runtime";
import { useCanvasTabs, type CanvasTabsApi } from "./use-canvas-tabs";
import { useThreadReadOnly } from "./use-thread-read-only";
import { useThreadFiles } from "./use-thread-files";

interface ArtifactEvent {
  readonly artifact_id: string;
  readonly version: number;
  readonly title?: string | undefined;
}

/** The live run's artifact events, on tool calls and as run notices. */
function artifactEvents(live: LiveRun | undefined): readonly ArtifactEvent[] {
  if (!live) return [];
  const notices = live.notices.flatMap((n) =>
    n.type === "artifact.created" || n.type === "artifact.updated" ? [n.payload] : [],
  );
  return [...Object.values(live.tools).flatMap((t) => t.artifacts), ...notices];
}

/**
 * Artifact events seen on the live run (of `id` only, when given): a change means the list or
 * that artifact moved on. A number, so streamed text deltas don't re-render the caller.
 */
function useArtifactEventCount(id?: string): number {
  return useAuiState(
    (s) =>
      artifactEvents(kaijuExtrasOf(s)?.state.live).filter(
        (e) => id === undefined || e.artifact_id === id,
      ).length,
  );
}

/**
 * Artifacts the agent created (version 1) on the live run of `threadId`, as a stable string of
 * `id\ttitle` lines, so the caller re-renders only when one is added.
 */
function useCreatedOn(threadId: string | undefined): string {
  return useAuiState((s) => {
    const extras = kaijuExtrasOf(s);
    if (threadId === undefined || extras?.state.threadId !== threadId) return "";
    return artifactEvents(extras.state.live)
      .filter((e) => e.version === 1)
      .map((e) => `${e.artifact_id}\t${e.title ?? ""}`)
      .join("\n");
  });
}

/** Opens each artifact the agent creates in `threadId` once; returns the titles it announced. */
function useAgentCreated(
  threadId: string | undefined,
  onCreated: (id: string) => void,
): Readonly<Record<string, string>> {
  const created = useCreatedOn(threadId);
  const seen = useRef(new Set<string>());
  const entries = useMemo(
    () =>
      created === "" ? [] : created.split("\n").map((line) => line.split("\t") as [string, string]),
    [created],
  );
  useEffect(() => {
    for (const [id] of entries) {
      if (seen.current.has(id)) continue;
      seen.current.add(id);
      onCreated(id);
    }
  }, [entries, onCreated]);
  return useMemo(() => Object.fromEntries(entries.filter(([, t]) => t !== "")), [entries]);
}

/**
 * Opens the builder of each skill draft the agent creates on the live run of `threadId` once
 * (KOBE-963, spec SB-2: the builder shows up beside the chat once the draft exists), for the
 * member whose run it is: a reader of a shared conversation gets no tab of a draft not theirs.
 */
function useAgentSkillDrafts(threadId: string | undefined, onCreated: (id: string) => void) {
  useCreatedDrafts(threadId, "skill", onCreated);
}

/**
 * Opens the builder tab of each agent draft the agent creates on the live run of `threadId` once
 * (KOBE-1035, agent builder 5.4: the tab opens on the first save), for the member whose run it
 * is, as skill drafts do.
 */
function useAgentAgentDrafts(threadId: string | undefined, onCreated: (id: string) => void) {
  useCreatedDrafts(threadId, "agent", onCreated);
}

function useCreatedDrafts(
  threadId: string | undefined,
  kind: "skill" | "agent",
  onCreated: (id: string) => void,
) {
  const readOnly = useThreadReadOnly();
  const created = useAuiState((s) => {
    const extras = kaijuExtrasOf(s);
    if (threadId === undefined || extras?.state.threadId !== threadId) return "";
    const live = extras.state.live;
    return ((kind === "skill" ? live?.skillDraftsCreated : live?.agentDraftsCreated) ?? []).join(
      "\n",
    );
  });
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (created === "" || readOnly) return;
    for (const id of created.split("\n")) {
      if (seen.current.has(id)) continue;
      seen.current.add(id);
      onCreated(kind === "skill" ? skillTabId(id) : agentTabId(id));
    }
  }, [created, readOnly, onCreated, kind]);
}

interface ThreadList {
  readonly threadId: string;
  readonly artifacts: readonly ArtifactSummaryView[] | null;
}

/** The thread's artifacts, read again when the live run reports one; drops tabs of gone ones. */
function useThreadArtifacts(
  threadId: string | undefined,
  prune: (existing: ReadonlySet<string>) => void,
): readonly ArtifactSummaryView[] | null {
  const session = useChatSession();
  const events = useArtifactEventCount();
  const [list, setList] = useState<ThreadList | null>(null);
  useEffect(() => {
    if (threadId === undefined) return;
    let current = true;
    void session.api.listArtifacts(threadId).then((res) => {
      if (!current) return;
      // A failed list keeps the tabs: the notice and tool card still open artifacts.
      setList({ threadId, artifacts: res.ok ? res.data.artifacts : null });
      if (res.ok) prune(new Set(res.data.artifacts.map((a) => a.id)));
    });
    return () => {
      current = false;
    };
  }, [session, threadId, events, prune]);
  // Never another thread's artifacts while this one's load.
  return list !== null && list.threadId === threadId ? list.artifacts : null;
}

export interface PaneArtifacts {
  readonly pane: PaneId;
  /** The pane's thread's tabs and their operations. */
  readonly tabs: CanvasTabsApi;
  /** The thread's artifacts; null while they load, when unread, and for a new conversation. */
  readonly artifacts: readonly ArtifactSummaryView[] | null;
  /** Workspace files the agent wrote in the thread (KOBE-488). */
  readonly files: readonly FileEntry[];
  /** Titles the run announced (`artifact.created`), for tabs the list doesn't have yet. */
  readonly createdTitles: Readonly<Record<string, string>>;
  /** Whose messages send the viewed file: the thread id, or the pane's new-draft key. */
  readonly owner: string;
  /**
   * The artifact ids of the pane's live run's artifact events, one per event: an open artifact's
   * content reloads when its count moves, whichever pane's run it is (KOBE-947 review).
   */
  readonly events: readonly string[];
}

/** The pane's share; call it inside the pane's runtime. `threadId` undefined: a new conversation. */
export function usePaneArtifacts(
  teamId: string,
  threadId: string | undefined,
  pane: PaneId,
): PaneArtifacts {
  // assistant-ui's id of the pane's conversation: unchanged when a new one gets its thread id.
  const { drafts } = useChatSession();
  // None while it still shows the one before `threadId`, chosen elsewhere: a new conversation left
  // for an existing one is not the same conversation with its thread id (KOBE-1214).
  const conversation = useAuiState((s) =>
    threadId === undefined ||
    s.threadListItem.remoteId === threadId ||
    drafts.became(newDraftKey(pane), threadId)
      ? s.threadListItem.id
      : undefined,
  );
  const t = useCanvasTabs(threadId === undefined ? null : tabsKey(teamId, threadId), conversation);
  const createdTitles = useAgentCreated(threadId, t.autoOpen);
  // AB-9 (KOBE-1039): a skill draft the agent starts opens beside the agent builder it serves.
  useAgentSkillDrafts(threadId, t.autoOpenBesideAgent);
  useAgentAgentDrafts(threadId, t.autoOpen);
  const artifacts = useThreadArtifacts(threadId, t.prune);
  const files = useThreadFiles(threadId);
  const owner = threadId ?? newDraftKey(pane);
  const eventIds = useAuiState((s) =>
    artifactEvents(kaijuExtrasOf(s)?.state.live)
      .map((e) => e.artifact_id)
      .join("\n"),
  );
  const events = useMemo(() => (eventIds === "" ? [] : eventIds.split("\n")), [eventIds]);
  const { tabs, request, openArtifact, autoOpen, add, activate, closeTab, close, prune, drop } = t;
  const { retargetFiles, autoOpenBesideAgent } = t;
  // A new value only when the state moved (the operations are stable callbacks).
  const api = useMemo<CanvasTabsApi>(
    () => ({
      tabs,
      request,
      openArtifact,
      autoOpen,
      autoOpenBesideAgent,
      add,
      activate,
      closeTab,
      close,
      prune,
      drop,
      retargetFiles,
    }),
    [
      tabs,
      request,
      openArtifact,
      autoOpen,
      autoOpenBesideAgent,
      add,
      activate,
      closeTab,
      close,
      prune,
      drop,
      retargetFiles,
    ],
  );
  return useMemo(
    () => ({ pane, tabs: api, artifacts, files, createdTitles, owner, events }),
    [pane, api, artifacts, files, createdTitles, owner, events],
  );
}
