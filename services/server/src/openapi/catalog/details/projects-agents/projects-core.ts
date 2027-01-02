import {
  addProjectMemberRequestSchema,
  attachedFoldersResponseSchema,
  attachToNewRequestSchema,
  folderChangesResponseSchema,
  attachToNewStateSchema,
  folderUsedInResponseSchema,
  createProjectRequestSchema,
  importProjectFileRequestSchema,
  listProjectsQuerySchema,
  projectFileSchema,
  projectFilesResponseSchema,
  projectListResponseSchema,
  projectMemberSchema,
  projectMembersResponseSchema,
  projectSchema,
  transferOwnerRequestSchema,
  transferOwnerResponseSchema,
  updateProjectMemberRequestSchema,
  updateProjectRequestSchema,
  gitConversionAbandonedSchema,
  gitConversionAnswerSchema,
  repoCommitInfoSchema,
  gitConversionStartBodySchema,
  gitConversionStartedSchema,
  gitRepoAnswerSchema,
  gitRepoDetachedSchema,
  gitRepoRelinkBodySchema,
} from "@kaiju/protocol";
import { named, type CatalogDetail } from "../../build.js";

/**
 * Request and response schemas of the Projects, Agents and Site: gallery catalog areas
 * (KOBE-771). Projects come from the `@kaiju/protocol` contracts (`projects.ts`,
 * `project-commits.ts`); agent bodies from `agents/schemas.ts` and the agent-file frontmatter
 * schema; agent answers are built by `agents/http.ts` without a schema (`agent-shapes.ts`).
 */

// ------------------------------------------------------------------------------------ Projects

const Project = named("Project", projectSchema);
const FolderChanges = named("FolderChanges", folderChangesResponseSchema);

const AttachedFolders = named("AttachedFolders", attachedFoldersResponseSchema);

const ProjectFile = named("ProjectFile", projectFileSchema);

const ProjectMember = named("ProjectMember", projectMemberSchema);

const Conversion = named("GitConversionStarted", gitConversionStartedSchema);

const conversionRefusals =
  "A refused start names its reason (`code`, `message`, and `path`/`paths`, `seq`, `checkouts`, `limit_bytes`/`size_bytes` where they apply): 409 `already_repo`, `shared_folder`, `conversion_in_progress`, `archived`, `legal_hold`, `unsaved_checkouts`, `connection_read_only`; 403 `git_disabled`, `host_not_allowed`, `existing_repository_admin_only` (only Workspace admins choose an existing repository); 404 `connection_not_found`; 422 `cannot_create_repositories`, `internal_not_offered`, `invalid_repository_name`, `file_rejected_by_host`, `file_too_large`, `project_too_large`, `too_large_to_mirror` (the current files are more than a Repo's mirror can hold); 503 `git_unavailable`.";

export const projectsCoreDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/projects/{id}/repo-conversion": {
    response: named("GitConversionAnswer", gitConversionAnswerSchema),
    errors: ["404"],
  },

  "post /v1/projects/{id}/repo-conversion": {
    body: named("GitConversionStartBody", gitConversionStartBodySchema),
    status: 202,
    response: Conversion,
    responseDescription: `The attempt, running. ${conversionRefusals}`,
    errors: ["403", "404", "409", "413", "422", "429", "503"],
  },

  "post /v1/projects/{id}/repo-conversion/retry": {
    body: null,
    status: 202,
    response: Conversion,
    responseDescription:
      "The failed attempt, running again from its step. 409 `conversion_running` (not failed) or `legal_hold`; 404 `conversion_not_found`.",
    errors: ["403", "404", "409", "429"],
  },

  "get /v1/projects/{id}/repo-status": {
    response: named("RepoCommitInfo", repoCommitInfoSchema),
    errors: ["404"],
  },

  "post /v1/projects/{id}/repo-conversion/abandon": {
    body: null,
    response: named("GitConversionAbandoned", gitConversionAbandonedSchema),
    responseDescription:
      "The ended attempt and the repository left on the host, if the host created one for it. 409 `conversion_running`; 404 `conversion_not_found`.",
    errors: ["403", "404", "409"],
  },

  "get /v1/projects/{id}/repo": {
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    errors: ["404"],
  },

  "post /v1/projects/{id}/repo/refresh": {
    body: null,
    status: 202,
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    responseDescription:
      "The Repo as mirrored now; the refresh runs in the background. 409 `connection_removed`; 404 `not_a_repo`.",
    errors: ["404", "409", "429"],
  },

  "post /v1/projects/{id}/repo/relink": {
    body: named("GitRepoRelinkBody", gitRepoRelinkBodySchema),
    response: named("GitRepoAnswer", gitRepoAnswerSchema),
    responseDescription:
      "The Repo, linked; its mirror refreshes at once. 403 `forbidden` (Workspace admins only), `host_not_allowed`; 404 `not_a_repo`, `connection_not_found`, `repository_not_found`; 409 `connection_off`, `repository_in_use`; 422 `repository_public`; 502 `credential_rejected`, `host_rate_limited`, `host_unreachable`; 503 `git_unavailable`.",
    errors: ["403", "404", "409", "413", "422", "429", "502", "503"],
  },

  "post /v1/projects/{id}/repo/detach": {
    body: null,
    response: named("GitRepoDetached", gitRepoDetachedSchema),
    responseDescription:
      "The project and the commit of the mirrored files. 403 `forbidden` (Workspace admins only); 404 `not_a_repo`.",
    errors: ["403", "404", "429"],
  },

  "get /v1/projects": {
    query: listProjectsQuerySchema,
    response: named("ProjectList", projectListResponseSchema),
  },

  "post /v1/projects": {
    body: named("CreateProjectBody", createProjectRequestSchema),
    status: 201,
    response: Project,
    responseDescription: "The new project; the caller is its owner.",
    errors: ["409", "422"],
  },

  "delete /v1/projects/{id}": { status: 204, errors: ["404", "409"] },

  "get /v1/projects/{id}": { response: Project, errors: ["404"] },

  "patch /v1/projects/{id}": {
    body: named("UpdateProjectBody", updateProjectRequestSchema),
    response: Project,
    errors: ["404", "409", "422"],
  },

  "get /v1/projects/{id}/files": {
    response: named("ProjectFileList", projectFilesResponseSchema),
    errors: ["404"],
  },

  "post /v1/projects/{id}/files": {
    body: null,
    multipart: {
      path: { type: "string", description: "Folder inside the project; absent or empty = root." },
      file: { type: "string", format: "binary", description: "The file (one part, after `path`)." },
    },
    status: 201,
    response: ProjectFile,
    responseDescription: "The stored file.",
    errors: ["404", "409", "411", "413", "415", "422", "503", "507"],
  },

  "delete /v1/projects/{id}/files/{file_id}": {
    status: 204,
    responseDescription:
      "Removed (the previous commit keeps the object). 409 under a legal hold, and 409 `saves_directly` where changes are saved directly: there `saveProjectFiles` deletes, naming the version you saw.",
    errors: ["404", "409"],
  },

  "post /v1/projects/{id}/files/import": {
    body: named("ImportProjectFileBody", importProjectFileRequestSchema),
    status: 201,
    response: ProjectFile,
    responseDescription: "The copied file.",
    errors: ["404", "409", "413", "422", "503", "507"],
  },

  "get /v1/projects/{id}/members": {
    response: named("ProjectMemberList", projectMembersResponseSchema),
    errors: ["404"],
  },

  "post /v1/projects/{id}/members": {
    body: named("AddProjectMemberBody", addProjectMemberRequestSchema),
    status: 201,
    response: ProjectMember,
    errors: ["404", "409", "422"],
  },

  "delete /v1/projects/{id}/members/{user_id}": {
    status: 204,
    responseDescription: "Removed: the member is an implicit reader again.",
    errors: ["404", "409"],
  },

  "patch /v1/projects/{id}/members/{user_id}": {
    body: named("UpdateProjectMemberBody", updateProjectMemberRequestSchema),
    response: ProjectMember,
    errors: ["404", "409", "422"],
  },

  "post /v1/projects/{id}/owner": {
    body: named("TransferProjectOwnerBody", transferOwnerRequestSchema),
    response: named("TransferProjectOwnerResult", transferOwnerResponseSchema),
    errors: ["404", "409", "422"],
  },

  "get /v1/projects/{id}/folders": { response: AttachedFolders, errors: ["404"] },

  "put /v1/projects/{id}/folders/{folder_id}": {
    body: null,
    response: AttachedFolders,
    errors: ["404", "409", "422"],
  },

  "delete /v1/projects/{id}/folders/{folder_id}": {
    response: AttachedFolders,
    errors: ["404", "409", "422"],
  },

  "get /v1/projects/{id}/attach-to-new": {
    response: named("AttachToNewState", attachToNewStateSchema),
    errors: ["404", "422"],
  },

  "put /v1/projects/{id}/attach-to-new": {
    body: named("AttachToNewBody", attachToNewRequestSchema),
    response: Project,
    errors: ["404", "409", "422"],
  },

  "delete /v1/projects/{id}/attach-to-new": { response: Project, errors: ["404"] },

  "get /v1/projects/{id}/used-in": {
    response: named("FolderUsedIn", folderUsedInResponseSchema),
    errors: ["404", "422"],
  },

  "get /v1/projects/{id}/changes": { response: FolderChanges, errors: ["404"] },

  "post /v1/projects/{id}/opened": { body: null, response: FolderChanges, errors: ["404"] },

  "get /v1/projects/no-owner": {
    query: {
      include_archived: { type: "string", enum: ["true", "false"], description: "Default false." },
    },
    response: named("ProjectList", projectListResponseSchema),
  },
};
