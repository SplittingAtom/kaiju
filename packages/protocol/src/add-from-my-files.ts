import { z } from "zod";
import { projectSaveResponseSchema } from "./project-saves.js";
import { sha256HexSchema, workspacePathIssue, workspacePathSchema } from "./workspace-paths.js";

/**
 * Files from My files into a shared folder, or a project that saves directly (KOBE-1206, Shared
 * Folders UI7): one drop is one version. The server copies the bytes; they never pass through the
 * browser.
 *
 * 1. `POST /v1/projects/:id/add-from-my-files/preview` with {@link addFromMyFilesTargetSchema}: what
 *    the drop holds and which names are taken. Changes nothing.
 * 2. `POST /v1/projects/:id/add-from-my-files` with {@link addFromMyFilesRequestSchema}: `choices`
 *    says for each taken name what to do. If a name is taken that no choice settles (somebody was
 *    faster, or changed the file to overwrite), nothing is saved and the answer is 409
 *    {@link namesTakenSchema} with those files only.
 *
 * Names count as taken also when they differ from a file there only in capitals or in how an accent
 * is encoded: such files are hard to tell apart. Folders are matched the same way.
 */

/** Files and folders one request can name. */
export const ADD_SOURCES_MAX = 100;
/** Files one drop can hold: a whole shared folder's. */
export const ADD_FILES_MAX = 1000;

const path = workspacePathSchema;

/** A name for a file, in the folder it goes to. */
export const addedFileNameSchema = z
  .string()
  .refine((name) => !name.includes("/") && workspacePathIssue(name) === undefined, "not a name");

export const addFromMyFilesTargetSchema = z.strictObject({
  /** Files and folders of the caller's own My files. */
  paths: z.array(path).min(1).max(ADD_SOURCES_MAX),
  /** The folder inside it they go to; absent: its top level. */
  folder: path.optional(),
});
export type AddFromMyFilesTarget = z.infer<typeof addFromMyFilesTargetSchema>;

export const addChoiceSchema = z.union([
  z.strictObject({ source: path, name: addedFileNameSchema }),
  /** The version of the file there the member agreed to overwrite; it stays in the history. */
  z.strictObject({ source: path, overwrite_sha256: sha256HexSchema }),
]);
export type AddChoice = z.infer<typeof addChoiceSchema>;

export const addFromMyFilesRequestSchema = addFromMyFilesTargetSchema.extend({
  /** `move`: the originals leave My files in the same step as the version is saved. */
  mode: z.enum(["copy", "move"]),
  /**
   * The preview's: the files the member was told of. If the drop holds other files by now, nothing is
   * saved and the answer is 409 `files_changed`. New contents of those files go along.
   */
  files_sha256: sha256HexSchema,
  choices: z.array(addChoiceSchema).max(ADD_FILES_MAX).default([]),
});
export type AddFromMyFilesRequest = z.infer<typeof addFromMyFilesRequestSchema>;

export const takenNameSchema = z.strictObject({
  /** The file in My files. */
  source: path,
  /** The taken path in the folder or project. */
  path,
  /** An unused name for it there. */
  suggestion: addedFileNameSchema,
  /** The version there now. Absent: a folder has the name, or another file of the drop. */
  current_sha256: sha256HexSchema.optional(),
});
export type TakenName = z.infer<typeof takenNameSchema>;

export const addFromMyFilesPreviewSchema = z.strictObject({
  files: z.int().positive(),
  /** Names those files (a hash of their paths in My files), for the request that adds them. */
  files_sha256: sha256HexSchema,
  /** The first hidden files and folders (`.env`, `.git/`). */
  hidden: z.array(z.string()),
  hidden_count: z.int().nonnegative(),
  taken: z.array(takenNameSchema),
  /** False while a legal hold keeps the originals. */
  may_move: z.boolean(),
});
export type AddFromMyFilesPreview = z.infer<typeof addFromMyFilesPreviewSchema>;

/** `added`: where each file is now, also the ones that were there already with the same content. */
const added = z.array(z.strictObject({ source: path, path }));
export const addFromMyFilesResponseSchema = z.discriminatedUnion("status", [
  projectSaveResponseSchema.options[0].omit({ files: true }).extend({ added }),
  /** Every file was there already. A move has removed the originals. */
  projectSaveResponseSchema.options[1].extend({ added }),
]);
export type AddFromMyFilesResponse = z.infer<typeof addFromMyFilesResponseSchema>;

export const namesTakenSchema = z.strictObject({
  code: z.literal("names_taken"),
  message: z.string(),
  taken: z.array(takenNameSchema).min(1),
});
