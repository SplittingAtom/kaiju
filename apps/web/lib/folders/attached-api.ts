/**
 * Attaching shared folders (KOBE-1209; Shared Folders section 6) over the shared client: to a
 * project, to a conversation, and to every new conversation. Contract:
 * `packages/protocol/src/attached-folders.ts`, camelized by the client.
 */
import type { AttachedFolderSource, FolderUnavailableReason } from "@kaiju/protocol";
import { apiRequest, type ApiError, type ApiResult } from "../api/client";
import type { Project } from "../projects/api";
import { answered, readable, readableProject } from "../projects/readable";

/** Where a folder is attached. */
export interface AttachPlace {
  readonly kind: "project" | "thread";
  readonly id: string;
}

export interface AttachedFolder {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly archivedAt: string | null;
  readonly sources: readonly AttachedFolderSource[];
  /** False: not in the sandbox of the conversation's owner; only they are told. */
  readonly available?: boolean;
  readonly unavailableReason?: FolderUnavailableReason;
}

export interface AttachedFolders {
  readonly folders: readonly AttachedFolder[];
  /** The most folders the project, or the conversation itself, can have. */
  readonly limit: number;
}

/** A folder marked for new conversations, as a refusal lists them. */
export interface MarkedFolder {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly canReplace: boolean;
}

export interface MarkedRoom {
  readonly marked: boolean;
  readonly sizeBytes: number;
  /** Every marked folder together, this one too when it is marked. */
  readonly markedBytes: number;
  readonly limitBytes: number;
}

export interface AttachedApi {
  list(place: AttachPlace): Promise<ApiResult<AttachedFolders>>;
  attach(place: AttachPlace, folderId: string): Promise<ApiResult<AttachedFolders>>;
  detach(place: AttachPlace, folderId: string): Promise<ApiResult<AttachedFolders>>;
  /** Attach to new conversations (AT9); `replace` loses its mark in the same step. */
  mark(folderId: string, replace?: string): Promise<ApiResult<Project>>;
  unmark(folderId: string): Promise<ApiResult<Project>>;
  /** What the marked folders hold together, and the limit (KOBE-1210). */
  room(folderId: string): Promise<ApiResult<MarkedRoom>>;
}

/** The refusals of attaching and marking, where the server's own words are not for this page. */
function described(error: ApiError): ApiError {
  const say = (message: string): ApiError => ({ ...error, message });
  switch (error.code) {
    case "not_found":
      return say("That shared folder is no longer there.");
    case "folder_archived":
      return say("That folder is archived, so it can't be attached anywhere new.");
    case "marked_folder_not_yours":
      return say("Only an owner of that folder or a workspace admin can replace it.");
    case "archived":
      return say("This project is archived, so its folders can't change.");
    case "thread_not_found":
      return say("This conversation is no longer there.");
    case "thread_busy":
      return say("This conversation is busy. Try again in a moment.");
    default:
      return error;
  }
}

/** 409 `marked_folder_limit`: the folders marked now, else undefined. */
export function markedFoldersOf(error: ApiError): readonly MarkedFolder[] | undefined {
  const folders = error.details?.["folders"];
  return error.code === "marked_folder_limit" && Array.isArray(folders)
    ? (folders as readonly MarkedFolder[]).map(readable)
    : undefined;
}

export function createAttachedApi(teamId: string, fetchFn?: typeof fetch): AttachedApi {
  const call = async <T>(
    path: string,
    method: "GET" | "PUT" | "DELETE" = "GET",
    json?: unknown,
  ): Promise<ApiResult<T>> => {
    const res = await apiRequest<T>(path, { method, json, teamId, fetchFn, errorDetails: true });
    return res.ok ? res : { ok: false, error: described(res.error) };
  };
  const base = ({ kind, id }: AttachPlace) =>
    `/v1/${kind === "project" ? "projects" : "threads"}/${encodeURIComponent(id)}/folders`;
  const one = (place: AttachPlace, folderId: string) =>
    `${base(place)}/${encodeURIComponent(folderId)}`;
  const markPath = (id: string) => `/v1/projects/${encodeURIComponent(id)}/attach-to-new`;
  const attached = (...args: Parameters<typeof call>) =>
    answered(call<AttachedFolders>(...args), (r) => ({ ...r, folders: r.folders.map(readable) }));
  const marking = (...args: Parameters<typeof call>) =>
    answered(call<Project>(...args), readableProject);
  return {
    list: (place) => attached(base(place)),
    attach: (place, folderId) => attached(one(place, folderId), "PUT"),
    detach: (place, folderId) => attached(one(place, folderId), "DELETE"),
    mark: (id, replace) => marking(markPath(id), "PUT", replace === undefined ? {} : { replace }),
    unmark: (id) => marking(markPath(id), "DELETE"),
    room: (id) => call(markPath(id)),
  };
}
