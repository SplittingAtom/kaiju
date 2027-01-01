import { PROJECT_FILE_MAX_BYTES, projectFilesMax, type ProjectFile } from "@kaiju/protocol";
import type { ProjectRow } from "./access.js";

/** The limits of a project's or shared folder's files, and how a refusal names them (KOBE-1202). */

type Kind = ProjectRow["kind"];

const MIB = 1024 * 1024;

/** The largest file: 50 MiB, or the site's upload limit when lower. */
export const maxFileBytesOf = (limits: { readonly maxFileBytes: number }): number =>
  Math.min(PROJECT_FILE_MAX_BYTES, limits.maxFileBytes);

const size = (bytes: number): string =>
  bytes % MIB === 0 ? `${bytes / MIB} MiB` : `${bytes.toLocaleString("en-US")} bytes`;

export function tooManyFilesMessage(kind: Kind, path?: ProjectFile["path"]): string {
  const what = kind === "folder" ? "shared folder" : "project";
  const limit = `A ${what} holds at most ${projectFilesMax(kind).toLocaleString("en-US")} files`;
  return path === undefined ? `${limit}.` : `${limit}, so ${path} can't be added.`;
}

export function fileTooLargeMessage(maxBytes: number, path?: ProjectFile["path"]): string {
  return path === undefined
    ? `A file here can be at most ${size(maxBytes)}.`
    : `${path} is too large: a file here can be at most ${size(maxBytes)}.`;
}
