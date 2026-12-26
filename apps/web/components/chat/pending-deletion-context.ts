"use client";

import { createContext, useContext } from "react";

/**
 * The active Workspace is pending deletion (KOBE-791, spec delete-workspace §5.4): read-only, not
 * hidden. Null when it is active. Provided by the chat app from `/v1/me/teams`, which it reads
 * again whenever the server answers 409 `workspace_pending_deletion`. Its own module (KOBE-1080),
 * so the chat app provides it without loading the composer.
 */
export interface PendingDeletion {
  readonly deleteAfter: string | null;
}

export const PendingDeletionContext = createContext<PendingDeletion | null>(null);

export function usePendingDeletion(): PendingDeletion | null {
  return useContext(PendingDeletionContext);
}
