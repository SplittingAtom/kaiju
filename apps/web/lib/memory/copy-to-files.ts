/**
 * Copy to My files (KOBE-1056, spec docs/specs/memory-notes-view.md MN-6 B): a memory note's
 * saved Markdown becomes an ordinary file at the top of My files, named after the note. The note
 * is unchanged. Never a silent overwrite: the first save names no version, so the server creates
 * the file or answers 409; Replace then saves over exactly the version it finds (`saveOver`).
 */
import type { ApiError } from "../api/client";
import type { FileEntry, FilesApi } from "../files/api";
import { describeFileError } from "../files/format";
import { saveAsProblem } from "../files/save-as";
import { saveOver } from "../files/save-over";
import { baseName } from "../files/tree";

/** The name used when the note's own file name is not one My files takes. */
export const FALLBACK_COPY_NAME = "note.md";

export type CopyOutcome =
  | { readonly kind: "copied"; readonly path: string; readonly entry: FileEntry }
  | { readonly kind: "exists"; readonly path: string; readonly changedAgain?: true }
  | { readonly kind: "error"; readonly error: ApiError };

/** Where the copy goes: the note's file name at the top of My files (`topics/a.md` → `a.md`). */
export function noteCopyPath(notePath: string): string {
  const name = baseName(notePath);
  return name !== "" && saveAsProblem(name, "") === null ? name : FALLBACK_COPY_NAME;
}

/** Writes `text` as a new file named after the note; `exists` when one is there. */
export async function copyNoteToFiles(
  api: FilesApi,
  notePath: string,
  text: string,
): Promise<CopyOutcome> {
  const path = noteCopyPath(notePath);
  const res = await api.save(path, "", text);
  if (res.ok) return { kind: "copied", path, entry: res.data };
  return res.error.code === "version_conflict"
    ? { kind: "exists", path }
    : { kind: "error", error: describeFileError(res.error) };
}

/** Replace, after the member said so: over the version there now, refused if it moved on. */
export async function replaceNoteCopy(
  api: FilesApi,
  path: string,
  text: string,
): Promise<CopyOutcome> {
  const result = await saveOver(api, path, text);
  if (result === "conflict") return { kind: "exists", path, changedAgain: true };
  if ("saved" in result) return { kind: "copied", path, entry: result.saved };
  return { kind: "error", error: result };
}
