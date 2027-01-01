/**
 * Saving text over a file of My files after the member said Replace (KOBE-615 Save As, KOBE-1056
 * Copy to My files): at exactly the version the folder listing shows now, so a file that changed
 * again in between is refused (`conflict`), never overwritten.
 */
import type { ApiError } from "../api/client";
import type { FileEntry, FilesApi } from "./api";
import { describeFileError } from "./format";
import { fileVersion, type VersionCheck } from "./outside-change";

export const UNKNOWN_VERSION: ApiError = {
  status: 409,
  code: "version_conflict",
  message: "Could not read that file's version, so nothing was saved. Try again.",
};

/** What a Replace did: the saved file, "conflict" when it moved on again, or the error. */
export type SaveOverResult = { readonly saved: FileEntry } | "conflict" | ApiError;

/** A project that saves directly is asked itself: the member's files may not show it (KOBE-1203). */
async function versionAt(api: FilesApi, path: string): Promise<VersionCheck> {
  const at = api.direct?.targetOf(path);
  if (api.direct === undefined || at === undefined) return fileVersion(api, path);
  const res = await api.direct.files.filesAt(at.id, at.path);
  if (!res.ok) return { kind: "unknown" };
  const file = res.data.find((f) => f.path === at.path);
  return file === undefined ? { kind: "gone" } : { kind: "version", sha256: file.sha256 };
}

/** Saves `text` at `path` over the version there now; "conflict": it moved on again. */
export async function saveOver(api: FilesApi, path: string, text: string): Promise<SaveOverResult> {
  const version = await versionAt(api, path);
  if (version.kind === "unknown") return UNKNOWN_VERSION;
  const res = await api.save(path, version.kind === "version" ? version.sha256 : "", text);
  if (res.ok) return { saved: res.data };
  return res.error.code === "version_conflict" ? "conflict" : describeFileError(res.error);
}
