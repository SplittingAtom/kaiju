"use client";

import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { DraftProjectIssue } from "../../lib/chat/session";
import { createProjectsApi, type Project } from "../../lib/projects/api";
import { ChatSessionContext, useChatSession } from "./kaiju-runtime";
import { useCancelThreadOpening } from "./thread-on-screen";

/** The draft's project id and the refusal of its last send (NC5), re-read when either changes. */
export function useDraftProjectState(): {
  readonly projectId: string | null;
  readonly issue: DraftProjectIssue | null;
} {
  const session = useChatSession();
  const projectId = useSyncExternalStore(
    session.subscribeDraftProject,
    () => session.draftProjectId,
    () => null,
  );
  const issue = useSyncExternalStore(
    session.subscribeDraftProject,
    () => session.draftProjectIssue,
    () => null,
  );
  return { projectId, issue };
}

/** The workspace's live projects (every non-archived one the API returns), or null while loading. */
export function useWorkspaceProjects(wanted: boolean): readonly Project[] | null {
  const session = useChatSession();
  const [projects, setProjects] = useState<readonly Project[] | null>(null);
  // Read again when a project was made from this page (KOBE-586).
  const version = useSyncExternalStore(
    session.subscribeDraftProject,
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
 * Ends the draft's project (NC4) and its shared folders (KOBE-1209): what New conversation does before it opens a fresh draft. Needed
 * beyond `onThreadIdChange`, which says nothing when a new draft is already on screen. For the
 * same reason it also stops waiting for a thread the address asked for that has not opened yet
 * (KOBE-866 review H1): the runtime's new draft is already on screen in its place. A no-op
 * without a chat session.
 */
export function useEndDraftProject(): () => void {
  const session = useContext(ChatSessionContext);
  const cancelOpening = useCancelThreadOpening();
  return useCallback(() => {
    cancelOpening();
    session?.endDraft();
  }, [session, cancelOpening]);
}

/** The conversation header's project name (TT1): the same lookup as the draft's. */
export const useProjectName = useDraftProjectName;
