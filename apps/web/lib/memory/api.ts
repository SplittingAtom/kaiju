/**
 * Memory over the shared API client (`/v1/memory`, KOBE-155). Responses arrive camelized; request
 * bodies use the routes' snake_case. Personal memory is always the caller's own; project memory
 * needs `projectId`. Every call sends `X-Kaiju-Team`.
 */
import { apiRequest, type ApiResult } from "../api/client";

export type MemoryScope = "user" | "project";

export interface MemoryDocSummary {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly path: string;
  readonly currentVersion: number;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly updatedBy: string | null;
}

/** Where a version came from (the API's `source`): the agent, a panel edit, a restore or an approval. */
export type MemoryVersionSource = "agent" | "panel" | "restore" | "approval";

export interface MemoryVersionInfo {
  readonly version: number;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly source: MemoryVersionSource;
}

export interface MemoryDocDetail extends MemoryDocSummary {
  /** A project doc's project (a save sends it as `project_id`); null for a personal doc. */
  readonly projectId: string | null;
  /** The caller may change it: their own personal doc, or a project doc they edit (KOBE-1055). */
  readonly canEdit: boolean;
  readonly content: string;
  readonly versions: readonly MemoryVersionInfo[];
}

/** A note found by the command palette's path search (`GET /v1/memory/search`, KOBE-1059). */
export interface MemorySearchHit {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly path: string;
  /** The project's name for a project note; null for one of the member's own notes. */
  readonly title: string | null;
}

export interface MemoryTarget {
  readonly scope: MemoryScope;
  readonly projectId?: string | undefined;
}

const enc = encodeURIComponent;

function withProject(target: MemoryTarget): string {
  return target.scope === "project" && target.projectId
    ? `&project_id=${enc(target.projectId)}`
    : "";
}

export interface MemoryApi {
  list(target: MemoryTarget): Promise<ApiResult<{ readonly docs: readonly MemoryDocSummary[] }>>;
  get(id: string): Promise<ApiResult<MemoryDocDetail>>;
  /** Writes `content` at `path`; `expectedVersion` makes a stale edit fail with 409. */
  put(
    target: MemoryTarget,
    path: string,
    content: string,
    expectedVersion?: number,
  ): Promise<ApiResult<MemoryDocDetail>>;
  /** Soft delete (204); a restore of an earlier version brings it back. */
  remove(id: string): Promise<ApiResult<void>>;
  /** Undo: a new version with the content of `version`. */
  restore(id: string, version: number): Promise<ApiResult<MemoryDocDetail>>;
  /**
   * Note paths containing `q`: the member's own and their readable projects' (KOBE-1059); shares
   * the file search's rate limit; 403 `memory_disabled` when both scopes are off.
   */
  search(
    q: string,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<ApiResult<{ readonly notes: readonly MemorySearchHit[] }>>;
}

export function createMemoryApi(teamId: string, fetchFn?: typeof fetch): MemoryApi {
  return {
    list: (target) =>
      apiRequest(`/v1/memory?scope=${target.scope}${withProject(target)}`, { teamId, fetchFn }),
    get: (id) => apiRequest(`/v1/memory/${enc(id)}`, { teamId, fetchFn }),
    put: (target, path, content, expectedVersion) =>
      apiRequest(
        `/v1/memory${target.scope === "project" && target.projectId ? `?project_id=${enc(target.projectId)}` : ""}`,
        {
          method: "PUT",
          json: {
            scope: target.scope,
            path,
            content,
            ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
          },
          teamId,
          fetchFn,
        },
      ),
    remove: (id) => apiRequest(`/v1/memory/${enc(id)}`, { method: "DELETE", teamId, fetchFn }),
    restore: (id, version) =>
      apiRequest(`/v1/memory/${enc(id)}/restore`, {
        method: "POST",
        json: { version },
        teamId,
        fetchFn,
      }),
    search: (q, limit, signal) =>
      apiRequest(
        `/v1/memory/search?q=${enc(q)}${limit === undefined ? "" : `&limit=${String(limit)}`}`,
        { teamId, fetchFn, signal },
      ),
  };
}

/** The words for a failed memory call. */
export function describeMemoryError(error: {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}): string {
  if (error.code === "memory_disabled") return "Memory is turned off for this workspace.";
  if (error.code === "version_conflict")
    return "This file changed since you opened it. Reload and try again.";
  if (error.code === "index_full")
    return "The memory index is full (200 lines). Remove something first.";
  if (error.status === 404) return "This memory file no longer exists.";
  return error.message;
}
