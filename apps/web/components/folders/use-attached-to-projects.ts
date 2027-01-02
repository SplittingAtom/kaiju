"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Project } from "../../lib/projects/api";
import { projectFolderPath } from "../../lib/projects/files-panel";
import type { WorkspaceProjects } from "../projects/workspace-projects";

const none = () => () => undefined;
const NOTHING: ReadonlyMap<string, readonly Project[]> = new Map();

/**
 * The shared folders attached to each project that is open in the rail, by the project's slug
 * (KOBE-1209, AT1). A project's are read when it is opened, and kept current while it is.
 */
export function useAttachedToOpenProjects(
  ctx: WorkspaceProjects | null,
  expanded: ReadonlySet<string>,
): ReadonlyMap<string, readonly Project[]> {
  const attached = ctx?.attached;
  const bySlug = ctx?.bySlug;
  const folders = ctx?.folders;
  const open = useMemo(
    () => [...(bySlug?.values() ?? [])].filter((p) => expanded.has(projectFolderPath(p.slug))),
    [bySlug, expanded],
  );
  const states = useSyncExternalStore(
    attached?.subscribe ?? none,
    () => attached?.snapshot(),
    () => undefined,
  );

  /** One watch per open project, so that opening another reads only that one. */
  const watches = useRef(new Map<string, () => void>());
  useEffect(() => {
    if (attached === undefined) return;
    const wanted = new Set(open.map((p) => p.id));
    for (const [id, stop] of watches.current) {
      if (wanted.has(id)) continue;
      stop();
      watches.current.delete(id);
    }
    for (const id of wanted) {
      if (!watches.current.has(id)) {
        watches.current.set(id, attached.watch({ kind: "project", id }));
      }
    }
  }, [attached, open]);
  useEffect(() => {
    const held = watches.current;
    return () => {
      for (const stop of held.values()) stop();
      held.clear();
    };
  }, [attached]);

  return useMemo(() => {
    if (states === undefined || open.length === 0) return NOTHING;
    const out = new Map<string, readonly Project[]>();
    for (const project of open) {
      const known = (states.get(`project:${project.id}`)?.folders ?? []).flatMap((f) => {
        const folder = folders?.get(f.slug);
        return folder === undefined ? [] : [folder];
      });
      if (known.length > 0) out.set(project.slug, known);
    }
    return out.size === 0 ? NOTHING : out;
  }, [states, open, folders]);
}
