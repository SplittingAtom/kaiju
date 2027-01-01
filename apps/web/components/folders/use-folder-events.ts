"use client";

import { useEffect, useRef } from "react";
import { onWorkspaceMoved } from "../../lib/files/page-events";

/** Calls `reload` when the Workspace's projects, folders or what is attached change (KOBE-1209). */
export function useProjectsMoved(teamId: string, reload: () => void): void {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(
    () =>
      onWorkspaceMoved(teamId, (moved) => {
        if (moved.projects) latest.current();
      }),
    [teamId],
  );
}
