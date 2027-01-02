/**
 * Projects over the shared API client (`/v1/projects`, KOBE-161/162; share and fork on
 * `/v1/threads`, KOBE-163). Responses arrive camelized; request bodies use the routes' snake_case.
 * Every call sends `X-Kaiju-Team`. The server decides who may do what: the UI only hides controls.
 */
import type { FolderChangeCounts, ProjectEditAccess, ProjectKind } from "@kaiju/protocol";
import { apiDownload, apiRequest, type ApiResult } from "../api/client";
import type { ThreadPage } from "../chat/types";
import { answered, readableProject } from "./readable";

/** Project roles (PR3): owners manage, editors change files and commit, readers read and converse. */
export type ProjectRole = "owner" | "editor" | "reader";
/**
 * Roles a listed member holds (RV1, KOBE-587): every workspace member reads every project, so
 * nobody is listed as a reader.
 */
export type ProjectMemberRole = "owner" | "editor";
export const PROJECT_MEMBER_ROLES: readonly ProjectMemberRole[] = ["owner", "editor"];

/** How a project's files are saved (SV5): `direct` = Save directly, `review` = Review changes. */
export type SaveMode = "direct" | "review";

export interface Project {
  readonly id: string;
  readonly teamId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly defaultAgentId: string | null;
  /** The caller's effective role; null = a team admin who is not listed (acts as owner). */
  readonly myRole: ProjectRole | null;
  readonly fileCount: number;
  /** The latest commit; null = no commit yet (absent on older answers). */
  readonly headCommitId?: string | null | undefined;
  /** Storage (GV2): null until the server fills them. */
  readonly liveBytes?: number | null | undefined;
  readonly historyBytes?: number | null | undefined;
  readonly liveObjects?: number | null | undefined;
  readonly historyObjects?: number | null | undefined;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  /** KOBE-768 (G19): a Repo is listed with projects, with the git icon. Absent on older answers. */
  readonly kind?: ProjectKind | undefined;
  /** KOBE-1203 (SV5): Save directly or Review changes. Absent on older answers: review. */
  readonly saveMode?: SaveMode | undefined;
  /** KOBE-768: a conversion to a Repo that holds the project's writes (running or failed). */
  readonly repoConversion?: "running" | "failed" | null | undefined;
  /** KOBE-1201 (SF3): who may edit a shared folder besides its owners and Workspace admins. */
  readonly editAccess?: ProjectEditAccess | undefined;
  /** KOBE-1207: files marked New and Updated for the caller. Only in the folder list, when any is. */
  readonly changedFiles?: FolderChangeCounts | undefined;
  /** KOBE-1209 (AT9): a shared folder every new conversation gets. Absent on projects. */
  readonly attachToNew?: boolean | undefined;
  /** Name and description for the form that changes them, when they differ (`readable.ts`). */
  readonly toEdit?: Pick<ProjectInput, "name" | "description"> | undefined;
}

export interface ProjectMember {
  readonly userId: string;
  readonly role: ProjectMemberRole;
  readonly addedAt: string;
}

export interface ProjectMembers {
  readonly members: readonly ProjectMember[];
}

export interface ProjectFile {
  readonly id: string;
  readonly projectId: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mimeType: string;
  /** `proposal` = an agent proposed it and an approval granted it. */
  readonly source: "upload" | "proposal";
  readonly addedBy: string;
  readonly addedAt: string;
  /**
   * KOBE-780: the path is too long once mounted as `projects/<slug>/<path>` (a file added before
   * that rule), so it reaches no member's workspace until it is deleted and added again.
   */
  readonly pathTooLong?: true;
}

/** Add to project (KOBE-585): what the server copies from its own stored bytes. */
export type ImportSource =
  | { readonly kind: "artifact"; readonly artifactId: string; readonly version: number }
  | { readonly kind: "workspace_file"; readonly path: string };

export interface ImportRequest {
  readonly source: ImportSource;
  /** Folder inside the project; "" = root. */
  readonly folder: string;
  readonly name: string;
}

export interface ProjectInput {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly defaultAgentId: string | null;
}

/** `PATCH /v1/projects/:id`: only what changes. */
export type ProjectChange = Partial<ProjectInput> & {
  readonly archived?: boolean;
  /** Refused (409 `uncommitted_work`) while a member has changes only they have; the message names them. */
  readonly saveMode?: SaveMode;
};

export interface ProjectAgent {
  readonly id: string;
  readonly name: string;
  readonly scope: "team" | "personal" | "gallery";
}

/** `POST /v1/projects/:id/owner` (PR5): who owns it now, and who handed it over (null: an admin assigned). */
export interface OwnerTransfer {
  readonly projectId: string;
  readonly ownerUserId: string;
  readonly previousOwnerUserId: string | null;
}

/** What would move out of My files (KOBE-1205): `folderPreviewSchema` as the API client reads it. */
export interface FolderPreview {
  readonly files: number;
  /** Names those files: sent back with the request that shares them. */
  readonly filesSha256: string;
  /** The first hidden files and folders. */
  readonly hidden: readonly string[];
  readonly hiddenCount: number;
}

export interface ProjectsApi {
  list(includeArchived: boolean): Promise<ApiResult<readonly Project[]>>;
  /** Team admins: projects without an owner row (PR5, "No owner: assign one"). */
  noOwner(): Promise<ApiResult<readonly Project[]>>;
  transferOwner(id: string, userId: string): Promise<ApiResult<OwnerTransfer>>;
  /** The project's latest files as a zip (`GET /v1/projects/:id/download`, GV5; readers too). */
  downloadHead(id: string): Promise<ApiResult<Uint8Array>>;
  get(id: string): Promise<ApiResult<Project>>;
  create(input: ProjectInput): Promise<ApiResult<Project>>;
  /**
   * Promote to project (KOBE-586, PF3): the caller's My files folder becomes a project they own
   * (one commit), leaves My files and mounts for them. Team admins and contributors only.
   */
  promoteFolder(path: string, name: string, filesSha256: string): Promise<ApiResult<Project>>;
  /** What promoting that folder would move (KOBE-1205). */
  previewFolder(path: string): Promise<ApiResult<FolderPreview>>;
  update(id: string, input: ProjectChange): Promise<ApiResult<Project>>;
  /**
   * `confirmed`: working copies with uncommitted changes the member agreed to discard (KOBE-780).
   * More at delete time: 409 `uncommitted_work`, `error.details.uncommittedWorkingCopies` = the count.
   */
  remove(id: string, confirmed: number): Promise<ApiResult<void>>;
  members(id: string): Promise<ApiResult<ProjectMembers>>;
  addMember(id: string, userId: string, role: ProjectMemberRole): Promise<ApiResult<ProjectMember>>;
  setMemberRole(
    id: string,
    userId: string,
    role: ProjectMemberRole,
  ): Promise<ApiResult<ProjectMember>>;
  removeMember(id: string, userId: string): Promise<ApiResult<void>>;
  files(id: string): Promise<ApiResult<readonly ProjectFile[]>>;
  uploadFile(id: string, file: File, folder: string): Promise<ApiResult<ProjectFile>>;
  /** Names no version: only where changes are reviewed (409 `saves_directly` otherwise). */
  removeFile(id: string, fileId: string): Promise<ApiResult<void>>;
  /** Add to project (KOBE-585): 409 `already_exists` on a same-name file. */
  importFile(id: string, request: ImportRequest): Promise<ApiResult<ProjectFile>>;
  /** Agents a project may default to: the server accepts team and gallery agents only. */
  agents(): Promise<ApiResult<readonly ProjectAgent[]>>;
  /** The project's conversations: the caller's own and those shared to the project. */
  threads(id: string): Promise<ApiResult<ThreadPage>>;
}

const enc = encodeURIComponent;

function toBody(input: ProjectChange): Record<string, unknown> {
  return {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    ...(input.defaultAgentId === undefined ? {} : { default_agent_id: input.defaultAgentId }),
    ...(input.archived === undefined ? {} : { archived: input.archived }),
    ...(input.saveMode === undefined ? {} : { save_mode: input.saveMode }),
  };
}

export function createProjectsApi(teamId: string, fetchFn?: typeof fetch): ProjectsApi {
  const call = <T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    json?: unknown,
  ) => apiRequest<T>(path, { method, json, teamId, fetchFn });
  const base = (id: string) => `/v1/projects/${enc(id)}`;
  const project = (...args: Parameters<typeof call>) =>
    answered(call<Project>(...args), readableProject);
  const projects = (path: string) =>
    answered(call<{ projects: Project[] }>(path), (r) => r.projects.map(readableProject));
  return {
    list: (includeArchived) =>
      projects(`/v1/projects${includeArchived ? "?include_archived=true" : ""}`),
    noOwner: () => projects("/v1/projects/no-owner"),
    downloadHead: (id) => apiDownload(`${base(id)}/download`, { teamId, fetchFn }),
    transferOwner: (id, userId) => call(`${base(id)}/owner`, "POST", { user_id: userId }),
    get: (id) => project(base(id)),
    create: (input) => project("/v1/projects", "POST", toBody(input)),
    promoteFolder: (path, name, filesSha256) =>
      project("/v1/projects/from-folder", "POST", {
        path,
        name: name.trim(),
        files_sha256: filesSha256,
      }),
    previewFolder: (path) =>
      call<FolderPreview>(`/v1/projects/from-folder/preview?path=${encodeURIComponent(path)}`),
    update: (id, input) => project(base(id), "PATCH", toBody(input)),
    remove: (id, confirmed) =>
      apiRequest(`${base(id)}?confirmed_uncommitted=${confirmed}`, {
        method: "DELETE",
        teamId,
        fetchFn,
        errorDetails: true,
      }),
    members: (id) => call<ProjectMembers>(`${base(id)}/members`),
    addMember: (id, userId, role) =>
      call<ProjectMember>(`${base(id)}/members`, "POST", { user_id: userId, role }),
    setMemberRole: (id, userId, role) =>
      call<ProjectMember>(`${base(id)}/members/${enc(userId)}`, "PATCH", { role }),
    removeMember: (id, userId) => call(`${base(id)}/members/${enc(userId)}`, "DELETE"),
    files: async (id) => {
      const res = await call<{ files: ProjectFile[] }>(`${base(id)}/files`);
      return res.ok ? { ...res, data: res.data.files } : res;
    },
    uploadFile: (id, file, folder) => {
      const form = new FormData();
      form.append("path", folder); // the folder field comes before the file part
      form.append("file", file, file.name);
      return apiRequest(`${base(id)}/files`, { method: "POST", form, teamId, fetchFn });
    },
    removeFile: (id, fileId) => call(`${base(id)}/files/${enc(fileId)}`, "DELETE"),
    importFile: (id, { source, folder, name }) =>
      call(`${base(id)}/files/import`, "POST", {
        source:
          source.kind === "artifact"
            ? { kind: "artifact", artifact_id: source.artifactId, version: source.version }
            : { kind: "workspace_file", path: source.path },
        ...(folder === "" ? {} : { folder }),
        name,
      }),
    agents: async () => {
      const res = await call<{ agents: ProjectAgent[] }>("/v1/agents/runnable?limit=200");
      return res.ok ? { ...res, data: res.data.agents.filter((a) => a.scope !== "personal") } : res;
    },
    threads: (id) => call(`/v1/threads?project_id=${enc(id)}`),
  };
}

/** The words for a failed project call (the server's own messages, except where better exist). */
export function describeProjectError(error: {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}): string {
  if (error.code === "slug_taken") return "Another project already uses that web name.";
  if (error.code === "last_owner") {
    return "A project keeps at least one owner: make someone else an owner first.";
  }
  if (error.code === "not_in_team") return "That person is not in this workspace.";
  if (error.code === "read_only") return "You can read this project, not change it.";
  if (error.code === "checkout_required") return "Check out the project to change its files.";
  if (error.code === "too_many_mounts") return error.message;
  if (error.code === "already_exists") return "That is already there.";
  if (error.code === "archived") return "This project is archived, so it cannot change.";
  if (error.code === "file_too_large") return "That file is too large (50 MiB at most).";
  return error.message;
}

/** The same result with the error worded for people (see {@link describeProjectError}). */
export function worded<T>(res: ApiResult<T>): ApiResult<T> {
  return res.ok
    ? res
    : { ok: false, error: { ...res.error, message: describeProjectError(res.error) } };
}
