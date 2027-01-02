"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { TreeFocus } from "./file-tree";

export type Which = "projects" | "folders" | "mine";

export interface FocusRequest {
  readonly path: string;
  readonly seq: number;
  /** The tree the member was in, or the one asked for. */
  readonly from: Which;
}

/**
 * The request as one tree gets it. A shared folder's rows are in two trees when a project has it
 * attached (KOBE-1209): the focus stays in the one the member was in.
 */
export function requestFor(
  tree: Which,
  request: FocusRequest | null,
  isShared: (path: string) => boolean,
): FocusRequest | null {
  if (request === null || !isShared(request.path)) return request;
  return tree === (request.from === "projects" ? "projects" : "folders") ? request : null;
}

/**
 * Focus across the rail's trees (Projects, Shared Folders, My files). Trees report focus; only the one
 * holding the focus (DOM focus moved into it last) sets the Upload target and the folder note;
 * the other's reports are kept for when it is entered. `focusRow` asks a tree to focus a row.
 */
export function useTreeFocus() {
  const [focus, setFocus] = useState<TreeFocus>({ path: null, folder: "" });
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const focusSource = useRef<Which>("mine");
  const lastFocus = useRef<Record<Which, TreeFocus>>({
    projects: { path: null, folder: "" },
    folders: { path: null, folder: "" },
    mine: { path: null, folder: "" },
  });
  const focusFrom = useMemo(() => {
    const from = (which: Which) => (next: TreeFocus) => {
      lastFocus.current[which] = next;
      if (focusSource.current === which) setFocus(next);
    };
    return { projects: from("projects"), folders: from("folders"), mine: from("mine") };
  }, []);
  const enterTree = (which: Which) => () => {
    if (focusSource.current === which) return;
    focusSource.current = which;
    setFocus(lastFocus.current[which]);
  };
  const focusRow = useCallback(
    (path: string, tree?: Which) =>
      setFocusRequest((prev) => ({
        path,
        seq: (prev?.seq ?? 0) + 1,
        from: tree ?? focusSource.current,
      })),
    [],
  );
  return { focus, focusRequest, focusFrom, enterTree, focusRow };
}
