import { z } from "zod";
import { idSchema, timestampSchema } from "./common.js";
import {
  UPLOAD_DEFAULT_MAX_FILE_BYTES,
  uploadFileNameSchema,
  uploadResponseSchema,
} from "./uploads.js";
import { sha256HexSchema, workspaceOriginSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * Files contract (KOBE-147 = 54a of KOBE-54; notes in docs/ledger/KOBE-147.md). Additive: an agent
 * without {@link CAPABILITY_FILES} never registers `share_file`, and no existing shape changes
 * (the `file.shared` event only gains the optional `description`).
 *
 * Two features, one `files` table (KOBE-142: kind `upload` | `shared`):
 * - the workspace file browser (REST, below) over the synced workspace and, for unsynced files,
 *   the live sandbox;
 * - `share_file`: the model hands a workspace file to the user as a download card.
 *
 * Push-then-share (normative). The server only has what the sandbox pushed through workspace sync
 * (sandbox-wire/workspace-sync.ts); it never reads the sandbox's disk for a share. Sequence:
 *  1. `share_file` runs through kaiju-policy `policy.check` like any tool (`primary_arg` `/path`).
 *  2. kaiju-tools sends `{op:"file.share"}` on fd 4 (`KAIJU_TOOLS_FD`, artifacts.ts).
 *  3. The agent normalizes `input.path` to a workspace path (strip `/workspace/`), refuses paths
 *     outside the workspace, in `.kaiju/`, or not a regular file, then **pushes that path**: hash,
 *     blob upload and workspace `commit` (a no-op commit is fine when the server already has the
 *     same hash). It waits for the result and keeps the applied entry (`rev`, `sha256`, `size`).
 *     A rejected or conflicting commit fails the tool with `not_synced`.
 *  4. The agent sends the `file.share` frame (frames.ts) with `workspace = {path, rev, sha256,
 *     size}` of that entry and waits for `file.share_result`.
 *  5. The server checks: capability announced; run active and leased; the allowed input for
 *     `tool_call_id` equals `input` (canonicalJson hash, as artifacts); the path's live row has
 *     exactly that `rev` and `sha256` (else `not_synced`: the file changed or was not pushed);
 *     size <= {@link FILE_SHARE_MAX_BYTES} (`too_large`); quota. It copies the blob into a new
 *     `files` row (kind `shared`, scan per config), emits `file.shared`, and answers. Idempotent
 *     on `(team_id, tool_call_id)`: a repeat returns the first result.
 *  6. The answer is the tool result. Later edits of the workspace file do not change the share.
 */

/** `hello.capabilities` entry of an agent that registers `share_file` and sends `file.share`. */
export const CAPABILITY_FILES = "files";

/** Largest file `share_file` accepts: the same as the default upload limit. */
export const FILE_SHARE_MAX_BYTES = UPLOAD_DEFAULT_MAX_FILE_BYTES;
export const FILE_SHARE_DESCRIPTION_MAX = 500;
export const FILE_SHARE_PATH_MAX = 1024;

// ----------------------------------------------------------------------------- REST: file browser

/** Areas of `/workspace`: the agent's own, and the two server-owned (read-only to the agent). */
export const WORKSPACE_AREAS = ["workspace", "uploads", "projects"] as const;
export const workspaceAreaSchema = z.enum(WORKSPACE_AREAS);
export type WorkspaceArea = z.infer<typeof workspaceAreaSchema>;

/** A folder path relative to `/workspace`; `""` is the root. */
const dirPath = z.union([z.literal(""), workspacePathSchema]);

/**
 * One row of the browser. `source`: `synced` = the server's workspace copy; `live` = only on the
 * running sandbox's disk, not pushed yet (listed when the sandbox is up; download goes through the
 * sandbox). `owner` is who may write it: `server` areas (uploads, projects) are read-only to the
 * agent. `size_bytes` is null for directories.
 */
export const workspaceFileEntrySchema = z
  .strictObject({
    name: z.string().min(1).max(255),
    path: workspacePathSchema,
    type: z.enum(["file", "dir"]),
    size_bytes: z.number().int().nonnegative().nullable(),
    mtime: timestampSchema,
    source: z.enum(["synced", "live"]),
    owner: workspaceOriginSchema,
    area: workspaceAreaSchema,
    sha256: sha256HexSchema.optional(),
    mime_type: z.string().min(1).max(255).optional(),
  })
  .refine((e) => (e.type === "dir") === (e.size_bytes === null), {
    message: "size_bytes is null exactly for directories",
    path: ["size_bytes"],
  });
export type WorkspaceFileEntry = z.infer<typeof workspaceFileEntrySchema>;

/** Opaque paging cursor: clients echo it back and never build or parse it. */
export const WORKSPACE_LIST_CURSOR_MAX = 1024;
export const workspaceListCursorSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_LIST_CURSOR_MAX)
  .regex(/^[A-Za-z0-9_-]+$/, "cursor is base64url");

/** `GET /v1/threads/{id}/workspace/files?path=` (path absent = root) -> {@link workspaceListResponseSchema}. */
export const workspaceListQuerySchema = z.strictObject({
  path: dirPath.optional(),
  /** `next_cursor` of the previous page; absent = first page (KOBE-184). */
  cursor: workspaceListCursorSchema.optional(),
});
export const workspaceListResponseSchema = z.strictObject({
  path: dirPath,
  entries: z.array(workspaceFileEntrySchema),
  /**
   * Present exactly when more entries follow: pass it as `cursor` (same `path`) for the next page.
   * Order is stable (folders first, then name) and the cursor is a position, so entries added or
   * removed between pages never repeat or skip an unchanged entry. Absent from old servers.
   */
  next_cursor: workspaceListCursorSchema.optional(),
});
export type WorkspaceListResponse = z.infer<typeof workspaceListResponseSchema>;

/** Most files one `GET /v1/workspace/files/search` answers (KOBE-223). */
export const WORKSPACE_SEARCH_MAX_RESULTS = 50;
export const WORKSPACE_SEARCH_QUERY_MAX = 100;

/**
 * `GET /v1/workspace/files/search?q=&limit=` (KOBE-223, the composer's `@` picker): the caller's
 * own synced files whose path contains `q` (case-insensitive; absent = every file), files only,
 * those whose name starts with `q` first, then newest first. Files whose path cannot be mentioned
 * (`mentionPathIssue`: invisible or format characters) are left out. The scan is bounded (a
 * workspace past the bound may miss files) and rate-limited per member (429 `rate_limited`). `limit` defaults to and is capped at
 * {@link WORKSPACE_SEARCH_MAX_RESULTS}. Answers {@link workspaceSearchResponseSchema}.
 */
export const workspaceSearchQuerySchema = z.strictObject({
  q: z
    .string()
    .max(WORKSPACE_SEARCH_QUERY_MAX)
    // eslint-disable-next-line no-control-regex
    .refine((s) => !/[\u0000-\u001f\u007f]/u.test(s), "control character")
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/u)
    .transform(Number)
    .pipe(z.number().int().min(1).max(WORKSPACE_SEARCH_MAX_RESULTS))
    .optional(),
});

export const workspaceSearchResponseSchema = z.strictObject({
  entries: z.array(workspaceFileEntrySchema).max(WORKSPACE_SEARCH_MAX_RESULTS),
});
export type WorkspaceSearchResponse = z.infer<typeof workspaceSearchResponseSchema>;

/**
 * `GET .../workspace/file?path=`: the bytes, `Content-Disposition: attachment`,
 * `X-Content-Type-Options: nosniff`, never inline.
 */
export const workspaceDownloadQuerySchema = z.strictObject({ path: workspacePathSchema });

/**
 * `POST .../workspace/files` (multipart/form-data): text field `path` = target folder (absent =
 * root), then one file part (name per `uploadFileNameSchema`). 201 body: the new
 * {@link workspaceFileEntrySchema}. Writes land in the synced copy; the agent receives them on its
 * next sync. Server-owned areas (`uploads/`, `projects/`) are refused (`read_only`), except the
 * rail drop (KOBE-199, `isMemberDropPath`): `path` exactly `uploads`, a file directly in it
 * (a name shaped like a thread's folder is `invalid_path`), which the member may also delete. A
 * drop never fails on a clash: the server stores it as `name (1).ext` and so on, and the 201 body
 * has the final path. Drops take this browser-upload path, which is not virus-scanned or
 * MIME-sniffed (only `POST /v1/uploads` attachments are), so `uploads/` is no longer all scanned.
 */
export const workspaceUploadFieldsSchema = z.strictObject({ path: dirPath.optional() });

/** `DELETE .../workspace/files?path=` -> 204. Files and directories; never the root. */
export const workspaceDeleteQuerySchema = z.strictObject({ path: workspacePathSchema });

/**
 * `POST .../workspace/files/move` (KOBE-304) with {@link workspaceMoveRequestSchema}: moves or
 * renames one file or folder of the caller's own workspace to the full path `to` (a folder moves
 * with everything in it). The server decides: both paths follow the workspace path rules, `to`
 * also the mention rules (`mentionPathIssue`: no invisible, format or shell characters), neither
 * is agent-internal (`.kaiju/`) nor read-only (project mounts, thread uploads; a member's drop in
 * `uploads/` may move, and a file may move into `uploads/` as a drop), `to` is not `from` nor
 * inside it, and nothing exists at `to` or in its way (`already_exists`: never overwritten).
 * 200 body: {@link workspaceMoveResponseSchema}. Rate-limited per member (429 `rate_limited`).
 * The synced copy moves at once (one transaction); the sandbox follows on its next sync.
 */
export const workspaceMoveRequestSchema = z.strictObject({
  from: workspacePathSchema,
  to: workspacePathSchema,
});
export type WorkspaceMoveRequest = z.infer<typeof workspaceMoveRequestSchema>;

export const workspaceMoveResponseSchema = z.strictObject({
  from: workspacePathSchema,
  to: workspacePathSchema,
  type: z.enum(["file", "dir"]),
  /** Files moved (a folder's, or 1). */
  files: z.number().int().positive(),
});
export type WorkspaceMoveResponse = z.infer<typeof workspaceMoveResponseSchema>;

/**
 * The empty file that keeps a new folder (KOBE-1133): workspace folders exist only through their
 * files (the manifest lists files), so New folder writes this zero-byte file inside the folder. It
 * is an ordinary file: listed, synced to the sandbox, deletable; the folder goes with its last file.
 */
export const WORKSPACE_FOLDER_PLACEHOLDER = ".keep";

/**
 * `POST .../workspace/files/folder` (KOBE-1133) with {@link workspaceFolderCreateRequestSchema}:
 * creates the empty folder `name` in the folder `path` (absent = root) of the caller's own
 * workspace, kept by {@link WORKSPACE_FOLDER_PLACEHOLDER}. The same rules as a browser upload of a
 * file of that name: `name` per `uploadFileNameSchema`, the whole path per the workspace path
 * rules (`invalid_path`), never agent-internal (`invalid_path`), never read-only (project mounts,
 * thread uploads and the member's drop folder, which takes files only; a checked-out project's
 * folder may), and never where a file or folder already is or a file is in the way
 * (`already_exists`). Shares the upload limit (429). Audited as `workspace.folder_created`.
 * 201 body: {@link workspaceFolderCreateResponseSchema}.
 */
export const workspaceFolderCreateRequestSchema = z.strictObject({
  path: dirPath.optional(),
  name: uploadFileNameSchema,
});
export type WorkspaceFolderCreateRequest = z.infer<typeof workspaceFolderCreateRequestSchema>;

/** The new folder's full path. */
export const workspaceFolderCreateResponseSchema = z.strictObject({ path: workspacePathSchema });
export type WorkspaceFolderCreateResponse = z.infer<typeof workspaceFolderCreateResponseSchema>;

/** Most files one move takes (a bigger folder moves in parts: its subfolders first). */
export const WORKSPACE_MOVE_MAX_FILES = 10_000;

export const WORKSPACE_FILE_ERROR_CODES = [
  "not_found",
  "invalid_path",
  "read_only",
  /** A delete refused because a legal hold covers the workspace (KOBE-184; was `read_only`). */
  "legal_hold",
  "already_exists",
  "file_too_large",
  "quota_exceeded",
  "sandbox_unavailable",
  /** A save based on a version the file no longer has (KOBE-462, file-editor.ts). */
  "version_conflict",
  /**
   * The file exists but its saved copy is missing from object storage (KOBE-475): 503 until the
   * member's sandbox uploads it again at its next sync. Not `not_found`: the file is still there.
   */
  "content_missing",
] as const;
export const workspaceFileErrorSchema = z.strictObject({
  code: z.enum(WORKSPACE_FILE_ERROR_CODES),
  message: z.string().max(2000),
});
export type WorkspaceFileError = z.infer<typeof workspaceFileErrorSchema>;

// ----------------------------------------------------------------------------- share_file tool

/** Model-facing input. `path` is absolute (`/workspace/...`) or relative to `/workspace`. */
export const shareFileInputSchema = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(FILE_SHARE_PATH_MAX)
    // eslint-disable-next-line no-control-regex
    .refine((p) => !/[\u0000-\u001f\u007f]/u.test(p), "control character in path")
    .refine((p) => !p.split("/").includes(".."), "path traversal"),
  /** Download name; default = the file's name. */
  name: uploadFileNameSchema.optional(),
  description: z.string().min(1).max(FILE_SHARE_DESCRIPTION_MAX).optional(),
});
export type ShareFileInput = z.infer<typeof shareFileInputSchema>;

/**
 * Evidence of the push (step 3): the workspace entry the agent just committed. The server shares
 * only if the live row matches `rev` and `sha256`.
 */
export const shareFileWorkspaceRefSchema = z.strictObject({
  path: workspacePathSchema,
  rev: z.number().int().positive(),
  sha256: sha256HexSchema,
  size: z.number().int().nonnegative(),
});
export type ShareFileWorkspaceRef = z.infer<typeof shareFileWorkspaceRefSchema>;

/** The `files` record of a shared file: an upload's response plus its content hash. */
export const sharedFileSchema = uploadResponseSchema.extend({ sha256: sha256HexSchema });
export type SharedFile = z.infer<typeof sharedFileSchema>;

/** Success fields shared by the `file.share_result` frame and the kaiju-tools response (flat). */
export const fileShareOkFields = { ok: z.literal(true), ...sharedFileSchema.shape } as const;

/** Server answer codes; open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const FILE_SHARE_ERROR_CODES = [
  "not_allowed",
  "not_synced", // not pushed, changed since the push, or the push was rejected
  "not_found",
  "invalid_input",
  "too_large",
  "quota_exceeded",
  "scan_rejected",
  "storage_failed",
] as const;

/** `{ tool, input }` pair, as `artifactCallShape`. */
export const fileShareCallShape = {
  tool: z.literal("share_file"),
  input: shareFileInputSchema,
} as const;

/** kaiju-tools request (fd 4) for `share_file`; member of `kaijuToolsRequestSchema`. */
export const fileShareToolsRequestSchema = z.strictObject({
  id: idSchema,
  op: z.literal("file.share"),
  tool_call_id: idSchema,
  ...fileShareCallShape,
});
