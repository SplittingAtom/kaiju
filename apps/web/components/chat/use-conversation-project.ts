"use client";

import { useContext, useSyncExternalStore } from "react";
import type { ProjectRef } from "../projects/project-work";
import { visibilityOf } from "../../lib/chat/share";
import { UNTITLED_THREAD } from "../../lib/chat/fork";
import { newDraftKey } from "../../lib/chat/panes";
import { visible } from "../../lib/security/visible";
import { ChatSessionContext } from "./kaiju-runtime";
import { useConversationFolders } from "../folders/use-conversation-folders";
import { useFocusedPane } from "./pane-context";
import { useOwnConversation, useSecondConversation } from "./second-conversation";

const noSubscribe = () => () => {};
const NOT_MOVABLE = "Wait for the current run to finish: it uses the current project.";

/**
 * FP3 (amended 2026-11-10): the Files panel shows "editing ●" on project rows only in a
 * conversation that is in a project and shared (project or team). A private one (no project, or
 * shared with no one; a new conversation is private until shared) shows none.
 */
export function showsEditingMarks(
  projectId: string | null,
  summary: Parameters<typeof visibilityOf>[0],
): boolean {
  return projectId !== null && visibilityOf(summary) !== "private";
}

/**
 * What the Files panel needs of the conversation on screen (KOBE-590, FP2, FP4), the focused pane's
 * in a split (KOBE-1209): its project (or the draft's, in a new conversation), its shared folders,
 * its name where there are two, whether the member may move it, and the two actions of a project's
 * menu. Needs the chat around it (the rail has it).
 */
export function useConversationProject() {
  const session = useContext(ChatSessionContext);
  const first = useOwnConversation();
  const second = useSecondConversation();
  const pane = useFocusedPane();
  const { threadId, summary, busy, startNew } = pane === "secondary" && second ? second : first;
  const draft = newDraftKey(pane);
  const draftProjectId = useSyncExternalStore(
    session?.drafts.subscribe ?? noSubscribe,
    () => session?.drafts.get(draft).projectId ?? null,
    () => null,
  );
  const onThread = threadId !== null && summary !== undefined;
  const activeProjectId = threadId !== null ? (summary?.projectId ?? null) : draftProjectId;
  const folders = useConversationFolders(threadId, summary, draft);
  const own = onThread && summary.readOnly !== true;
  const showEditing = onThread && showsEditingMarks(activeProjectId, summary);
  const name =
    second === null
      ? undefined
      : threadId === null
        ? "the new conversation"
        : `“${visible(summary?.title || UNTITLED_THREAD)}”`;

  const newConversationIn = session
    ? (project: ProjectRef) => {
        const choose = () => session.drafts.setProject(draft, project.id);
        startNew();
        choose();
        // A switch that settles a frame later ends the draft's project again: set it once more.
        setTimeout(choose, 0);
      }
    : undefined;

  const moveHere =
    session && own && threadId !== null
      ? async (project: ProjectRef): Promise<string | undefined> => {
          if (busy) return NOT_MOVABLE;
          const res = await session.organize(threadId, {
            action: "move",
            projectId: project.id,
          });
          if (res.ok) return undefined;
          return res.error.code === "project_not_found"
            ? "You can't start conversations in that project, so this one can't move there."
            : res.error.message;
        }
      : undefined;

  /**
   * A project was just made from a Files folder (KOBE-586, PF6): the project controls read the
   * list again, and a new conversation with no project yet takes it as its draft project.
   */
  const offerProject = session
    ? (project: ProjectRef) => {
        session.projectsChanged();
        if (threadId === null && draftProjectId === null) {
          session.drafts.setProject(draft, project.id);
        }
      }
    : undefined;

  return { activeProjectId, showEditing, newConversationIn, moveHere, offerProject, folders, name };
}
