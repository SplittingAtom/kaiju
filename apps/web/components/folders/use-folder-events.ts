"use client";

import { useEffect, useRef } from "react";
import { onWorkspaceMoved } from "../../lib/files/page-events";
import type { WorkspaceMoved } from "../../lib/files/workspace-events";

function useMoved(teamId: string, what: keyof WorkspaceMoved, reload: () => void): void {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(
    () =>
      onWorkspaceMoved(teamId, (moved) => {
        if (moved[what]) latest.current();
      }),
    [teamId, what],
  );
}

/** Calls `reload` when the Workspace's projects, folders or what is attached change (KOBE-1209). */
export const useProjectsMoved = (teamId: string, reload: () => void): void =>
  useMoved(teamId, "projects", reload);

/** Calls `reload` only when folders are attached, marked, renamed or archived (KOBE-1209). */
export const useFoldersMoved = (teamId: string, reload: () => void): void =>
  useMoved(teamId, "folders", reload);
