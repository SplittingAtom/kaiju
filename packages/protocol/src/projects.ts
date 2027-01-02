import { z } from "zod";
import type { teamRoleSchema } from "./common.js";
import {
  idSchema,
  threadTitleSchema,
  timestampSchema,
  utf8ByteLength,
  uuidSchema,
} from "./common.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";
import { PLAIN_LINE_MESSAGE, isPlainLine } from "./plain-text.js";
import { PROJECT_COMMIT_ERROR_CODES, commitProjectToolInputSchema } from "./project-commits.js";
import { folderChangeCountsSchema } from "./folder-changes.js";
import { uploadFileNameSchema } from "./uploads.js";

/**
 * Projects contract (KOBE-159 = 57a of KOBE-57, spec D23; notes in docs/ledger/KOBE-159.md).
 * Additive: an agent without {@link CAPABILITY_PROJECTS} never registers `commit_project`;
 * an old `run.start` has no `project` field; no existing shape changes.
 *
 * KOBE-1201 (Shared Folders, SF1): a shared folder is a project of kind `folder`: files, people and
 * history, without instructions, default agent, conversations or memory.
 *
 * A project lives inside one team: name, instructions, default agent, files (S3), memory scope
 * `project` (memory.ts, keyed by (team_id, project_id)) and members (default: the whole team).
 *
 * Roles. Team role (`teamRoleSchema`) x project role ({@link projectRoleSchema}); see
 * {@link projectPermissions}. Builders create projects (and become `owner`); owners manage their
 * project; team admins manage every project of their team.
 *
 * Threads. A thread created in a project is private to its author. The author may share it to the
 * project ({@link shareThreadRequestSchema}); members then see it read-only (no send, no approvals,
 * no stop) and may fork it ({@link forkThreadRequestSchema}); the fork is the forker's own private
 * thread in the same project, copied up to the shared leaf. Unsharing makes it private again.
 *
 * Reaching a run: `run.start.project` ({@link runProjectContextSchema}) carries the instructions
 * of the thread's project; kaiju-sandbox-agent appends them to the system prompt of every turn of
 * the run (after the memory index). Project files are not sent: they are synced read-only into the
 * members' sandboxes at {@link projectMountPath} (workspace area `projects`, origin `server`).
 *
 * Agent writes: `commit_project` (project-commits.ts); `propose_project_file` was removed in WS-7.
 */

/** `hello.capabilities` entry of an agent that registers `commit_project`. */
export const CAPABILITY_PROJECTS = "projects";

export const PROJECT_NAME_MAX = 100;
/** Instructions are added to every thread's context, so they are bounded (UTF-8 bytes). */
export const PROJECT_INSTRUCTIONS_MAX_BYTES = 8 * 1024;
export const PROJECT_DESCRIPTION_MAX = 500;
export const PROJECT_SLUG_MAX = 40;
export const PROJECT_MEMBERS_MAX = 500;
export const PROJECT_FILE_MAX_BYTES = 50 * 1024 * 1024;
/** Most files one project holds; the server answers `quota_exceeded` beyond. */
export const PROJECT_FILES_MAX = 500;
/** Files in a shared folder (KOBE-1202; Shared Folders, section 9). */
export const FOLDER_FILES_MAX = 1000;
/** The file limit of a project, Repo or shared folder. */
export const projectFilesMax = (kind: ProjectKind): number =>
  kind === "folder" ? FOLDER_FILES_MAX : PROJECT_FILES_MAX;

/** Lowercase, digits, hyphens; first char alphanumeric. Unique per team; used as the mount folder. */
export const projectSlugSchema = z
  .string()
  .max(PROJECT_SLUG_MAX)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "invalid project slug");

export const PROJECT_WORKSPACE_DIR = "projects";
/** Where a member's sandbox sees the project's files (read-only). */
export const projectMountPath = (slug: string): string =>
  `/workspace/${PROJECT_WORKSPACE_DIR}/${slug}`;

const storageCountSchema = z.number().int().nonnegative();
const nameSchema = z.string().trim().min(1).max(PROJECT_NAME_MAX);
const descriptionSchema = z.string().max(PROJECT_DESCRIPTION_MAX);
/** In a request (KOBE-1214): what is stored already may have characters a new one may not. */
const newNameSchema = nameSchema.refine(isPlainLine, { message: PLAIN_LINE_MESSAGE });
const newDescriptionSchema = descriptionSchema.refine(isPlainLine, { message: PLAIN_LINE_MESSAGE });
const instructionsSchema = z
  .string()
  .refine((s) => utf8ByteLength(s) <= PROJECT_INSTRUCTIONS_MAX_BYTES, {
    message: `instructions exceed ${PROJECT_INSTRUCTIONS_MAX_BYTES} bytes`,
  });

// ----------------------------------------------------------------------------- roles

/** Effective project roles (PR3). Every workspace member is at least a `reader` (RV1). */
export const PROJECT_ROLES = ["owner", "editor", "reader"] as const;
export const projectRoleSchema = z.enum(PROJECT_ROLES);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

/**
 * Roles an explicit member row holds (RV1, KOBE-587): owners and editors. Readers are never listed:
 * restricted visibility is gone, so every workspace member reads every project of the workspace.
 */
export const PROJECT_MEMBER_ROLES = ["owner", "editor"] as const;
export const projectMemberRoleSchema = z.enum(PROJECT_MEMBER_ROLES);
export type ProjectMemberRole = z.infer<typeof projectMemberRoleSchema>;

export const PROJECT_ACTIONS = [
  "create", // needs team role contributor or team admin
  "view", // browse files, read history, read shared threads and memory
  "converse", // start threads, share own threads, fork shared ones (readers too); never in a folder
  "edit", // check out, edit, commit, update, discard, upload, remove and restore files
  "revert", // put the whole tree back to an older version (a folder: owners and team admins, SF9)
  "manage", // edit name/instructions/agent, archive/delete
  "manage_members", // members, roles, ownership
] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

/**
 * What a project is (workspace-git G15): an ordinary project, a Repo (converted to a repository
 * on a git host, which is then the record; KOBE-765), or a shared folder (KOBE-1201, SF1: files
 * only, no conversations, instructions or memory). Repeats `@kaiju/db`'s `PROJECT_KIND_VALUES`.
 */
export const PROJECT_KINDS = ["project", "repo", "folder"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/**
 * How a change to the files is saved (KOBE-1201, Shared Folders section 4): `direct` = each save
 * is a new version everyone sees, no checkout; `review` = check out, commit, update. Folders are
 * always `direct`, Repos always `review`. Repeats `@kaiju/db`'s `PROJECT_SAVE_MODE_VALUES`.
 */
export const PROJECT_SAVE_MODES = ["direct", "review"] as const;
export type ProjectSaveMode = (typeof PROJECT_SAVE_MODES)[number];

/**
 * Who may edit a shared folder besides its owners and the team admins (KOBE-1201, SF3):
 * `contributors` = every contributor of the workspace and the named editors; `chosen` = the named
 * editors only. Projects and Repos are always `chosen`. Repeats `@kaiju/db`'s
 * `PROJECT_EDIT_ACCESS_VALUES`.
 */
export const PROJECT_EDIT_ACCESS = ["contributors", "chosen"] as const;
export type ProjectEditAccess = (typeof PROJECT_EDIT_ACCESS)[number];

/** What a role depends on besides the member; absent = an ordinary project with chosen editors. */
export interface ProjectRoleTarget {
  readonly kind?: ProjectKind | undefined;
  readonly edit_access?: ProjectEditAccess | undefined;
}

/**
 * Effective project role of a workspace member: the explicit row; else `editor` for a contributor
 * in a shared folder open to contributors (SF3); else `reader` (RV1). Team admins act as owners
 * whatever this says ({@link projectPermissions}).
 */
export function effectiveProjectRole(
  teamRole: z.infer<typeof teamRoleSchema>,
  projectRole: ProjectRole | undefined,
  target: ProjectRoleTarget = {},
): ProjectRole {
  if (projectRole === "owner" || projectRole === "editor") return projectRole;
  const open = target.kind === "folder" && target.edit_access === "contributors";
  return open && teamRole === "contributor" ? "editor" : "reader";
}

/**
 * Who may do what (PR3 matrix) for a member of the project's workspace. `projectRole` is the
 * caller's explicit row (`undefined` = none: an implicit reader, RV1). Team admins act as owners
 * of every project without being listed. Creating needs team role contributor or team admin and
 * is independent of the project. `target` says what the project is: a shared folder takes no
 * conversations (SF2), may be open to contributors (SF3), and only owners and team admins put the
 * whole folder back (SF9).
 */
export function projectPermissions(
  teamRole: z.infer<typeof teamRoleSchema>,
  projectRole: ProjectRole | undefined,
  target: ProjectRoleTarget = {},
): Record<ProjectAction, boolean> {
  const admin = teamRole === "team_admin";
  const folder = target.kind === "folder";
  const role = effectiveProjectRole(teamRole, projectRole, target);
  const owner = admin || role === "owner";
  const editor = owner || role === "editor";
  const reader = editor || role === "reader";
  return {
    create: admin || teamRole === "contributor",
    view: reader,
    converse: reader && !folder,
    edit: editor,
    revert: folder ? owner : editor,
    manage: owner,
    manage_members: owner,
  };
}

/**
 * Add to project (KOBE-585): may the caller copy an artifact version or a scratchspace file into a
 * project? Editors, owners and team admins (the earlier "builders who are members" reading became
 * "editor+" with the Workspaces roles; readers never write). Equals {@link projectPermissions}
 * `edit`, kept as a named rule for the import route.
 */
export function canAddToProject(
  teamRole: z.infer<typeof teamRoleSchema>,
  projectRole: ProjectRole | undefined,
  target: ProjectRoleTarget = {},
): boolean {
  return projectPermissions(teamRole, projectRole, target).edit;
}

// ----------------------------------------------------------------------------- REST: projects

/** A Convert to repo attempt that holds the project's writes (KOBE-765): running, or failed. */
export const PROJECT_REPO_CONVERSION_STATES = ["running", "failed"] as const;

export const projectSchema = z.strictObject({
  id: uuidSchema,
  team_id: uuidSchema,
  slug: projectSlugSchema,
  name: nameSchema,
  description: descriptionSchema,
  instructions: instructionsSchema,
  /** Default agent for new threads in the project; null = the team default. */
  default_agent_id: uuidSchema.nullable(),
  /** The caller's effective role (every workspace member reads, RV1); null = team admin who is not listed. */
  my_role: projectRoleSchema.nullable(),
  file_count: z.number().int().nonnegative(),
  /** The latest commit (commit shapes: project-commits.ts); null = no commit yet. */
  head_commit_id: uuidSchema.nullable(),
  /** Storage (GV2): null until the server fills them (WS-4). History = blobs only old commits hold. */
  live_bytes: storageCountSchema.nullable(),
  history_bytes: storageCountSchema.nullable(),
  live_objects: storageCountSchema.nullable(),
  history_objects: storageCountSchema.nullable(),
  created_by: uuidSchema,
  created_at: timestampSchema,
  updated_at: timestampSchema,
  archived_at: timestampSchema.nullable(),
  /**
   * KOBE-768 (G19): a Repo is listed with projects, with the git icon. A shared folder (KOBE-1201)
   * is listed only when asked for (`GET /v1/projects?kind=folder`). Absent on older answers.
   */
  kind: z.enum(PROJECT_KINDS).optional(),
  /**
   * KOBE-768: a conversion to a Repo that is running or failed (the project takes no Kaiju writes
   * meanwhile; retry or abandon it), else null. Absent on older answers.
   */
  repo_conversion: z.enum(PROJECT_REPO_CONVERSION_STATES).nullable().optional(),
  /** KOBE-1201: the save mode in force. Absent on older answers (= `review`). */
  save_mode: z.enum(PROJECT_SAVE_MODES).optional(),
  /** KOBE-1201 (SF3): who may edit besides owners and team admins. Absent on older answers. */
  edit_access: z.enum(PROJECT_EDIT_ACCESS).optional(),
  /** KOBE-1208 (AT9): marked Attach to new conversations. Shared folders only. */
  attach_to_new: z.boolean().optional(),
  /**
   * KOBE-1207 (UI8): how many files of this shared folder are marked New and Updated for the caller.
   * Only in their own `GET /v1/projects?kind=folder`, and absent when none is.
   */
  changed_files: folderChangeCountsSchema.optional(),
});
export type Project = z.infer<typeof projectSchema>;

/**
 * `POST /v1/projects` -> 201 {@link projectSchema}. The creator becomes `owner`. `slug` absent =
 * derived from the name. `member_user_ids` (creator implied) become editors; every other workspace
 * member reads the project (RV1). `kind: "folder"` makes a shared folder (KOBE-1201): open to
 * contributors unless `edit_access` says `chosen`; instructions and a default agent are refused
 * with `not_for_folders`, and `edit_access` on a project with `invalid_input`.
 */
export const createProjectRequestSchema = z.strictObject({
  name: newNameSchema,
  slug: projectSlugSchema.optional(),
  description: newDescriptionSchema.optional(),
  instructions: instructionsSchema.optional(),
  default_agent_id: uuidSchema.nullable().optional(),
  member_user_ids: z.array(uuidSchema).max(PROJECT_MEMBERS_MAX).optional(),
  kind: z.enum(["project", "folder"]).optional(),
  edit_access: z.enum(PROJECT_EDIT_ACCESS).optional(),
});
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

/** The `revision` of `GET /v1/projects/:id/used-in` (`attached-folders.ts`). */
const confirmedUseSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * `PATCH /v1/projects/:id` -> {@link projectSchema}; absent key = unchanged; owners and admins.
 * `save_mode` (KOBE-1201, SV5): a folder and a Repo keep theirs (409 `save_mode_fixed`); going to
 * `direct` while working copies hold uncommitted changes is 409
 * {@link projectUncommittedWorkErrorSchema}, whose message names the members; working copies
 * without changes end. Members' running sandboxes are asked to sync first (bounded wait, about 10
 * seconds); if one may still hold edits the server has not got, it is 409
 * {@link projectUnsyncedWorkErrorSchema}. `edit_access` is for shared folders only.
 */
export const updateProjectRequestSchema = z
  .strictObject({
    name: newNameSchema.optional(),
    description: newDescriptionSchema.optional(),
    instructions: instructionsSchema.optional(),
    default_agent_id: uuidSchema.nullable().optional(),
    archived: z.boolean().optional(),
    save_mode: z.enum(PROJECT_SAVE_MODES).optional(),
    edit_access: z.enum(PROJECT_EDIT_ACCESS).optional(),
    /**
     * With `archived: true` for a shared folder (KOBE-1210, SF7): the `revision` of `used-in` the
     * member saw. 409 `folder_use_changed` when the folder is used elsewhere by now.
     */
    confirmed_use: confirmedUseSchema.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "confirmed_use"), { message: "empty update" })
  .refine((v) => v.confirmed_use === undefined || v.archived === true, {
    message: "confirmed_use goes with archived: true",
  });
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

/** `GET /v1/projects?include_archived=` -> list of projects the caller can view. */
export const projectListResponseSchema = z.strictObject({ projects: z.array(projectSchema) });
export type ProjectListResponse = z.infer<typeof projectListResponseSchema>;
/**
 * `DELETE /v1/projects/:id?confirmed_uncommitted=<n>` -> 204 (owners, admins; threads stay,
 * unshared and project-less). `n` (absent = 0) is how many working copies with uncommitted changes
 * the caller agreed to discard (KOBE-780); when more hold such changes at delete time the answer is
 * 409 {@link projectUncommittedWorkErrorSchema}, so the confirmation can ask again. A shared folder
 * takes `confirmed_use` the same way (KOBE-1210, SF8): 409 `folder_use_changed`.
 */
export const deleteProjectQuerySchema = z.strictObject({
  confirmed_uncommitted: z
    .string()
    .regex(/^\d{1,6}$/)
    .transform(Number)
    .optional(),
  confirmed_use: confirmedUseSchema.optional(),
});
export const projectUncommittedWorkErrorSchema = z.strictObject({
  code: z.literal("uncommitted_work"),
  message: z.string(),
  uncommitted_working_copies: z.number().int().positive(),
  /** KOBE-1201 (SV5): who holds them, when a switch to `direct` was refused. */
  user_ids: z.array(uuidSchema).optional(),
});
export type ProjectUncommittedWorkError = z.infer<typeof projectUncommittedWorkErrorSchema>;
/** KOBE-1201 (SV5): a switch to `direct` refused because of edits that may not have synced yet. */
export const projectUnsyncedWorkErrorSchema = z.strictObject({
  code: z.literal("unsynced_work"),
  message: z.string(),
  user_ids: z.array(uuidSchema).min(1),
});

// ----------------------------------------------------------------------------- REST: members

export const projectMemberSchema = z.strictObject({
  user_id: uuidSchema,
  role: projectMemberRoleSchema,
  added_at: timestampSchema,
});
export type ProjectMember = z.infer<typeof projectMemberSchema>;

/** `GET /v1/projects/:id/members` -> list (all explicit rows: owners and editors). */
export const projectMembersResponseSchema = z.strictObject({
  members: z.array(projectMemberSchema).max(PROJECT_MEMBERS_MAX),
});
export type ProjectMembersResponse = z.infer<typeof projectMembersResponseSchema>;

/** `POST /v1/projects/:id/members` (user must be in the team) -> 201 {@link projectMemberSchema}. */
export const addProjectMemberRequestSchema = z.strictObject({
  user_id: uuidSchema,
  role: projectMemberRoleSchema.optional(),
});
export type AddProjectMemberRequest = z.infer<typeof addProjectMemberRequestSchema>;

/**
 * `PATCH /v1/projects/:id/members/:user_id` (a workspace member without a row gets one); `DELETE`
 * same path -> 204 (back to an implicit reader). The last owner stays (`last_owner`).
 */
export const updateProjectMemberRequestSchema = z.strictObject({ role: projectMemberRoleSchema });
export type UpdateProjectMemberRequest = z.infer<typeof updateProjectMemberRequestSchema>;

// ----------------------------------------------------------------------------- REST: files

export const projectFileSchema = z.strictObject({
  id: uuidSchema,
  project_id: uuidSchema,
  /** Path inside the project folder (no `projects/<slug>/` prefix), `/`-separated. */
  path: workspacePathSchema,
  size_bytes: z.number().int().nonnegative(),
  sha256: sha256HexSchema,
  mime_type: z.string().min(1).max(255),
  /** `upload` = a person added it; `proposal` = an agent proposed it and an approval granted it. */
  source: z.enum(["upload", "proposal"]),
  added_by: uuidSchema,
  added_at: timestampSchema,
  /**
   * KOBE-780: set (listing only) when `projects/<slug>/<path>` is over the 1024-byte workspace
   * path limit, a file added before that rule: it reaches no member's workspace. Delete it and add
   * it again with a shorter folder or name.
   */
  path_too_long: z.literal(true).optional(),
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

/** `GET /v1/projects/:id/files` -> list (members). */
export const projectFilesResponseSchema = z.strictObject({
  files: z.array(projectFileSchema).max(FOLDER_FILES_MAX),
});
export type ProjectFilesResponse = z.infer<typeof projectFilesResponseSchema>;

/**
 * `POST /v1/projects/:id/files` (multipart/form-data, owners and admins): text field `path`
 * (folder, absent = root) then one file part named per `uploadFileNameSchema`, at most
 * {@link PROJECT_FILE_MAX_BYTES}. 201 {@link projectFileSchema}. Same name+folder = `already_exists`.
 * `DELETE /v1/projects/:id/files/:file_id` -> 204 (owners, admins). Files reach sandboxes on the
 * next workspace sync, read-only.
 */
export const projectFileUploadFieldsSchema = z.strictObject({
  path: z.union([z.literal(""), workspacePathSchema]).optional(),
});
export const projectFileNameSchema = uploadFileNameSchema;

/** What Add to project copies: an artifact version the caller reads, or their own synced file. */
export const projectFileImportSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("artifact"),
    artifact_id: uuidSchema,
    version: z.number().int().positive(),
  }),
  z.strictObject({ kind: z.literal("workspace_file"), path: workspacePathSchema }),
]);
export type ProjectFileImportSource = z.infer<typeof projectFileImportSourceSchema>;

/**
 * `POST /v1/projects/:id/files/import` (KOBE-585) -> 201 {@link projectFileSchema}. The server
 * copies the bytes it stored (never the browser's) under the upload's quotas and name rules;
 * `folder` absent = root, `name` absent = the artifact's `<slug>.<ext>` or the file's name. Rights:
 * {@link canAddToProject}. A same-name file answers 409 `already_exists` (no replace in place).
 */
export const importProjectFileRequestSchema = z.strictObject({
  source: projectFileImportSourceSchema,
  folder: z.union([z.literal(""), workspacePathSchema]).optional(),
  name: projectFileNameSchema.optional(),
});
export type ImportProjectFileRequest = z.infer<typeof importProjectFileRequestSchema>;

/**
 * `POST /v1/projects/from-folder` (KOBE-586, projects-in-conversations PF1-PF6) -> 201
 * {@link projectSchema}: a folder of the caller's own My files becomes a new project they own,
 * its files (sub-folders kept as paths) the project's first commit, then the folder leaves My
 * files and the project mounts for the caller. `path` is resolved against the caller's synced
 * manifest only (never `uploads/`, `projects/` or an internal path); `name` follows the project
 * name rules and gives the slug. Rights: `team.projects.create` (team admins, contributors).
 */
export const promoteFolderRequestSchema = z.strictObject({
  path: workspacePathSchema,
  name: newNameSchema,
  /** Share with workspace (KOBE-1205, SF5): a shared folder instead of a project. */
  kind: z.literal("folder").optional(),
  /**
   * The preview's: the files the member was told of (KOBE-1206). If the folder holds other files by
   * now, nothing is made and the answer is 409 `files_changed`. New contents of those files go along.
   */
  files_sha256: sha256HexSchema,
});
export type PromoteFolderRequest = z.infer<typeof promoteFolderRequestSchema>;

/**
 * `GET /v1/projects/from-folder/preview?path=&kind=` (KOBE-1205): what would move, said before it
 * does. Same rights and the same refusals of the folder itself.
 */
export const folderPreviewQuerySchema = promoteFolderRequestSchema.omit({
  name: true,
  files_sha256: true,
});
export const folderPreviewSchema = z.strictObject({
  files: z.int().positive(),
  /** Names those files (a hash of their paths in My files), for the request that moves them. */
  files_sha256: sha256HexSchema,
  /** The first hidden files and folders (`.env`, `.git/`), relative to the folder. */
  hidden: z.array(z.string()),
  hidden_count: z.int().nonnegative(),
});
export type FolderPreview = z.infer<typeof folderPreviewSchema>;

/** The first commit's message of a promoted folder (PF3). */
export const promotedFolderMessage = (path: string): string => `Imported from My files/${path}`;

/**
 * The first version's message of a folder shared from My files. Without the path: the folders above
 * it stay private, and everyone in the Workspace reads the history.
 */
export const SHARED_FOLDER_MESSAGE = "Shared from My files";

/**
 * `POST /v1/projects/:id/copy-to-folder` -> 201 {@link projectSchema} (KOBE-1205, SF6): a new
 * shared folder holding the project's current files. The project stays as it was. Refused for a Repo
 * and for a shared folder. Rights: `view` on the project and `team.projects.create`.
 */
export const copyProjectRequestSchema = z.strictObject({ name: newNameSchema });
export type CopyProjectRequest = z.infer<typeof copyProjectRequestSchema>;

/** The first version's message of a folder copied from a project. */
export const copiedProjectMessage = (name: string, seq: number): string =>
  `Copied from ${name}, version ${seq}`;

// ----------------------------------------------------------------------------- REST: share and fork

/**
 * A thread's share scope (D23, CE20): `private` (its owner only), `project` (members of its project,
 * read-only) or `team` (every member of the team, read-only; KOBE-221). Team admins have no wider
 * view: they read a member's thread only when it is shared to them like to anyone else.
 */
export const THREAD_VISIBILITIES = ["private", "project", "team"] as const;
export const threadVisibilitySchema = z.enum(THREAD_VISIBILITIES);
export type ThreadVisibility = z.infer<typeof threadVisibilitySchema>;

/**
 * Optional on thread summaries (absent = `private`, no project): the thread's project and
 * visibility. `read_only` is computed for the caller: true for a shared thread of someone else.
 */
export const threadProjectFieldsSchema = z.strictObject({
  project_id: uuidSchema.nullable().optional(),
  visibility: threadVisibilitySchema.optional(),
  read_only: z.boolean().optional(),
});
export type ThreadProjectFields = z.infer<typeof threadProjectFieldsSchema>;

/**
 * `POST /v1/threads/:id/share` (author only) -> 200 {@link threadProjectFieldsSchema}. `project`
 * needs the thread to be in a project; `team` does not; `private` revokes either share at once,
 * including open event streams of readers.
 */
export const shareThreadRequestSchema = z.strictObject({ visibility: threadVisibilitySchema });
export type ShareThreadRequest = z.infer<typeof shareThreadRequestSchema>;

/**
 * `POST /v1/threads/:id/fork` (any project member, on a shared thread, or the author on any own
 * thread) -> 201 `{ thread_id }`: a new private thread of the caller in the same project, copied up
 * to `entry_id` (absent = the leaf). Shared files are not copied.
 */
export const forkThreadRequestSchema = z.strictObject({
  entry_id: idSchema.optional(),
  /** Same rules as create and rename: no control characters (a NUL would be a 500). */
  title: threadTitleSchema.optional(),
});
export type ForkThreadRequest = z.infer<typeof forkThreadRequestSchema>;
export const forkThreadResponseSchema = z.strictObject({ thread_id: uuidSchema });
export type ForkThreadResponse = z.infer<typeof forkThreadResponseSchema>;

/** Thread `POST` (create) takes an optional `project_id` (member of it); absent = no project. */
export const createThreadProjectFieldSchema = z.strictObject({ project_id: uuidSchema.optional() });

// ----------------------------------------------------------------------------- errors

/** REST error `code` values of the project API (HTTP status in brackets, informative). */
export const PROJECT_ERROR_CODES = [
  "not_found", // 404 (also for projects the caller may not view)
  "forbidden", // 403
  "slug_taken", // 409
  "already_exists", // 409 (file or member)
  "last_owner", // 409
  "not_in_team", // 422 member user not in the team
  "not_in_project", // 422 thread has no project
  "not_shared", // 403 fork/read of a private thread
  "read_only", // 403 write to a shared thread of someone else
  "archived", // 409
  "file_too_large", // 413
  "quota_exceeded", // 413 (with `limit`: see projectQuotaErrorSchema)
  "invalid_input", // 422
  "project_in_use", // 409 delete refused: threads, project memory or files remain
  "uncommitted_work", // 409 delete: more working copies hold uncommitted changes than confirmed; switch to direct: any does
  "unsynced_work", // 409 switch to direct: a member's sandbox may hold edits not synced yet (KOBE-1201)
  "not_for_folders", // 422 a shared folder has no instructions or default agent (KOBE-1201, SF2)
  "save_conflict", // 409 a direct save met a newer version; nothing was saved (KOBE-1202)
  "source_changed", // 409 a My files file is no longer the content the save names (KOBE-1202)
  "source_missing", // 404 no such file in My files (KOBE-1202)
  "upload_missing", // 409 an upload the save names is gone or is not what it says: upload again (KOBE-1202)
  "uploads_waiting", // 507 the member has too much uploaded and not saved (KOBE-1202)
  "too_many_files", // 422 the save would pass the file limit (KOBE-1202)
  "save_mode_fixed", // 409 folders always save directly, Repos always with review (KOBE-1201)
  "not_a_folder", // 422 only a shared folder is attached or marked (KOBE-1208)
  "folder_archived", // 409 an archived folder is attached nowhere new and not marked (KOBE-1208)
  "folder_limit", // 409 folderLimitErrorSchema (attached-folders.ts)
  "marked_folder_limit", // 409 markedFoldersErrorSchema (attached-folders.ts)
  "marked_folder_not_yours", // 403 `replace` names a folder of other owners (attached-folders.ts)
  "marked_folder_full", // 409 markedFolderFullErrorSchema: a write, not a mark (attached-folders.ts)
  "marked_folder_size", // 409 markedFolderSizeErrorSchema (attached-folders.ts)
  ...PROJECT_COMMIT_ERROR_CODES,
] as const;
export const projectErrorCodeSchema = z.enum(PROJECT_ERROR_CODES);
export type ProjectErrorCode = z.infer<typeof projectErrorCodeSchema>;

// ----------------------------------------------------------------------------- run.start context

/**
 * `run.start.project`: absent = thread has no project, or an old server. Sent only to agents whose
 * hello lists {@link CAPABILITY_PROJECTS}. Small by design: id, slug, name, instructions (at most
 * {@link PROJECT_INSTRUCTIONS_MAX_BYTES} bytes, never truncated silently: `truncated` says so).
 * `mount` is {@link projectMountPath}; the agent tells the model where the files are.
 */
export const runProjectContextSchema = z.strictObject({
  id: uuidSchema,
  slug: projectSlugSchema,
  name: nameSchema,
  instructions: instructionsSchema,
  truncated: z.boolean().optional(),
  mount: z.string().min(1).max(100),
  /**
   * The viewer's access (CM6): `write` = editor or above, the agent may register `commit_project`;
   * `read` = reader. Absent = an old server (treated as `read` by a new agent).
   */
  access: z.enum(["read", "write"]).optional(),
  /**
   * Changes are saved directly (KOBE-1211): the shared file tools, not a checkout and
   * `commit_project`. Only for agents with capability `shared_file_tools`.
   */
  saves_directly: z.literal(true).optional(),
});
export type RunProjectContext = z.infer<typeof runProjectContextSchema>;

// ----------------------------------------------------------------------------- project tools

/**
 * WS-7 (KOBE-582): `propose_project_file` and its frames (`project.file_propose`,
 * `project.file_propose_result`) were removed; an agent saves project files with `commit_project`
 * (project-commits.ts) from its own checkout. `project_files.source` keeps `proposal` as a
 * historical value.
 */
export const PROJECT_TOOLS = ["commit_project"] as const;
export const projectToolInputSchema = {
  commit_project: commitProjectToolInputSchema,
} as const;
