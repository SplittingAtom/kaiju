/**
 * The chat's stream of Workspace changes for the pages shown over it (KOBE-1209): they render
 * outside the chat's providers, and a second stream per page would count against the member's
 * limit. The chat announces its feed; a page hears it while both are there.
 */
import type { WorkspaceEventFeed, WorkspaceMoved } from "./workspace-events";

type Listener = (moved: WorkspaceMoved) => void;

interface Heard {
  readonly teamId: string;
  readonly listener: Listener;
  stop: (() => void) | undefined;
}

const feeds = new Map<string, WorkspaceEventFeed>();
const pages = new Set<Heard>();

export function announceWorkspaceFeed(teamId: string, feed: WorkspaceEventFeed): () => void {
  const connect = (next: WorkspaceEventFeed | undefined) => {
    for (const page of pages) {
      if (page.teamId !== teamId) continue;
      page.stop?.();
      page.stop = next?.subscribe(page.listener);
    }
  };
  feeds.set(teamId, feed);
  connect(feed);
  return () => {
    if (feeds.get(teamId) !== feed) return;
    feeds.delete(teamId);
    connect(undefined);
  };
}

export function onWorkspaceMoved(teamId: string, listener: Listener): () => void {
  const page: Heard = { teamId, listener, stop: feeds.get(teamId)?.subscribe(listener) };
  pages.add(page);
  return () => {
    pages.delete(page);
    page.stop?.();
  };
}
