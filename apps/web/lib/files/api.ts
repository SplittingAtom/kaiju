/**
 * The workspace file browser API (KOBE-148, `/v1/workspace`) over the shared client. Every call
 * sends `X-Kaiju-Team`, so a tab left on another team gets `team_mismatch`. The workspace is the
 * caller's own, so no call names an owner. Entries are camelized by the client.
 */
import type { SyncConflictView } from "./sync-conflicts";
import type { SeenFile } from "../projects/direct-files";
import type { DirectAccess } from "../projects/direct-files-api";
import { createRebuildApi, type RebuildApi } from "../workspace/rebuild";
import type { WorkspaceArea, WorkspaceSyncStatus } from "@kaiju/protocol";
import {
  apiDownload,
  apiReadCapped,
  apiRequest,
  type ApiResult,
  type CappedBytes,
} from "../api/client";

export interface FileEntry {
  readonly name: string;
  readonly path: string;
  readonly type: "file" | "dir";
  readonly sizeBytes: number | null;
  readonly mtime: string;
  readonly source: "synced" | "live";
  readonly area: WorkspaceArea;
  /** The synced copy's version (KOBE-462); absent for folders and live-only files. */
  readonly sha256?: string | undefined;
}

/** The proposal a save commits (KOBE-877): its id and the conversation it was made in. */
export interface ProposalRef {
  readonly id: string;
  readonly threadId: string;
}

/** A version of a workspace file (KOBE-877, `@kaiju/protocol` file-versions.ts), camelized. */
export interface FileVersionView {
  readonly id: string;
  readonly version: number;
  readonly origin: "before_review" | "member_save" | "proposal_commit" | "restore";
  readonly createdAt: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /** Bytes more or fewer than the version before; null for the first. */
  readonly sizeChange: number | null;
  readonly summary: string | null;
  readonly threadId: string | null;
  readonly runId: string | null;
}

export interface FileVersionList {
  readonly path: string;
  readonly versions: readonly FileVersionView[];
}

export interface FolderListing {
  readonly path: string;
  readonly entries: readonly FileEntry[];
  /**
   * The next page's cursor (the server's `next_cursor`, camelized; KOBE-184): pass it back as
   * `cursor`. Absent on the last page.
   */
  readonly nextCursor?: string | null;
}

/** What a move or rename did (KOBE-304): `to` is the full new path. */
export interface MoveResult {
  readonly from: string;
  readonly to: string;
  readonly type: "file" | "dir";
  readonly files: number;
}

export interface FileSearchResult {
  readonly entries: readonly FileEntry[];
}

export interface FilesApi {
  /** The team every call names (the tree remembers its folders per team, KOBE-304). */
  readonly teamId: string;
  list(path: string, cursor?: string, signal?: AbortSignal): Promise<ApiResult<FolderListing>>;
  /**
   * The caller's own synced files whose path contains `query` (KOBE-223, the composer's `@`
   * picker): names starting with it first, then newest; at most 50.
   */
  search(query: string, limit?: number, signal?: AbortSignal): Promise<ApiResult<FileSearchResult>>;
  download(path: string): Promise<ApiResult<Uint8Array>>;
  upload(folder: string, file: File): Promise<ApiResult<FileEntry>>;
  /**
   * `seen` (KOBE-1203): the files and versions the member saw when they chose Delete, used where
   * changes are saved directly (paths inside that project); a newer version is never deleted.
   */
  remove(path: string, seen?: readonly SeenFile[]): Promise<ApiResult<void>>;
  /**
   * Moves or renames a file or folder to the full path `to` (KOBE-304). The server decides: a
   * clash is 409 `already_exists` (never overwritten), read-only areas 403 `read_only`.
   */
  move(from: string, to: string): Promise<ApiResult<MoveResult>>;
  /**
   * New folder (KOBE-1133): the empty folder `name` in `folder` ("" = My files' top level). The
   * server checks the name like an upload's and refuses a clash (409 `already_exists`) and
   * read-only folders (403 `read_only`). The answer is the new folder's full path.
   */
  createFolder(folder: string, name: string): Promise<ApiResult<{ readonly path: string }>>;
  /**
   * A file's first `maxBytes` for a preview (KOBE-268); the rest is never fetched. `wholeOnly`:
   * nothing is read when its size is over the cap (images; 0 = headers only, for the size and
   * whether it exists). 404 `not_found`: the file is gone.
   */
  read(path: string, maxBytes: number, wholeOnly?: boolean): Promise<ApiResult<CappedBytes>>;
  /**
   * Where an HTML file's sandboxed page is served when that is not the member's own copy (a shared
   * folder's file that is not in their sandbox, KOBE-1204); undefined or absent: the usual route.
   */
  frameUrl?(path: string): string | undefined;
  /**
   * The file editor's save (KOBE-463, spec FE4): replaces an existing file of the member's own
   * workspace with `text` when its synced copy still has `baseSha256` (the version the editor
   * loaded). 409 `version_conflict`: it changed or was deleted meanwhile; read-only areas 403.
   */
  save(
    path: string,
    baseSha256: string,
    text: string,
    proposal?: ProposalRef,
  ): Promise<ApiResult<FileEntry>>;
  /** The file's versions, newest first (KOBE-877, html-iteration HI6). */
  versions(path: string): Promise<ApiResult<FileVersionList>>;
  /** One version's first `maxBytes` (KOBE-877). */
  readVersion(id: string, maxBytes: number): Promise<ApiResult<CappedBytes>>;
  /**
   * KOBE-878 (HI10): the content a proposal was based on (`GET /v1/workspace/proposal-base`), for
   * the review's three-way merge once the file has moved on. The caller's own proposals only.
   */
  proposalBase(
    proposal: { readonly id: string; readonly threadId: string },
    maxBytes: number,
  ): Promise<ApiResult<CappedBytes>>;
  /**
   * Writes a version's content as the file's new content (a new version, origin `restore`):
   * `baseSha256` is the version open now, "" when the file is gone. 409 as the save.
   */
  restoreVersion(id: string, baseSha256: string): Promise<ApiResult<FileEntry>>;
  /**
   * The caller's open sync conflicts no thread wrote (KOBE-492, `GET /v1/workspace/sync-conflicts`),
   * newest first: shown in the Files rail. Conflicts of a thread show in that thread.
   */
  syncConflicts(): Promise<ApiResult<{ readonly conflicts: readonly SyncConflictView[] }>>;
  /** Settles one of them: `resolved` (the copy was deleted) or `dismissed` (204). */
  settleSyncConflict(id: string, action: "resolved" | "dismissed"): Promise<ApiResult<void>>;
  /** The panel opened: start the sandbox so the next sync catches up (202, fire and forget). */
  wake(): Promise<ApiResult<{ readonly status: string }>>;
  /**
   * Refresh = sync now (KOBE-599, `POST /v1/workspace/sync`): a running sandbox pushes first and
   * this answers once that push committed (at most ~10 s); `asleep`: nothing runs, the last push
   * is current (and the sandbox starts waking). List afterwards whatever the answer.
   */
  syncNow(): Promise<ApiResult<{ readonly status: WorkspaceSyncStatus }>>;
  /** Saving directly (KOBE-1203), where the page has the chat's projects. */
  readonly direct?: DirectAccess | undefined;
  /** The member's workspace volume lost with its server, and its rebuild (KOBE-739). */
  readonly rebuild: RebuildApi;
}

function query(params: Readonly<Record<string, string | undefined>>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

export function createFilesApi(teamId: string, fetchFn?: typeof fetch): FilesApi {
  const opts = { teamId, fetchFn };
  return {
    teamId,
    list: (path, cursor, signal) =>
      apiRequest(`/v1/workspace/files${query({ path, cursor })}`, { ...opts, signal }),
    search: (q, limit, signal) =>
      apiRequest(
        `/v1/workspace/files/search${query({ q, limit: limit === undefined ? undefined : String(limit) })}`,
        { ...opts, signal },
      ),
    read: (path, maxBytes, wholeOnly = false) =>
      apiReadCapped(`/v1/workspace/file${query({ path })}`, maxBytes, { ...opts, wholeOnly }),
    download: (path) => apiDownload(`/v1/workspace/file${query({ path })}`, opts),
    upload: (folder, file) => {
      const form = new FormData();
      form.set("path", folder);
      form.set("file", file, file.name);
      return apiRequest(`/v1/workspace/files`, { ...opts, method: "POST", form });
    },
    remove: (path) =>
      apiRequest(`/v1/workspace/files${query({ path })}`, { ...opts, method: "DELETE" }),
    move: (from, to) =>
      apiRequest(`/v1/workspace/files/move`, { ...opts, method: "POST", json: { from, to } }),
    createFolder: (folder, name) =>
      apiRequest(`/v1/workspace/files/folder`, {
        ...opts,
        method: "POST",
        json: { path: folder, name },
      }),
    save: (path, baseSha256, text, proposal) =>
      apiRequest(
        `/v1/workspace/file${query({
          path,
          base_sha256: baseSha256,
          proposal: proposal?.id,
          thread: proposal?.threadId,
        })}`,
        {
          ...opts,
          method: "PUT",
          raw: { body: new TextEncoder().encode(text), contentType: "text/plain; charset=utf-8" },
        },
      ),
    versions: (path) => apiRequest(`/v1/workspace/file-versions${query({ path })}`, opts),
    readVersion: (id, maxBytes) =>
      apiReadCapped(`/v1/workspace/file-versions/${encodeURIComponent(id)}`, maxBytes, opts),
    proposalBase: (proposal, maxBytes) =>
      apiReadCapped(
        `/v1/workspace/proposal-base?${new URLSearchParams({
          proposal: proposal.id,
          thread: proposal.threadId,
        }).toString()}`,
        maxBytes,
        opts,
      ),
    restoreVersion: (id, baseSha256) =>
      apiRequest(`/v1/workspace/file-versions/${encodeURIComponent(id)}/restore`, {
        ...opts,
        method: "POST",
        json: baseSha256 === "" ? {} : { base_sha256: baseSha256 },
      }),
    wake: () => apiRequest(`/v1/workspace/wake`, { ...opts, method: "POST" }),
    syncNow: () => apiRequest(`/v1/workspace/sync`, { ...opts, method: "POST", json: {} }),
    rebuild: createRebuildApi(teamId, fetchFn),
    syncConflicts: () => apiRequest(`/v1/workspace/sync-conflicts`, opts),
    settleSyncConflict: (id, action) =>
      apiRequest(`/v1/workspace/sync-conflicts/${encodeURIComponent(id)}`, {
        ...opts,
        method: "POST",
        json: { action },
      }),
  };
}
