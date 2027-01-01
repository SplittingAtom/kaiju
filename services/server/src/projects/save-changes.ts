import { createHash } from "node:crypto";
import {
  WORKSPACE_FOLDER_PLACEHOLDER,
  type ProjectSaveChange,
  type ProjectSaveConflictItem,
} from "@kaiju/protocol";
import type { Whereabouts } from "./file-versions.js";
import { clashInTree } from "./paths.js";
import type { Tree, TreeFile } from "./tree.js";

/**
 * What a direct save (`save.ts`) makes of the files, without a database (KOBE-1202). Two rules keep
 * a save from losing content:
 *  - **A save is done as a whole or not at all.** A repeated save (its answer was lost) finds every
 *    path it names as it would leave it, and changes nothing. One change is never taken as done
 *    because of a file that another change of the same save moves, deletes or replaces.
 *  - **An accepted save leaves exactly what it says:** each path it writes holds that content, and
 *    each path it empties is empty.
 */

export const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");

/** A file of the version being made; `blobRef` is empty until its content has an object. */
export type PlannedFile = Omit<TreeFile, "mime"> & { readonly mime?: string };

/** The bytes a `put` names. */
export interface Content {
  readonly sha256: string;
  readonly size: number;
  readonly executable: boolean;
}

export type Conflict = Omit<ProjectSaveConflictItem, "current">;

export interface Applied {
  readonly next: Map<string, PlannedFile>;
  /** Paths the save writes. */
  readonly written: readonly string[];
  readonly conflicts: readonly Conflict[];
}

const placeholderOf = (folder: string) => `${folder}/${WORKSPACE_FOLDER_PLACEHOLDER}`;

/** Where a change puts content; a delete puts none. */
const targetOf = (c: ProjectSaveChange): string | undefined =>
  c.op === "delete"
    ? undefined
    : c.op === "move"
      ? c.to
      : c.op === "new_folder"
        ? placeholderOf(c.path)
        : c.path;

/** A file named twice, or a move onto itself: the caller's mistake, whatever the files are now. */
export function contradiction(changes: readonly ProjectSaveChange[]): string | undefined {
  const named = new Set<string>();
  const written = new Set<string>();
  for (const c of changes) {
    if (named.has(c.path) || (c.op === "move" && c.to === c.path)) return c.path;
    named.add(c.path);
    const to = targetOf(c);
    if (to === undefined) continue;
    if (written.has(to)) return to;
    written.add(to);
  }
  return undefined;
}

/** Files a change starts from that are not there: {@link applyChanges} needs to know where they went. */
export const missingFiles = (now: Tree, changes: readonly ProjectSaveChange[]): string[] =>
  changes.flatMap((c) =>
    c.op === "new_folder" || (c.op === "put" && c.base_sha256 === null) || now.has(c.path)
      ? []
      : [c.path],
  );

/**
 * The files after the changes, or every reason they can't be made to the files `now`. `went`: what
 * became of the {@link missingFiles} (absent: not known). Call {@link contradiction} first.
 */
export function applyChanges(
  now: Tree,
  changes: readonly ProjectSaveChange[],
  contentOf: (path: string) => Content,
  went: ReadonlyMap<string, Whereabouts>,
): Applied {
  const next = new Map<string, PlannedFile>(now);
  const conflicts: Conflict[] = [];
  const puts = new Map<string, PlannedFile>();
  const leaving = new Set(
    changes.flatMap((c) => (c.op === "delete" || c.op === "move" ? c.path : [])),
  );
  const targets = new Set(changes.flatMap((c) => targetOf(c) ?? []));
  const holds = (path: string, sha256: string) => now.get(path)?.sha256 === sha256;

  const gone = (path: string) => {
    const to = went.get(path)?.movedTo;
    conflicts.push({ path, reason: "deleted", ...(to === undefined ? {} : { moved_to: to }) });
  };
  /**
   * Gone for good, or to where this save (sent before) moved it; not when it lives on under another
   * name, or nobody knows.
   */
  const isDeleted = (path: string) => {
    const known = went.get(path);
    return known !== undefined && (known.movedTo === undefined || targets.has(known.movedTo));
  };
  /** Nothing in the folder but its placeholder, files that leave, and (`own`) files of this save. */
  const folderIsFree = (folder: string, own: boolean) =>
    !now.has(folder) &&
    [...now.keys()].every(
      (p) =>
        !p.startsWith(`${folder}/`) ||
        p === placeholderOf(folder) ||
        leaving.has(p) ||
        (own && targets.has(p)),
    );

  /** Any content will do, except for one this save takes away. */
  const hasPlaceholder = (folder: string) => {
    const path = placeholderOf(folder);
    return leaving.has(path) ? holds(path, EMPTY_SHA256) : now.has(path);
  };

  const asSaved = (c: ProjectSaveChange): boolean => {
    switch (c.op) {
      case "put":
        return holds(c.path, contentOf(c.path).sha256);
      case "new_folder":
        return hasPlaceholder(c.path) && folderIsFree(c.path, true);
      case "move":
        return (
          holds(c.to, c.base_sha256) &&
          (targets.has(c.path) || (!now.has(c.path) && isDeleted(c.path)))
        );
      case "delete":
        return targets.has(c.path) || (!now.has(c.path) && isDeleted(c.path));
    }
  };
  if (changes.every(asSaved)) return { next, written: [], conflicts };

  for (const c of changes) {
    const at = now.get(c.path);
    if (c.op === "new_folder") {
      const path = placeholderOf(c.path);
      if (!folderIsFree(c.path, false)) conflicts.push({ path: c.path, reason: "name_taken" });
      else if (!now.has(path) || leaving.has(path)) {
        puts.set(path, { path, sha256: EMPTY_SHA256, size: 0, blobRef: "", executable: false });
      }
    } else if (c.op === "put") {
      const { sha256, size, executable } = contentOf(c.path);
      // No other change of the save can name this path, so what is there stays there.
      if (at?.sha256 === sha256) continue;
      if (at === undefined && c.base_sha256 !== null) gone(c.path);
      else if (at !== undefined && at.sha256 !== c.base_sha256) {
        const reason = c.base_sha256 === null ? "name_taken" : "changed";
        conflicts.push({ path: c.path, reason });
      } else {
        const bit = at?.executable ?? executable;
        puts.set(c.path, { path: c.path, sha256, size, blobRef: "", executable: bit });
      }
    } else if (at === undefined) {
      // A move is done only if its content is where it goes, and stays there.
      const arrived = c.op === "delete" || (holds(c.to, c.base_sha256) && !leaving.has(c.to));
      if (!arrived || !isDeleted(c.path)) gone(c.path);
    } else if (at.sha256 !== c.base_sha256) {
      conflicts.push({ path: c.path, reason: "changed" });
    } else {
      if (c.op === "move") {
        const there = leaving.has(c.to) ? undefined : now.get(c.to);
        if (there && there.sha256 !== c.replaces_sha256) {
          const reason = c.replaces_sha256 === undefined ? "name_taken" : "changed";
          conflicts.push({ path: c.to, reason });
          continue;
        }
        puts.set(c.to, { ...at, path: c.to });
      }
      next.delete(c.path);
    }
  }
  for (const [path, file] of puts) next.set(path, file);
  for (const path of puts.keys()) {
    const clash = clashInTree(next, path);
    if (clash !== undefined) conflicts.push({ path, reason: "path_clash", clash });
  }
  return { next, written: [...puts.keys()], conflicts };
}
