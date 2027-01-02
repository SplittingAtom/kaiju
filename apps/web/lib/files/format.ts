import { isMemberDropPath } from "@kaiju/protocol";
import type { ApiError } from "../api/client";

/**
 * Server-owned areas of `/workspace` (D-file-browser): read-only for the user and the agent, except
 * the member's own drops directly in uploads/ (KOBE-199, the protocol's `isMemberDropPath`) and
 * the inside of a project that takes their changes (`checkedOut`: the slugs of those they checked
 * out, CM3, and of those that save directly, KOBE-1203).
 */
const READ_ONLY_ROOTS: ReadonlySet<string> = new Set(["uploads", "projects"]);

export function isReadOnlyPath(path: string, checkedOut?: ReadonlySet<string>): boolean {
  const [root, slug, rest] = path.split("/", 3);
  if (root === "projects" && slug !== undefined && rest !== undefined && checkedOut?.has(slug)) {
    return false;
  }
  return READ_ONLY_ROOTS.has(root ?? "") && !isMemberDropPath(path);
}

/** In My files and the member's own, their drops in uploads/ included: what can be shared. */
export const isMyFile = (path: string): boolean =>
  !isReadOnlyPath(path) && !path.startsWith("projects/");

export function parentPath(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && !Number.isInteger(value) ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** A size in whole KiB, rounded up ("512 KiB"): upload limits and the file that broke one. */
export function formatKiB(bytes: number): string {
  return `${Math.ceil(bytes / 1024)} KiB`;
}

const LEGAL_HOLD = "This workspace is under a legal hold, so nothing can be deleted.";

/**
 * The words for a file API error. `legal_hold` is the code KOBE-184 introduces; until it lands the
 * server answers a held delete as 409 `read_only`, which the 403 `read_only` of the areas is not.
 */
/** A file whose saved copy is missing from storage (KOBE-475): it comes back from the sandbox. */
export function contentMissingMessage(name: string): string {
  return `The saved copy of ${name} is missing; it will be restored from your sandbox at its next sync.`;
}

export function describeFileError(error: ApiError): ApiError {
  if (error.code === "content_missing") {
    return { ...error, message: contentMissingMessage("this file") };
  }
  if (error.code === "legal_hold" || (error.code === "read_only" && error.status === 409)) {
    return { ...error, message: LEGAL_HOLD };
  }
  if (error.code === "read_only") {
    return { ...error, message: "Project files and uploads are read-only here." };
  }
  if (error.code === "file_too_large") {
    return { ...error, message: `That file is too large to upload. ${error.message}` };
  }
  if (error.code === "quota_exceeded") {
    return {
      ...error,
      message: "This workspace's storage is full. Delete something and try again.",
    };
  }
  return error;
}
