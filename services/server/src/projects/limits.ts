import { PROJECT_FILE_MAX_BYTES, projectFilesMax, type ProjectFile } from "@kaiju/protocol";
import type { ProjectRow } from "./access.js";

/** The limits of a project's or shared folder's files, and how a refusal names them (KOBE-1202). */

type Kind = ProjectRow["kind"];

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** The largest file: 50 MiB, or the site's upload limit when lower. */
export const maxFileBytesOf = (limits: { readonly maxFileBytes: number }): number =>
  Math.min(PROJECT_FILE_MAX_BYTES, limits.maxFileBytes);

const size = (bytes: number): string =>
  bytes >= GIB && bytes % GIB === 0
    ? `${bytes / GIB} GiB`
    : bytes % MIB === 0
      ? `${bytes / MIB} MiB`
      : `${bytes.toLocaleString("en-US")} bytes`;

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

/** A write that would take the folders marked Attach to new conversations past their limit. */
export const markedFolderFullMessage = (maxBytes: number): string =>
  `This folder is marked Attach to new conversations, so every member's sandbox gets a copy. Folders with that mark can hold ${size(maxBytes)} together, and this would pass it. Nothing was saved: remove files from one of them, or take the mark away first.`;

export const uploadsWaitingMessage = (maxBytes: number, maxUploads: number): string =>
  `You have too many uploads that are not saved: one member can have at most ${size(maxBytes)} and ${maxUploads.toLocaleString("en-US")} uploads here. ` +
  "Save them first, or try again tomorrow: uploads nobody saves are removed.";
