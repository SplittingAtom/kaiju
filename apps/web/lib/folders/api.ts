/**
 * Shared folders over the shared API client (KOBE-1204; Shared Folders sections 3 and 4). A folder
 * is a project of kind `folder`, so its people, history and downloads are the projects' and commits'
 * APIs; here are the calls only folders need: their list, creating and editing one, where it is used,
 * and saving directly (`packages/protocol/src/project-saves.ts`): each call is one version.
 */
import {
  PROJECT_SAVE_CHANGES_MAX,
  workspacePathSchema,
  type ProjectEditAccess,
} from "@kaiju/protocol";
import { apiRequest, type ApiError, type ApiResult } from "../api/client";
import type { Project, ProjectFile } from "../projects/api";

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

export type SaveOutcome =
  | { readonly status: "saved"; readonly seq: number }
  /** The folder already is as the save would make it. */
  | { readonly status: "unchanged" };

export interface FoldersApi {
  list(includeArchived: boolean): Promise<ApiResult<readonly Project[]>>;
  /** Workspace admins: folders whose owner left (SF10, "No owner: assign one"). */
  noOwner(): Promise<ApiResult<readonly Project[]>>;
  create(input: FolderInput): Promise<ApiResult<Project>>;
  update(id: string, input: Partial<FolderInput>): Promise<ApiResult<Project>>;
  usedIn(id: string): Promise<ApiResult<readonly FolderUse[]>>;
  /** Adds files as one version, in `folder` ("" = the top). Nothing is saved if any is refused. */
  addFiles(id: string, files: readonly File[], folder: string): Promise<ApiResult<SaveOutcome>>;
  /** Deletes the version of the file the member sees; a newer one is never deleted. */
  deleteFile(
    id: string,
    file: Pick<ProjectFile, "path" | "sha256">,
  ): Promise<ApiResult<SaveOutcome>>;
  /** One file back to its version at `seq` (SF9: anyone who can edit). */
  restoreFile(id: string, seq: number, path: string): Promise<ApiResult<{ status: string }>>;
}

const enc = encodeURIComponent;

const refused = (message: string): { readonly ok: false; readonly error: ApiError } => ({
  ok: false,
  error: { status: 0, code: "client_error", message },
});

function toBody(input: Partial<FolderInput>): Record<string, unknown> {
  return {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.editAccess === undefined ? {} : { edit_access: input.editAccess }),
  };
}

interface Upload {
  readonly uploadId: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

/** `folder` as typed: slashes around it and doubled ones mean nothing. */
export const cleanFolder = (folder: string): string =>
  folder
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("/");

interface Conflict {
  readonly path: string;
  readonly reason: string;
  readonly clash?: string;
}

/** What stopped a save, by file: the server names every file in the way. */
function conflictMessage(error: ApiError): string {
  const conflicts = (error.details?.conflicts ?? []) as readonly Conflict[];
  const [first] = conflicts;
  if (first === undefined) return error.message;
  const more = conflicts.length > 1 ? ` and ${conflicts.length - 1} more` : "";
  if (conflicts.every((c) => c.reason === "name_taken")) {
    return `${first.path}${more} ${conflicts.length > 1 ? "are" : "is"} already in this folder. Nothing was saved.`;
  }
  if (first.reason === "path_clash") {
    return `${first.path} can't be added: ${first.clash ?? "another file"} is in the way. Nothing was saved.`;
  }
  return error.message;
}

export function createFoldersApi(teamId: string, fetchFn?: typeof fetch): FoldersApi {
  const call = <T>(path: string, method: "GET" | "POST" | "PATCH" = "GET", json?: unknown) =>
    apiRequest<T>(path, { method, json, teamId, fetchFn });
  const base = (id: string) => `/v1/projects/${enc(id)}`;

  /** Only folders, also when a server from before KOBE-1201 answers with its projects. */
  const folders = async (path: string): Promise<ApiResult<readonly Project[]>> => {
    const res = await call<{ projects: Project[] }>(path);
    return res.ok ? { ...res, data: res.data.projects.filter((p) => p.kind === "folder") } : res;
  };

  const save = async (id: string, changes: unknown): Promise<ApiResult<SaveOutcome>> => {
    const res = await apiRequest<SaveOutcome>(`${base(id)}/save`, {
      method: "POST",
      json: { changes },
      teamId,
      fetchFn,
      errorDetails: true,
    });
    return res.ok || res.error.code !== "save_conflict"
      ? res
      : { ok: false, error: { ...res.error, message: conflictMessage(res.error) } };
  };

  return {
    list: (includeArchived) =>
      folders(`/v1/projects?kind=folder${includeArchived ? "&include_archived=true" : ""}`),
    noOwner: () => folders("/v1/projects/no-owner?kind=folder"),
    create: (input) => call("/v1/projects", "POST", { kind: "folder", ...toBody(input) }),
    update: (id, input) => call(base(id), "PATCH", toBody(input)),
    usedIn: async (id) => {
      const res = await call<{ projects: FolderUse[] }>(`${base(id)}/used-in`);
      return res.ok ? { ...res, data: res.data.projects } : res;
    },
    addFiles: async (id, files, folder) => {
      if (files.length > PROJECT_SAVE_CHANGES_MAX) {
        return refused(`Add at most ${PROJECT_SAVE_CHANGES_MAX} files at a time.`);
      }
      const into = cleanFolder(folder);
      const paths = files.map((f) => (into === "" ? f.name : `${into}/${f.name}`));
      // Before the first upload: a path the server would refuse, and names it would call repeated.
      for (const [i, path] of paths.entries()) {
        if (!workspacePathSchema.safeParse(path).success) {
          return refused(`${path} can't be used as a file name here. Nothing was saved.`);
        }
        if (paths.indexOf(path) !== i) {
          return refused(`${path} was chosen twice. Nothing was saved.`);
        }
      }
      const changes: unknown[] = [];
      for (const [i, file] of files.entries()) {
        const path = paths[i] ?? file.name;
        const body = await file.arrayBuffer().catch(() => null);
        if (body === null) return refused(`${path} could not be read. Nothing was saved.`);
        const up = await apiRequest<Upload>(`${base(id)}/uploads?path=${enc(path)}`, {
          method: "POST",
          raw: { body: new Uint8Array(body), contentType: "application/octet-stream" },
          teamId,
          fetchFn,
        });
        if (!up.ok) return up;
        changes.push({
          op: "put",
          path,
          base_sha256: null,
          content: {
            from: "upload",
            upload_id: up.data.uploadId,
            sha256: up.data.sha256,
            size_bytes: up.data.sizeBytes,
          },
        });
      }
      return save(id, changes);
    },
    deleteFile: (id, file) =>
      save(id, [{ op: "delete", path: file.path, base_sha256: file.sha256 }]),
    restoreFile: (id, seq, path) => call(`${base(id)}/commits/${seq}/restore`, "POST", { path }),
  };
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
      return "This folder is archived, so it can't change.";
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
