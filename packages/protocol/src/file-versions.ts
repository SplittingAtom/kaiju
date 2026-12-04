import { z } from "zod";
import { timestampSchema, uuidSchema } from "./common.js";
import { FILE_EDIT_SUMMARY_MAX } from "./file-editor.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * Versions of workspace files (KOBE-877, html-iteration spec HI4/HI6). A version is recorded for
 * each reviewed change of a text file of the member's own workspace: a save in the editor
 * (`member_save`), a committed proposal (`proposal_commit`), a restore (`restore`), and, when the
 * content a reviewed change replaces is not already the newest version, that content first
 * (`before_review`: the agent's last direct write before the review). Text files of at most
 * {@link FILE_VERSION_MAX_BYTES}. History is never rewritten: Restore writes a new version.
 *
 * Routes (the caller's own workspace, `team.chat`; the owner from the session):
 * - `GET /v1/workspace/file-versions?path=`: the file's versions, newest first;
 * - `GET /v1/workspace/file-versions/{id}`: one version's content (an attachment, as a download);
 * - `GET /v1/workspace/version-frame?version=&team=`: an HTML version in the sandboxed frame;
 * - `POST /v1/workspace/file-versions/{id}/restore` {@link fileVersionRestoreBodySchema}: writes
 *   the version's content as the file's new content (origin `restore`).
 */

export const FILE_VERSION_ORIGINS = [
  "before_review",
  "member_save",
  "proposal_commit",
  "restore",
] as const;
export type FileVersionOrigin = (typeof FILE_VERSION_ORIGINS)[number];

/** Largest file that keeps versions: the editor's text limit (1 MB). */
export const FILE_VERSION_MAX_BYTES = 1024 * 1024;

/** Most versions one listing answers (retention keeps at most 1000 per file by count). */
export const FILE_VERSIONS_LIST_MAX = 1000;

export const fileVersionsQuerySchema = z.strictObject({ path: workspacePathSchema });

export const fileVersionSchema = z.strictObject({
  id: uuidSchema,
  /** 1, 2, ... per file. */
  version: z.number().int().positive(),
  origin: z.enum(FILE_VERSION_ORIGINS),
  created_at: timestampSchema,
  sha256: sha256HexSchema,
  size_bytes: z.number().int().nonnegative(),
  /** Bytes more (or fewer) than the version before it; null for the first version. */
  size_change: z.number().int().nullable(),
  /** A committed proposal's summary; null otherwise. */
  summary: z.string().max(FILE_EDIT_SUMMARY_MAX).nullable(),
  /** The conversation of a committed proposal, while its run exists; null otherwise. */
  thread_id: uuidSchema.nullable(),
  /** The run of a committed proposal, while it exists; null otherwise. */
  run_id: uuidSchema.nullable(),
});
export type FileVersion = z.infer<typeof fileVersionSchema>;

export const fileVersionsResponseSchema = z.strictObject({
  path: workspacePathSchema,
  /** Newest first. */
  versions: z.array(fileVersionSchema).max(FILE_VERSIONS_LIST_MAX),
});
export type FileVersionsResponse = z.infer<typeof fileVersionsResponseSchema>;

/**
 * Restore: `base_sha256` is the version of the file the member has open (as the save's); absent
 * when the file no longer exists (Restore then creates it again). 409 as the save on a conflict.
 */
export const fileVersionRestoreBodySchema = z.strictObject({
  base_sha256: sha256HexSchema.optional(),
});
export type FileVersionRestoreBody = z.infer<typeof fileVersionRestoreBodySchema>;

/** `GET /v1/workspace/version-frame`: strict; the team is required (a frame sends no header). */
export const fileVersionFrameQuerySchema = z.strictObject({
  version: uuidSchema,
  team: uuidSchema,
});
