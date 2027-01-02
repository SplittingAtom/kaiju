import { z } from "zod";

/**
 * What changed in a shared folder since the member last opened it (KOBE-1207, Shared Folders UI8).
 * Only ever the caller's own marks: no answer says when anybody opened a folder.
 */
export const FOLDER_FILE_MARKS = ["new", "updated"] as const;
export type FolderFileMark = (typeof FOLDER_FILE_MARKS)[number];

/** `GET /v1/projects/:id/changes` and `POST /v1/projects/:id/opened`. */
export const folderChangesResponseSchema = z.strictObject({
  files: z.array(
    z.strictObject({
      /** Inside the folder. */
      path: z.string().min(1).max(1024),
      mark: z.enum(FOLDER_FILE_MARKS),
    }),
  ),
});
export type FolderChangesResponse = z.infer<typeof folderChangesResponseSchema>;

/** `changed_files` of a folder in the list. */
export const folderChangeCountsSchema = z.strictObject({
  new: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
});
export type FolderChangeCounts = z.infer<typeof folderChangeCountsSchema>;
