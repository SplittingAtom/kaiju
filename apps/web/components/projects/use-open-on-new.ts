"use client";

import { useEffect, useRef } from "react";

/** The address fragment that opens a list page's create panel. */
const NEW_HASH = "#new";
/** The list pages with their create panel open (the +s of the rail's sections, UI4). */
export const NEW_PROJECT_HREF = `/me/projects${NEW_HASH}`;
export const NEW_FOLDER_HREF = `/me/folders${NEW_HASH}`;

/**
 * Opens the create panel once when the page was asked for it (`#new`: the + of a section in the
 * Workspace Rail, KOBE-1204). The fragment then goes, so a reload or Back doesn't ask again.
 */
export function useOpenOnNew(allowed: boolean, open: () => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (window.location.hash !== NEW_HASH) return;
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
    if (allowed) latest.current();
  }, [allowed]);
}
