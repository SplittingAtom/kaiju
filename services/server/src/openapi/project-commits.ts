import { z } from "zod";
import {
  addFromMyFilesPreviewSchema,
  addFromMyFilesRequestSchema,
  addFromMyFilesResponseSchema,
  addFromMyFilesTargetSchema,
  namesTakenSchema,
  commitConflictErrorSchema,
  commitFromProposalRequestSchema,
  commitFromProposalResponseSchema,
  proposalNotAllowedErrorSchema,
  proposalStaleErrorSchema,
  commitProjectRequestSchema,
  commitProjectResponseSchema,
  projectCheckoutSchema,
  projectCheckoutsResponseSchema,
  projectCommitDetailSchema,
  projectDiffEntrySchema,
  projectHistoryResponseSchema,
  projectQuotaErrorSchema,
  projectSaveConflictSchema,
  projectSaveRequestSchema,
  projectSaveResponseSchema,
  projectSchema,
  projectUploadSchema,
  folderPreviewSchema,
  promoteFolderRequestSchema,
  copyProjectRequestSchema,
  restoreProjectFileRequestSchema,
  markedFolderFullErrorSchema,
  revertProjectRequestSchema,
  updateCheckoutResponseSchema,
} from "@kaiju/protocol";
import { storageSettingsSchema } from "../projects/storage.js";

/**
 * OpenAPI for project checkouts, commits, history and revert (KOBE-579, Workspaces CM2-CM7,
 * `routes/project-commits.ts`), Promote to project (KOBE-586, `routes/project-from-folder.ts`), the caller's checkouts and the workspace storage view (GV2, GV3).
 * Generated from the zod schemas of the contract (`packages/protocol/src/project-commits.ts`).
 */

type JsonSchema = Record<string, unknown>;

const schema = (s: z.ZodType, io: "input" | "output" = "output"): JsonSchema => {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(s, {
    io,
    target: "draft-2020-12",
    unrepresentable: "any",
  }) as JsonSchema;
  return rest;
};

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string, description: string) => ({
  description,
  content: { "application/json": { schema: ref(name) } },
});
const body = (name: string) => ({
  required: true,
  content: { "application/json": { schema: ref(name) } },
});
const id = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const seq = { name: "seq", in: "path", required: true, schema: { type: "integer", minimum: 1 } };
const team = {
  name: "X-Kaiju-Team",
  in: "header",
  required: false,
  description: "The team the client believes is active; must match when sent.",
  schema: { type: "string", format: "uuid" },
};
const common = {
  "401": json("Error", "`unauthenticated`: no session."),
  "403": json(
    "Error",
    "`not_a_team_member`, `forbidden` (the project role doesn't allow it), or `member_session_required` (a change, asked for by an agent for its member).",
  ),
  "404": json("Error", "`not_found`: no such project in the caller's workspace."),
};

const addRefusals = {
  "400": json("Error", "`invalid_request`."),
  "403": json("Error", "`forbidden`: the role; `member_session_required`: an agent."),
  "404": json("Error", "`not_found`, or `source_missing` (the message names the file)."),
  "413": json("Error", "`file_too_large` or `payload_too_large`."),
  "422": json(
    "Error",
    "`too_many_files`, or `invalid_input`: not of My files, a conflict copy, or a bad name.",
  ),
};

const op = (
  operationId: string,
  summary: string,
  description: string,
  responses: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  params: unknown[] = [id],
) => ({
  operationId,
  summary,
  description,
  parameters: [...params, team],
  ...extra,
  responses: { ...common, ...responses },
});

const commitAnswers = {
  "200": json(
    "CommitProjectResult",
    "`committed {seq, commit_id}` or `nothing_to_commit`; on a Repo (KOBE-767) `pull_request {branch, commit_sha, number, url, opened, fallback}` or `pushed {branch, commit_sha, seq, commit_id}`.",
  ),
  "409": json(
    "CommitConflict",
    "`commit_conflict {head_seq}` (Update first), `checkout_required`, `archived`, or `forbidden` under a legal hold. Revert and restore in a folder marked Attach to new conversations: `marked_folder_full {limit_bytes}`. On a Repo: `repo_moved` (the default branch moved on the host: Update, then commit), `repo_unavailable` (connection, host or repository), `repo_push_rejected` (the host refused the push).",
  ),
  "413": json("Error", "`file_too_large`."),
  "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
  "422": json(
    "Error",
    "`invalid_input`: more files than the project (500) or shared folder (1,000) holds, a bad name, or a `.conflict-` copy.",
  ),
  "503": json("Error", "`storage_unavailable`, or `busy` (the working copy kept changing)."),
};

export function projectCommitsOpenApiPaths(): Record<string, Record<string, unknown>> {
  return {
    "/v1/projects/{id}/checkout": {
      post: op(
        "checkoutProject",
        "Check out a project (editor+)",
        "The caller's `projects/<slug>/` becomes writable: base = head; idempotent; mounts the project if it was not (MT1). Audited `project.checked_out`.",
        {
          "200": json("ProjectCheckout", "The checkout."),
          "409": json("Error", "`archived`, or `saves_directly` (no checkouts there)."),
        },
      ),
      get: op(
        "getProjectCheckout",
        "The caller's checkout and its working-copy diff",
        "Changes of the caller's working copy against the checkout's base (added, modified, deleted, with sizes). 404 when the caller has no checkout.",
        { "200": json("ProjectCheckoutWithDiff", "The checkout and its diff.") },
      ),
      delete: op(
        "discardProjectCheckout",
        "Discard the caller's checkout",
        "Ends the checkout; the folder goes back to the head (server rows and tombstones) or is unmounted when no conversation keeps it (MT1). Audited `project.checkout_discarded`.",
        { "204": { description: "Discarded." } },
      ),
    },
    "/v1/projects/{id}/checkout/update": {
      post: op(
        "updateProjectCheckout",
        "Bring the head's changes into the working copy",
        "Untouched paths take the head's version; both-changed ones take the head's and keep the member's beside it as `<name>.conflict-<time><ext>` (listed as workspace paths). The base moves to the head.",
        {
          "200": json("UpdateCheckoutResult", "The new base and the conflict copies."),
          "409": json("Error", "`checkout_required`."),
        },
      ),
    },
    "/v1/projects/{id}/checkouts": {
      get: op(
        "listProjectCheckouts",
        "Working copies (owners, team admins)",
        "Who has a checkout of the project, since when, its base, and how many files it changes (`changed_files`: uncommitted work a delete would discard).",
        { "200": json("ProjectCheckouts", "The checkouts.") },
      ),
    },
    "/v1/projects/{id}/commit": {
      post: op(
        "commitProject",
        "Commit the caller's working copy (editor+)",
        "Diffs the caller's live rows under `projects/<slug>/` against the checkout's base, copies new contents server-side (hash-verified) into the project, writes the commit and its tree, moves the base. Counts against the team byte quota and object budget, attributed to the project. Audited `project.committed`. On a Repo (KOBE-767) the server makes a git commit authored as the caller and pushes it to a branch with a pull request (opened, or added to the caller's open one), or straight to the default branch when the connection allows direct commits; needs the Contributor role and the connection at Read and write; audited `git.repo.committed`; rate limited.",
        commitAnswers,
        { requestBody: body("CommitProjectBody") },
      ),
    },
    "/v1/projects/{id}/commits": {
      get: op(
        "listProjectCommits",
        "The project's history (readers)",
        "Newest first; pass `next_before` as `before` for older ones.",
        {
          "200": json("ProjectHistory", "A page of commits."),
          "400": json("Error", "`invalid_request`."),
        },
        {},
        [
          id,
          { name: "before", in: "query", required: false, schema: { type: "integer", minimum: 1 } },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 200 },
          },
        ],
      ),
    },
    "/v1/projects/{id}/commits/{seq}": {
      get: op(
        "getProjectCommit",
        "One commit: its tree and the diff to its parent",
        "404 `commit_not_found` for an unknown or pruned seq.",
        { "200": json("ProjectCommitDetail", "The commit.") },
        {},
        [id, seq],
      ),
    },
    "/v1/projects/{id}/commits/{seq}/files/{path}": {
      get: op(
        "downloadProjectFileAtCommit",
        "Download a file as it was at a commit",
        "`path` is the file's path in the project, each segment URL-encoded, slashes kept.",
        {
          "200": {
            description: "The bytes (attachment).",
            content: { "application/octet-stream": {} },
          },
        },
        {},
        [id, seq, { name: "path", in: "path", required: true, schema: { type: "string" } }],
      ),
    },
    "/v1/projects/{id}/commits/{seq}/frame": {
      get: op(
        "getProjectFileFrameAtCommit",
        "Get the sandboxed HTML frame of a file as it was at a commit",
        "KOBE-878 (html-iteration HI9), for the commit Compare's iframe. Anyone who may view the project, in the active team (`team`, required: a frame can't send a header; 409 `team_mismatch` otherwise). `.html`/`.htm` only (400 `not_frameable`), at most 1 MB (413), SHA-256 checked (503 otherwise). Same headers, checks and audit (`workspace.file_downloaded`) as the workspace HTML frame; iframe loads from Kaiju's page only (403 otherwise).",
        {
          "200": {
            description: "The sandboxed HTML document.",
            content: { "text/html": { schema: { type: "string" } } },
          },
        },
        {},
        [
          id,
          seq,
          { name: "path", in: "query", required: true, schema: { type: "string" } },
          {
            name: "team",
            in: "query",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
      ),
    },
    "/v1/projects/{id}/commits/from-proposal": {
      post: op(
        "commitProjectFromProposal",
        "Accept an agent's proposal: commit it (thread owner, editor+ now)",
        "KOBE-591 (PE4-PE6). The caller owns the thread, the proposal is in it and is for a file of this project, the conversation is still in the project and the caller may edit it now (team admins act as owners). Under the project row lock, when the head still has the proposal's base (or still has no such file), commits exactly the recorded content (never content from the request) as the head tree with that one file replaced or added; author the caller, with the proposal's thread and run; message = `message` or the proposal's summary. Idempotent on `proposal_id`. Audited `project.committed` with `source: proposal`. Not blocked by legal holds.",
        {
          "200": json(
            "CommitFromProposalResult",
            "`committed {seq, commit_id}` (also for a repeat).",
          ),
          "404": json(
            "Error",
            "`not_found` (project), `thread_not_found` (no such thread of the caller's), or `proposal_not_found`.",
          ),
          "409": {
            description:
              "`proposal_stale {head_seq}`: the file changed since the proposal; `proposal_not_allowed {reason}`: moved, detached (the shared folder is no longer attached to the conversation), no_edit_access, archived, not_a_project_proposal; `marked_folder_full {limit_bytes}`: the folders marked Attach to new conversations would hold too much together.",
            content: {
              "application/json": {
                schema: {
                  oneOf: [ref("ProposalStale"), ref("ProposalNotAllowed"), ref("MarkedFolderFull")],
                },
              },
            },
          },
          "413": json("Error", "`file_too_large`."),
          "422": json("Error", "`invalid_input`: a new file in a full project, or a bad name."),
          "503": json("Error", "`storage_unavailable`."),
          "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
        },
        { requestBody: body("CommitFromProposalBody") },
      ),
    },
    "/v1/projects/{id}/commits/{seq}/revert": {
      post: op(
        "revertProject",
        "Revert to a commit (editor+; a shared folder: owners and team admins)",
        "Writes a new commit whose tree is the tree at `seq` (history stays append-only). `head_seq` is the newest commit you saw: 409 `commit_conflict` when there is a newer one. Required where changes are saved directly. Audited `project.commit_reverted`.",
        commitAnswers,
        { requestBody: body("RevertProjectBody") },
        [id, seq],
      ),
    },
    "/v1/projects/{id}/commits/{seq}/restore": {
      post: op(
        "restoreProjectFile",
        "Restore one file from a commit (editor+)",
        "Writes a new commit in which `path` is as it was at `seq` (also a file deleted since); every other file stays. `base_sha256` is the file you see at `path` now (`null`: none): 409 `commit_conflict` when it is another one. Only where changes are saved directly: 409 `checkout_required` otherwise. 404 `not_found` when the commit has no such file. Audited `project.file_restored`.",
        commitAnswers,
        { requestBody: body("RestoreProjectFileBody") },
        [id, seq],
      ),
    },
    "/v1/projects/{id}/uploads": {
      post: op(
        "uploadForProjectSave",
        "Upload one file's content for a direct save (editor+)",
        "The raw bytes, `Content-Length` required. Nothing is in the project until `saveProjectFiles` names the upload; one no save uses is deleted after some hours and counts against the storage quota until then. Only the uploader's saves can use it.",
        {
          "201": json("ProjectUpload", "The upload, as a save names it."),
          "400": json("Error", "`invalid_request`: a bad path, or the bytes did not arrive whole."),
          "409": json("Error", "`checkout_required` (the project reviews changes) or `archived`."),
          "411": json("Error", "No `Content-Length`."),
          "413": json("Error", "`file_too_large` (the message names the limit and the file)."),
          "429": json("Error", "`rate_limited`."),
          "503": json("Error", "`storage_unavailable`."),
          "507": json(
            "ProjectQuotaError",
            "`quota_exceeded {limit: bytes|objects}`. Or an Error: `uploads_waiting`, the caller has 10 GiB or 5,000 uploads in the Workspace that are not saved.",
          ),
        },
        {
          requestBody: {
            required: true,
            content: {
              "application/octet-stream": { schema: { type: "string", format: "binary" } },
            },
          },
        },
        [
          id,
          {
            name: "path",
            in: "query",
            required: true,
            description: "The file's path in the project (a refusal names it).",
            schema: { type: "string" },
          },
        ],
      ),
    },
    "/v1/projects/{id}/save": {
      post: op(
        "saveProjectFiles",
        "Save changes directly, as one version (editor+)",
        "For shared folders and projects that save directly. Adds, replaces, moves and deletes files and adds empty folders: all of them in one version, or none. Every change to an existing file names the content it started from; if any file is another by now, nothing is saved and the 409 lists each with what is there now. Changes to different files never conflict. Audited `project.committed`, without names.",
        {
          "200": json("ProjectSaveResult", "`saved {seq, commit_id, files}` or `unchanged`."),
          "400": json("Error", "`invalid_request`, also when one file is changed twice."),
          "404": json("Error", "`not_found`, or `source_missing` (no such file in My files)."),
          "409": json(
            "ProjectSaveConflict",
            "`save_conflict {head_seq, conflicts}`. Or an Error: `checkout_required` (the project reviews changes), `archived`, `source_changed`, `upload_missing`, `marked_folder_full {limit_bytes}` (the folder attaches to new conversations, and those can hold no more together).",
          ),
          "413": json(
            "Error",
            "`file_too_large` (the message names the limit and the file), or `payload_too_large` (a body over 8 MiB).",
          ),
          "422": json(
            "Error",
            "`too_many_files` (1,000 in a shared folder, 500 in a project; the message names the file), or `invalid_input`: a path too long, or the name of a conflict copy.",
          ),
          "429": json("Error", "`rate_limited`."),
          "503": json("Error", "`storage_unavailable`, or `busy` (others kept saving)."),
          "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
        },
        { requestBody: body("ProjectSaveBody") },
      ),
    },
    "/v1/projects/{id}/add-from-my-files/preview": {
      post: op(
        "previewAddFromMyFiles",
        "What adding files of My files would do (editor+)",
        "KOBE-1206: how many files the named files and folders hold, the first hidden ones, the names that are taken in the shared folder or project (each with the version there and an unused name), and whether the originals may leave My files. Nothing is written. Members only: an agent is refused.",
        {
          "200": json("AddFromMyFilesPreview", "What would be added."),
          ...addRefusals,
          "409": json("Error", "`folder_gone`, `path_clash`, `checkout_required`, `archived`, ..."),
          "429": json("Error", "`rate_limited`: 600 previews per 10 minutes."),
        },
        { requestBody: body("AddFromMyFilesTarget") },
      ),
    },
    "/v1/projects/{id}/add-from-my-files": {
      post: op(
        "addFromMyFiles",
        "Copy or move files of My files here, as one version (editor+)",
        "KOBE-1206: for shared folders and projects that save directly. The server copies the bytes. All files become one version, or none. `choices` gives a taken name a new name or the version to overwrite; a name that is taken and not settled by a choice answers 409 `names_taken` with those files only. `files_sha256` is the preview's: if files were added or removed since, the answer is 409 `files_changed`. With `mode: move` the originals leave My files in the same transaction. Members only: an agent is refused. Audited `project.committed` (`source: my_files`) and, for a move, `workspace.file_deleted`, without names.",
        {
          "200": json("AddFromMyFilesResult", "`saved {seq, commit_id, added}` or `unchanged`."),
          ...addRefusals,
          "409": json(
            "NamesTaken",
            "`names_taken {taken}`. Or an Error: `files_changed` (not the files of `files_sha256`), `legal_hold` (a move), `folder_gone`, `path_clash`, `checkout_required`, `archived`, `marked_folder_full`.",
          ),
          "429": json("Error", "`rate_limited`: counted with the other saves."),
          "503": json("Error", "`storage_unavailable`, or `busy`."),
          "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
        },
        { requestBody: body("AddFromMyFilesBody") },
      ),
    },
    "/v1/projects/{id}/download": {
      get: op(
        "downloadProjectHead",
        "The project's current files as a zip (GV5)",
        "Readers may download (they can read every file).",
        { "200": { description: "A zip.", content: { "application/zip": {} } } },
      ),
    },
    "/v1/projects/from-folder/preview": {
      get: op(
        "previewFolderMove",
        "What promoting or sharing a My files folder would move (team admins, contributors)",
        "KOBE-1205: how many files of the caller's own folder would move, and the first hidden files and folders among them (`.env`, `.git/`). Nothing is written. Members only: an agent is refused.",
        {
          "200": json("FolderPreview", "The files that would move."),
          "400": json("Error", "`invalid_request`: path and kind (folder) only."),
          "403": json(
            "Error",
            "`forbidden`: not a team admin or contributor; `member_session_required`: an agent.",
          ),
          "422": json(
            "Error",
            "`invalid_input`: not a folder of My files, a file, an empty folder or too many files.",
          ),
          "429": json("Error", "`rate_limited`: 600 previews per 10 minutes."),
        },
        {},
        [
          { name: "path", in: "query", required: true, schema: { type: "string" } },
          { name: "kind", in: "query", required: false, schema: { const: "folder" } },
        ],
      ),
    },
    "/v1/projects/from-folder": {
      post: op(
        "promoteFolderToProject",
        "Promote a My files folder to a project, or share it as a shared folder (team admins, contributors)",
        'KOBE-586 (PF3): the caller\'s own folder (never `uploads/`, `projects/` or an internal path) becomes a project they own; its files, sub-folders kept as paths, are the first commit "Imported from My files/<path>" (blobs copied server-side, hash-verified). Only once the project and the commit exist is the folder deleted from My files (as the Files panel\'s Delete), then the project mounts for the caller. Any refusal leaves My files and the projects unchanged. Audited `project.created`, `project.committed`, `workspace.file_deleted`. With `kind: folder` (KOBE-1205, Share with workspace) it becomes a shared folder: every member of the workspace can read it, admins and contributors can change it, its first version is "Shared from My files". Members only: an agent is refused.',
        {
          "201": json("Project", "The new project or shared folder."),
          "400": json(
            "Error",
            "`invalid_request`: path, name (1-100), the preview's files_sha256 and kind (folder) only.",
          ),
          "403": json(
            "Error",
            "`forbidden`: not a team admin or contributor; `member_session_required`: an agent.",
          ),
          "409": json(
            "Error",
            "`legal_hold`, `files_changed` (not the files of `files_sha256`), or `slug_taken`.",
          ),
          "413": json("Error", "`file_too_large` (the message names the file)."),
          "422": json(
            "Error",
            "`invalid_input`: not a folder of My files, a file, an empty folder, more than 500 files (1,000 for a shared folder), a bad name or a `.conflict-` copy.",
          ),
          "503": json("Error", "`storage_unavailable`, or `busy` (the folder kept changing)."),
          "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
        },
        { requestBody: body("PromoteFolderBody") },
        [],
      ),
    },
    "/v1/projects/{id}/copy-to-folder": {
      post: op(
        "copyProjectToFolder",
        "Copy a project's files to a new shared folder (team admins, contributors)",
        "KOBE-1205: the project's current files, as last committed (never a working copy), become the first version of a new shared folder the caller owns. The project, its conversations and its history stay as they were. Members only: an agent is refused. Audited `project.created` with `sourceProjectId`, and `project.committed`.",
        {
          "201": json("Project", "The new shared folder."),
          "400": json("Error", "`invalid_request`: name (1-100) only."),
          "403": json(
            "Error",
            "`forbidden`: not a team admin or contributor; `member_session_required`: an agent.",
          ),
          "409": json("Error", "`project_is_repo`, or `slug_taken`."),
          "413": json("Error", "`file_too_large` (the message names the file)."),
          "422": json(
            "Error",
            "`invalid_input`: a shared folder already, a project without files, or a path too long under the new name.",
          ),
          "429": json("Error", "`rate_limited`: 20 copies in 10 minutes."),
          "503": json("Error", "`storage_unavailable`, or `busy`."),
          "507": json("ProjectQuotaError", "`quota_exceeded {limit: bytes|objects}`."),
        },
        { requestBody: body("CopyProjectBody") },
      ),
    },
    "/v1/me/checkouts": {
      get: op(
        "listMyCheckouts",
        "The caller's checkouts in the active workspace",
        "Empty list when none.",
        { "200": json("MyCheckouts", "The checkouts.") },
        {},
        [],
      ),
    },
    "/v1/team/storage": {
      get: op(
        "getTeamStorage",
        "Workspace storage (team admins)",
        "Bytes and objects in use, the limits in force, the history and mount settings, and figures per scratchspace and per project (live and history).",
        { "200": json("TeamStorage", "The storage view.") },
        {},
        [],
      ),
      put: op(
        "updateTeamStorage",
        "Change history retention, the mount cap or the object budget (team admins)",
        "Any subset of `history_keep`, `max_mounted_per_member`, `max_objects` (null = the site default). Audited `project.storage_settings_changed`.",
        {
          "200": json("TeamStorage", "The storage view after the change."),
          "400": json("Error", "`invalid_request`."),
        },
        { requestBody: body("TeamStorageSettings") },
        [],
      ),
    },
  };
}

const teamStorageSchema = z.strictObject({
  used_bytes: z.number().int(),
  used_objects: z.number().int(),
  quota_bytes: z.number().int().nullable(),
  max_objects: z.number().int().nullable(),
  default_quota_bytes: z.number().int(),
  default_max_objects: z.number().int(),
  live_bytes: z.number().int(),
  history_bytes: z.number().int(),
  live_objects: z.number().int(),
  history_objects: z.number().int(),
  waiting_upload_bytes: z.number().int(),
  waiting_upload_objects: z.number().int(),
  history_keep: z.unknown(),
  history_max_commits: z.number().int(),
  max_mounted_per_member: z.number().int(),
  scratchspaces: z.array(
    z.strictObject({
      user_id: z.uuid(),
      live_bytes: z.number().int(),
      live_files: z.number().int(),
      objects: z.number().int(),
    }),
  ),
  projects: z.array(
    z.strictObject({
      project_id: z.uuid(),
      slug: z.string(),
      name: z.string(),
      commits: z.number().int(),
      live_bytes: z.number().int(),
      history_bytes: z.number().int(),
      live_objects: z.number().int(),
      history_objects: z.number().int(),
    }),
  ),
});

export function projectCommitsOpenApiSchemas(): Record<string, JsonSchema> {
  return {
    ProjectCheckout: schema(projectCheckoutSchema),
    ProjectCheckoutWithDiff: schema(
      projectCheckoutSchema.extend({ diff: z.array(projectDiffEntrySchema) }),
    ),
    ProjectCheckouts: schema(projectCheckoutsResponseSchema),
    MyCheckouts: schema(z.strictObject({ checkouts: z.array(projectCheckoutSchema) })),
    UpdateCheckoutResult: schema(updateCheckoutResponseSchema),
    CommitProjectBody: schema(commitProjectRequestSchema, "input"),
    CommitProjectResult: schema(commitProjectResponseSchema),
    CommitConflict: schema(commitConflictErrorSchema),
    ProjectQuotaError: schema(projectQuotaErrorSchema),
    ProjectHistory: schema(projectHistoryResponseSchema),
    ProjectCommitDetail: schema(projectCommitDetailSchema),
    MarkedFolderFull: schema(markedFolderFullErrorSchema, "output"),
    RevertProjectBody: schema(revertProjectRequestSchema, "input"),
    RestoreProjectFileBody: schema(restoreProjectFileRequestSchema, "input"),
    ProjectUpload: schema(projectUploadSchema),
    AddFromMyFilesTarget: schema(addFromMyFilesTargetSchema, "input"),
    AddFromMyFilesPreview: schema(addFromMyFilesPreviewSchema),
    AddFromMyFilesBody: schema(addFromMyFilesRequestSchema, "input"),
    AddFromMyFilesResult: schema(addFromMyFilesResponseSchema),
    NamesTaken: schema(namesTakenSchema),
    ProjectSaveBody: schema(projectSaveRequestSchema, "input"),
    ProjectSaveResult: schema(projectSaveResponseSchema),
    ProjectSaveConflict: schema(projectSaveConflictSchema),
    CommitFromProposalBody: schema(commitFromProposalRequestSchema, "input"),
    CommitFromProposalResult: schema(commitFromProposalResponseSchema),
    ProposalStale: schema(proposalStaleErrorSchema),
    ProposalNotAllowed: schema(proposalNotAllowedErrorSchema),
    CopyProjectBody: schema(copyProjectRequestSchema, "input"),
    FolderPreview: schema(folderPreviewSchema),
    PromoteFolderBody: schema(promoteFolderRequestSchema, "input"),
    Project: schema(projectSchema),
    TeamStorage: schema(teamStorageSchema),
    TeamStorageSettings: schema(storageSettingsSchema, "input"),
  };
}
