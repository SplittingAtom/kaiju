import { z } from "zod";
import { PLAIN_TEXT_MESSAGE, isPlainText } from "./plain-text.js";
import { timestampSchema, uuidSchema } from "./common.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * Saving directly (KOBE-1202, Shared Folders SV1 and SV2): a shared folder, or a project in direct
 * mode, takes changes without a checkout. One request is one version, whatever it holds:
 *
 * 1. `POST /v1/projects/:id/uploads?path=` once per new content: the raw bytes, `Content-Length`
 *    required. Answers {@link projectUploadSchema}. Nothing is in the project yet; an upload no save
 *    uses is deleted after some hours, and counts against the storage quota until then.
 * 2. `POST /v1/projects/:id/save` with {@link projectSaveRequestSchema}.
 *
 * Every change to an existing file names the version it started from (`base_sha256`, as the file list
 * and every save answer give it). If any is no longer current, nothing is saved and the answer is
 * 409 {@link projectSaveConflictSchema} with what is there now. Different files never conflict. To
 * replace anyway, send the save again with the `current.sha256` the refusal gave; to keep both, save
 * under another name. The uploads stay usable for that.
 */

/** Changes in one save: a whole shared folder's files. */
export const PROJECT_SAVE_CHANGES_MAX = 1000;

const path = workspacePathSchema;
/** The content the caller last saw at a path; null: the caller believes nothing is there. */
const base = sha256HexSchema.nullable();

export const projectUploadSchema = z.strictObject({
  upload_id: uuidSchema,
  sha256: sha256HexSchema,
  size_bytes: z.number().int().nonnegative(),
});
export type ProjectUpload = z.infer<typeof projectUploadSchema>;

/** Where a saved file's bytes come from. */
export const projectSaveContentSchema = z.discriminatedUnion("from", [
  /** The caller's own upload to this project, exactly as it was answered. */
  projectUploadSchema.extend({ from: z.literal("upload") }),
  /**
   * The caller's own file in My files, copied by the server. With `sha256`, only that content: 409
   * `source_changed` when the file is different by now.
   */
  z.strictObject({
    from: z.literal("workspace_file"),
    path,
    sha256: sha256HexSchema.optional(),
  }),
]);
export type ProjectSaveContent = z.infer<typeof projectSaveContentSchema>;

export const projectSaveChangeSchema = z.discriminatedUnion("op", [
  /** Adds (`base_sha256` null) or replaces a file. */
  z.strictObject({
    op: z.literal("put"),
    path,
    base_sha256: base,
    content: projectSaveContentSchema,
  }),
  /**
   * Renames or moves a file. `replaces_sha256`: the version of the file at `to` it replaces (absent:
   * nothing may be there). A folder is moved by moving its files, in one save.
   */
  z.strictObject({
    op: z.literal("move"),
    path,
    base_sha256: sha256HexSchema,
    to: path,
    replaces_sha256: sha256HexSchema.optional(),
  }),
  z.strictObject({ op: z.literal("delete"), path, base_sha256: sha256HexSchema }),
  /** An empty folder, kept by a placeholder file as in My files. */
  z.strictObject({ op: z.literal("new_folder"), path }),
]);
export type ProjectSaveChange = z.infer<typeof projectSaveChangeSchema>;

export const projectSaveRequestSchema = z.strictObject({
  changes: z.array(projectSaveChangeSchema).min(1).max(PROJECT_SAVE_CHANGES_MAX),
  /** The version's message; absent: the server writes one ("Update plan.md"). */
  message: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isPlainText, { message: PLAIN_TEXT_MESSAGE })
    .optional(),
});
export type ProjectSaveRequest = z.infer<typeof projectSaveRequestSchema>;

/** `unchanged`: the project already is as the save would make it (a repeated save, for example). */
export const projectSaveResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("saved"),
    seq: z.number().int().positive(),
    commit_id: uuidSchema,
    /** Files this save wrote, with the version to name in the next one. */
    files: z.array(
      z.strictObject({
        path,
        sha256: sha256HexSchema,
        size_bytes: z.number().int().nonnegative(),
      }),
    ),
  }),
  z.strictObject({ status: z.literal("unchanged") }),
]);
export type ProjectSaveResponse = z.infer<typeof projectSaveResponseSchema>;

export const PROJECT_SAVE_CONFLICT_REASONS = [
  "changed", // the file has another content now (`current`)
  "deleted", // the file is gone; `moved_to` when it was renamed
  "name_taken", // a file is there already (`current`), or a folder of that name for a new folder
  "path_clash", // a file where the path needs a folder, or a folder where it needs a file (`clash`)
] as const;

/** The file at a path now, and who put it there. */
export const projectSaveCurrentSchema = z.strictObject({
  file_id: uuidSchema,
  sha256: sha256HexSchema,
  size_bytes: z.number().int().nonnegative(),
  mime_type: z.string(),
  changed_by: uuidSchema,
  changed_at: timestampSchema,
});

export const projectSaveConflictItemSchema = z.strictObject({
  path,
  reason: z.enum(PROJECT_SAVE_CONFLICT_REASONS),
  current: projectSaveCurrentSchema.optional(),
  moved_to: path.optional(),
  clash: path.optional(),
});
export type ProjectSaveConflictItem = z.infer<typeof projectSaveConflictItemSchema>;

/**
 * 409: nothing was saved. Every file in the way is listed. `head_seq` is the version the answer was
 * read from: `GET .../commits/:seq/files/<path>` reads the current content for a comparison.
 */
export const projectSaveConflictSchema = z.strictObject({
  code: z.literal("save_conflict"),
  message: z.string(),
  head_seq: z.number().int().nonnegative(),
  conflicts: z.array(projectSaveConflictItemSchema).min(1),
});
export type ProjectSaveConflict = z.infer<typeof projectSaveConflictSchema>;
