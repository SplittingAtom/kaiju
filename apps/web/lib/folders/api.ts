/**
 * Shared folders over the shared API client (KOBE-1204; Shared Folders sections 3 and 4). A folder
 * is a project of kind `folder`, so its people, history and downloads are the projects' and commits'
 * APIs; here are the calls only folders need: their list, creating and editing one, where it is used,
 * and saving directly (`packages/protocol/src/project-saves.ts`): each call is one version.
 */
import { FOLDER_ARCHIVED } from "../projects/workspace";
import type { FolderChangesResponse, ProjectEditAccess } from "@kaiju/protocol";
import { apiRequest, type ApiError, type ApiResult } from "../api/client";
import type { FolderPreview, Project } from "../projects/api";
import { answered, readable, readableProject } from "../projects/readable";
import type { FolderMarks } from "./changes";

export interface FolderInput {
  readonly name: string;
  readonly description: string;
  readonly editAccess: ProjectEditAccess;
}

/** A project the folder is attached to (UI5). */
export interface FolderUse {
  readonly id: string;
  readonly name: string;
  readonly archivedAt: string | null;
}

/** Where the folder is used, as `used-in` answers it (KOBE-1210). */
export interface FolderUsedIn {
  /** Marked Attach to new conversations. */
  readonly attachToNew: boolean;
  /** Names this answer: archiving and deleting send it back. Absent from older servers. */
  readonly revision?: string;
  readonly projects: readonly FolderUse[];
}

export interface FoldersApi {
  list(includeArchived: boolean): Promise<ApiResult<readonly Project[]>>;
  /** Workspace admins: folders whose owner left (SF10, "No owner: assign one"). */
  noOwner(): Promise<ApiResult<readonly Project[]>>;
  create(input: FolderInput): Promise<ApiResult<Project>>;
  update(id: string, input: Partial<FolderInput>): Promise<ApiResult<Project>>;
  /** KOBE-1207: the member's New and Updated marks, read without opening the folder. */
  changes(id: string): Promise<ApiResult<FolderMarks>>;
  /** The member opened the folder: the marks they see now stay for this visit. */
  opened(id: string): Promise<ApiResult<FolderMarks>>;
  usedIn(id: string): Promise<ApiResult<FolderUsedIn>>;
  /** SF7: refused (see {@link changedUseOf}) unless `seen` is where the folder is used now. */
  archive(id: string, seen: FolderUsedIn): Promise<ApiResult<Project>>;
  /** The mark for new conversations doesn't come back. */
  unarchive(id: string): Promise<ApiResult<Project>>;
  /** SF8: only an empty folder; refused like `archive`. Its history goes too. */
  remove(id: string, seen: FolderUsedIn): Promise<ApiResult<unknown>>;
  /**
   * Share with workspace (KOBE-1205, SF5): the caller's My files folder becomes a shared folder they
   * own and leaves My files.
   */
  share(path: string, name: string, filesSha256: string): Promise<ApiResult<Project>>;
  /** What sharing that folder would move, the files the tree does not know included. */
  previewFolder(path: string): Promise<ApiResult<FolderPreview>>;
  /** Copy to a new shared folder (SF6): the project's current files; the project stays as it is. */
  copyProject(projectId: string, name: string): Promise<ApiResult<Project>>;
}

const readableUse = (use: FolderUsedIn): FolderUsedIn => ({
  ...use,
  projects: use.projects.map(readable),
});

const enc = encodeURIComponent;

function toBody(input: Partial<FolderInput>): Record<string, unknown> {
  return {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.editAccess === undefined ? {} : { edit_access: input.editAccess }),
  };
}

/** `folder` as typed: slashes around it and doubled ones mean nothing. */
export const cleanFolder = (folder: string): string =>
  folder
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("/");

export function createFoldersApi(teamId: string, fetchFn?: typeof fetch): FoldersApi {
  const call = <T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    json?: unknown,
    errorDetails = false,
  ) => apiRequest<T>(path, { method, json, teamId, fetchFn, errorDetails });
  const base = (id: string) => `/v1/projects/${enc(id)}`;

  /** Only folders, also when a server from before KOBE-1201 answers with its projects. */
  const folders = async (path: string): Promise<ApiResult<readonly Project[]>> => {
    const res = await call<{ projects: Project[] }>(path);
    return res.ok
      ? {
          ...res,
          data: res.data.projects.filter((p) => p.kind === "folder").map(readableProject),
        }
      : res;
  };

  const folder = (...args: Parameters<typeof call>) =>
    answered(call<Project>(...args), readableProject);

  const marks = async (path: string, method: "GET" | "POST"): Promise<ApiResult<FolderMarks>> => {
    const res = await call<FolderChangesResponse>(path, method);
    return res.ok ? { ...res, data: new Map(res.data.files.map((f) => [f.path, f.mark])) } : res;
  };

  return {
    list: (includeArchived) =>
      folders(`/v1/projects?kind=folder${includeArchived ? "&include_archived=true" : ""}`),
    noOwner: () => folders("/v1/projects/no-owner?kind=folder"),
    create: (input) => folder("/v1/projects", "POST", { kind: "folder", ...toBody(input) }),
    update: (id, input) => folder(base(id), "PATCH", toBody(input)),
    usedIn: (id) => answered(call<FolderUsedIn>(`${base(id)}/used-in`), readableUse),
    archive: (id, { revision }) =>
      folder(
        base(id),
        "PATCH",
        { archived: true, ...(revision === undefined ? {} : { confirmed_use: revision }) },
        true,
      ),
    unarchive: (id) => folder(base(id), "PATCH", { archived: false }),
    remove: (id, { revision }) =>
      call(
        `${base(id)}${revision === undefined ? "" : `?confirmed_use=${enc(revision)}`}`,
        "DELETE",
        undefined,
        true,
      ),
    share: (path, name, filesSha256) =>
      folder("/v1/projects/from-folder", "POST", {
        path,
        name: name.trim(),
        kind: "folder",
        files_sha256: filesSha256,
      }),
    previewFolder: (path) => call(`/v1/projects/from-folder/preview?path=${enc(path)}&kind=folder`),
    copyProject: (projectId, name) =>
      folder(`${base(projectId)}/copy-to-folder`, "POST", { name: name.trim() }),
    changes: (id) => marks(`${base(id)}/changes`, "GET"),
    opened: (id) => marks(`${base(id)}/opened`, "POST"),
  };
}

/** 409 `folder_use_changed`: where the folder is used now, to ask again; else undefined. */
export function changedUseOf(error: ApiError): FolderUsedIn | undefined {
  const now = error.details?.["usedIn"] as FolderUsedIn | undefined;
  return error.code === "folder_use_changed" && Array.isArray(now?.projects)
    ? readableUse(now)
    : undefined;
}

/** The words for a failed folder call (the server's own, except where they speak of projects). */
export function describeFolderError(error: Pick<ApiError, "status" | "code" | "message">): string {
  // A legal hold is a 409 `forbidden`, in its own words.
  if (error.code === "forbidden" && error.status !== 403) return error.message;
  switch (error.code) {
    case "slug_taken":
      return "Another project or shared folder already uses that name.";
    case "last_owner":
      return "A shared folder keeps at least one owner: make someone else an owner first.";
    case "not_in_team":
      return "That person is not in this workspace.";
    case "read_only":
    case "forbidden":
      return "You can read this folder, not change it.";
    case "archived":
      return FOLDER_ARCHIVED;
    case "project_in_use":
      return "Only an empty folder can be deleted. Delete what is in it first.";
    case "already_exists":
      return "That is already there.";
    default:
      return error.message;
  }
}

/** The same result with the error worded for people (see {@link describeFolderError}). */
export function wordedFolder<T>(res: ApiResult<T>): ApiResult<T> {
  return res.ok
    ? res
    : { ok: false, error: { ...res.error, message: describeFolderError(res.error) } };
}
