"use client";

import { useMemo, useRef } from "react";
import type { ApiError, ApiResult } from "../../lib/api/client";
import type { FilesApi } from "../../lib/files/api";
import type { Project, ProjectFile } from "../../lib/projects/api";
import { projectCommitFrameUrl } from "../../lib/projects/commits-api";
import { headListing } from "../../lib/projects/files-panel";
import { PROJECTS_FOLDER, projectSlugOf } from "../../lib/projects/workspace";
import { useWorkspaceProjects, type WorkspaceProjects } from "../projects/workspace-projects";

/** How long a project's head file list is reused while folders of it open (ms). */
const HEAD_TTL_MS = 10_000;

/**
 * The Files tree's listing API with the projects that are not mounted (KOBE-590, FP4): where the
 * member's own files have no `projects/<slug>` folder, a known project lists from its head
 * (`GET /v1/projects/:id/files`, readers too), read-only and without mounting. A mounted project,
 * and everything outside projects/, is the wrapped API's answer; a missing projects/ folder is an
 * empty one (the Projects section lists every project, mounted or not). The cache is dropped
 * when the workspace says its projects changed (KOBE-599), so heads are never older than that.
 *
 * A shared folder (KOBE-1204) lists the same way, and its files also open and download from its
 * latest version when they are not in the member's sandbox: reading one needs no conversation. A
 * write drops the lists read before it.
 */
export type ProjectHeadsApi = FilesApi & {
  /** Drops the cached head lists (a project changed, KOBE-599): the next listing reads them. */
  forget(): void;
};

const isMissing = (error: ApiError) => error.status === 404 && error.code === "not_found";

/** The path inside `projects/<slug>` ("" = the project itself). */
const insideOf = (path: string, slug: string) =>
  path.slice(PROJECTS_FOLDER.length + slug.length + 2);

/** The shared folder `slug`; asked for when the chat has not read its folders yet (a reload). */
async function folderOf(ctx: WorkspaceProjects, slug: string): Promise<Project | undefined> {
  const known = ctx.folders.get(slug);
  if (known !== undefined || ctx.foldersStatus === "ready" || ctx.bySlug.has(slug)) return known;
  const list = await ctx.foldersApi.list(true);
  return list.ok ? list.data.find((f) => f.slug === slug) : undefined;
}

export function useProjectHeads(api: FilesApi): ProjectHeadsApi {
  const ctx = useWorkspaceProjects();
  const latest = useRef<WorkspaceProjects | null>(ctx);
  latest.current = ctx;
  return useMemo(() => {
    const cache = new Map<
      string,
      { at: number; files: Promise<ApiResult<readonly ProjectFile[]>> }
    >();
    const heads = (id: string, projects: WorkspaceProjects["projects"]) => {
      const hit = cache.get(id);
      if (hit && Date.now() - hit.at < HEAD_TTL_MS) return hit.files;
      const files = projects.files(id);
      cache.set(id, { at: Date.now(), files });
      return files;
    };
    /** HTML pages of folder files read from a version: served from that version. */
    const frames = new Map<string, string>();
    /** A read of the member's own copy, else of the shared folder's latest version. */
    const orFromFolder = async <T>(
      path: string,
      own: Promise<ApiResult<T>>,
      fromVersion: (
        commits: WorkspaceProjects["commits"],
        id: string,
        seq: number,
        inside: string,
      ) => Promise<ApiResult<T>>,
    ): Promise<ApiResult<T>> => {
      const real = await own;
      const current = latest.current;
      const slug = projectSlugOf(path);
      if (real.ok || !isMissing(real.error) || current === null || slug === undefined) {
        if (real.ok) frames.delete(path);
        return real;
      }
      const folder = await folderOf(current, slug);
      if (folder === undefined) return real;
      const history = await current.commits.history(folder.id);
      if (!history.ok) return { ok: false, error: history.error };
      const seq = history.data.commits[0]?.seq;
      if (seq === undefined) return real;
      const inside = insideOf(path, slug);
      frames.set(path, projectCommitFrameUrl(folder.id, seq, inside, api.teamId));
      return fromVersion(current.commits, folder.id, seq, inside);
    };
    const { direct } = api;
    /** The HTML page at `path` is served from version `seq` from now on, when it was from one. */
    const reframe = (path: string, id: string, seq: number) => {
      const slug = projectSlugOf(path);
      if (slug === undefined || !frames.has(path)) return;
      frames.set(path, projectCommitFrameUrl(id, seq, insideOf(path, slug), api.teamId));
    };
    /** A write: the lists read before it are old, whatever it answered (KOBE-1204). */
    const writing = async <T>(write: Promise<T>): Promise<T> => {
      const res = await write;
      cache.clear();
      return res;
    };
    return {
      ...api,
      forget: () => cache.clear(),
      save: async (path, base, text, proposal) => {
        const res = await writing(api.save(path, base, text, proposal));
        const at = direct?.targetOf(path);
        if (res.ok && at !== undefined && frames.has(path)) {
          const history = await latest.current?.commits.history(at.id);
          const seq = history?.ok ? history.data.commits[0]?.seq : undefined;
          if (seq !== undefined) reframe(path, at.id, seq);
        }
        return res;
      },
      // Take theirs shows the version it downloads, so the page comes from that one too.
      direct: direct && {
        ...direct,
        commits: {
          ...direct.commits,
          downloadAt: (id, seq, inside) => {
            for (const path of frames.keys()) {
              const at = direct.targetOf(path);
              if (at?.id === id && at.path === inside) reframe(path, id, seq);
            }
            return direct.commits.downloadAt(id, seq, inside);
          },
        },
      },
      upload: (folder, file) => writing(api.upload(folder, file)),
      remove: (path, seen) => writing(api.remove(path, seen)),
      move: (from, to) => writing(api.move(from, to)),
      createFolder: (folder, name) => writing(api.createFolder(folder, name)),
      frameUrl: (path) => frames.get(path),
      read: (path, maxBytes, wholeOnly) =>
        orFromFolder(path, api.read(path, maxBytes, wholeOnly), (commits, id, seq, inside) =>
          commits.readAt(id, seq, inside, maxBytes, wholeOnly),
        ),
      download: (path) =>
        orFromFolder(path, api.download(path), (commits, id, seq, inside) =>
          commits.downloadAt(id, seq, inside),
        ),
      async list(path, cursor, signal) {
        const real = await api.list(path, cursor, signal);
        const current = latest.current;
        if (real.ok || real.error.status !== 404 || current === null) return real;
        if (path === PROJECTS_FOLDER) return { ok: true, status: 200, data: { path, entries: [] } };
        const slug = projectSlugOf(path);
        if (slug === undefined) return real;
        const project = current.bySlug.get(slug) ?? (await folderOf(current, slug));
        // An archived folder stays readable where it is attached (KOBE-1210, SF7).
        if (!project || (project.archivedAt !== null && project.kind !== "folder")) return real;
        const files = await heads(project.id, current.projects);
        if (!files.ok) return { ok: false, error: files.error };
        const inside = insideOf(path, slug);
        return {
          ok: true,
          status: 200,
          data: { path, entries: headListing(files.data, slug, inside) },
        };
      },
    };
  }, [api]);
}
