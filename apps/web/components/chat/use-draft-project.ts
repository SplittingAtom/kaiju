"use client";

import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { NewDraft } from "../../lib/chat/new-drafts";
import { createProjectsApi, type Project } from "../../lib/projects/api";
import { ChatSessionContext, useChatSession } from "./kaiju-runtime";
import { useNewDraftKey } from "./pane-context";
import { useCancelThreadOpening } from "./thread-on-screen";

/** This pane's new conversation: its project, why its last send was refused (NC5), if it is sent. */
export function useNewDraft(): NewDraft {
  const { drafts } = useChatSession();
  const key = useNewDraftKey();
  const get = () => drafts.get(key);
  return useSyncExternalStore(drafts.subscribe, get, get);
}

/** The workspace's live projects (every non-archived one the API returns), or null while loading. */
export function useWorkspaceProjects(wanted: boolean): readonly Project[] | null {
  const session = useChatSession();
  const [projects, setProjects] = useState<readonly Project[] | null>(null);
  // Read again when a project was made from this page (KOBE-586).
  const version = useSyncExternalStore(
    session.subscribeProjects,
    () => session.projectsVersion,
    () => 0,
  );
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    session.projects().then(
      (res) => {
        if (current && res.ok) setProjects(res.data);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [session, wanted, version]);
  return projects;
}

/** A project's name by id: the draft's, or a conversation's (null: none, or still loading). */
export function useDraftProjectName(projectId: string | null): string | null {
  const session = useChatSession();
  const projects = useWorkspaceProjects(projectId !== null);
  const [fetched, setFetched] = useState<{ id: string; name: string } | null>(null);
  const listed = projects?.find((p) => p.id === projectId)?.name ?? null;
  useEffect(() => {
    // Not in the live list (archived, or access lost): ask for it by id so the header still names it.
    if (projectId === null || projects === null || listed !== null) return;
    let current = true;
    void createProjectsApi(session.teamId)
      .get(projectId)
      .then((res) => {
        if (current && res.ok) setFetched({ id: projectId, name: res.data.name });
      });
    return () => {
      current = false;
    };
  }, [session, projectId, projects, listed]);
  if (projectId === null) return null;
  return listed ?? (fetched?.id === projectId ? fetched.name : null);
}

/**
 * Ends the pane's draft, its project (NC4) and its shared folders (KOBE-1209): what New
 * conversation does before it opens a fresh draft. Needed beyond `onThreadIdChange`, which says nothing when a new draft is already on screen. For the
 * same reason it also stops waiting for a thread the address asked for that has not opened yet
 * (KOBE-866 review H1): the runtime's new draft is already on screen in its place. A no-op
 * without a chat session.
 */
export function useEndDraftProject(): () => void {
  const session = useContext(ChatSessionContext);
  const draft = useNewDraftKey();
  const cancelOpening = useCancelThreadOpening();
  return useCallback(() => {
    cancelOpening();
    session?.drafts.end(draft);
  }, [session, draft, cancelOpening]);
}

/** The conversation header's project name (TT1): the same lookup as the draft's. */
export const useProjectName = useDraftProjectName;
