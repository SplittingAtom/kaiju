"use client";

import { useMemo, useRef } from "react";
import type { FilesApi } from "../../lib/files/api";
import { withDirectSaving, type DirectTarget } from "../../lib/projects/direct-files-api";
import { editsDirectly, projectSlugOf, PROJECTS_FOLDER } from "../../lib/projects/workspace";
import { useWorkspaceProjects, type WorkspaceProjects } from "./workspace-projects";

/**
 * `api` with writes to projects that save directly, and to shared folders (KOBE-1204), going to
 * them (KOBE-1203). The same
 * object for the same `api`, so an open editor is not read again when the project list is; without
 * the chat's projects it is `api` itself.
 */
export function useDirectFilesApi(api: FilesApi): FilesApi {
  const ctx = useWorkspaceProjects();
  const latest = useRef<WorkspaceProjects | null>(ctx);
  latest.current = ctx;
  const files = ctx?.direct;
  const commits = ctx?.commits;
  return useMemo(() => {
    if (files === undefined || commits === undefined) return api;
    return withDirectSaving(api, {
      files,
      commits,
      targetOf: (path): DirectTarget | undefined => {
        const slug = projectSlugOf(path);
        const known = latest.current;
        const project =
          slug === undefined ? undefined : (known?.bySlug.get(slug) ?? known?.folders.get(slug));
        if (!project || !editsDirectly(project)) return undefined;
        const root = `${PROJECTS_FOLDER}/${project.slug}`;
        return {
          id: project.id,
          slug: project.slug,
          name: project.name,
          path: path === root ? "" : path.slice(root.length + 1),
        };
      },
    });
  }, [api, files, commits]);
}
