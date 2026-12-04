/**
 * A shared file's copy status (KOBE-875, spec html-iteration HI3): `share_file` records the source
 * path and the version it copied on `file.shared`; the card compares that version with the
 * owner's file now, by the same metadata read the open tabs use (`fileVersion`: the parent
 * folder's listing, no download).
 */
import type { FilesApi } from "./api";
import { fileVersion } from "./outside-change";

/** `current`: the file still has the shared version; `gone`: moved or deleted since. */
export type SharedCopyStatus = "current" | "changed" | "gone" | "unknown";

export async function sharedCopyStatus(
  files: FilesApi,
  source: { readonly path: string; readonly sha256: string },
  signal?: AbortSignal,
): Promise<SharedCopyStatus> {
  const check = await fileVersion(files, source.path, signal);
  if (check.kind === "gone") return "gone";
  if (check.kind === "unknown") return "unknown";
  return check.sha256 === source.sha256 ? "current" : "changed";
}

/**
 * The message **Share the current version** sends: the agent shares through `share_file`, so the
 * share goes through the same policy check and approval as any other (no new path).
 */
export function shareCurrentVersionText(path: string): string {
  return `Share the current version of /workspace/${path} with share_file.`;
}

/**
 * Whether the viewer owns the thread, so the shared file's path is in their own workspace. The
 * chat has no viewer id of its own: the server computes `read_only` by comparing the thread's
 * owner with the caller (`owner_user_id = viewer`). Unknown (no summary yet, or a summary without
 * `read_only`) counts as not the owner, so no other member's workspace is ever checked.
 */
export function viewerOwnsThread(
  summary: { readonly readOnly?: boolean | undefined } | null | undefined,
): boolean {
  return summary?.readOnly === false;
}
