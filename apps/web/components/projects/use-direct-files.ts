"use client";

import { useMemo, useRef } from "react";
import type { ApiResult } from "../../lib/api/client";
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
    /** The member's own files refuse a folder that had their checkout: its mode may be another. */
    const heard = <T extends ApiResult<unknown>>(path: string, res: T): T => {
      if (!res.ok && res.error.code === "read_only" && projectSlugOf(path) !== undefined) {
        latest.current?.reload();
      }
      return res;
    };
    const own: FilesApi = {
      ...api,
      save: async (path, ...rest) => heard(path, await api.save(path, ...rest)),
      upload: async (folder, file) => heard(folder, await api.upload(folder, file)),
      remove: async (path, seen) => heard(path, await api.remove(path, seen)),
      move: async (from, to) => heard(to, heard(from, await api.move(from, to))),
      createFolder: async (folder, name) => heard(folder, await api.createFolder(folder, name)),
    };
    return withDirectSaving(own, {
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
