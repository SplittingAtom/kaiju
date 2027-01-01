/**
 * The Files API with saving directly (KOBE-1203): a write to a file of a project (or shared folder)
 * that saves directly goes to that project as one version; every other call is the wrapped API's
 * answer. So the editor, notebooks, Save As and the tree write to such a project as they write to
 * My files. Paths are workspace paths (`projects/<slug>/…`).
 */
import type { ApiError, ApiResult } from "../api/client";
import type { FileEntry, FilesApi } from "../files/api";
import { fileVersion } from "../files/outside-change";
import { sha256Hex } from "../files/editor";
import { describeFileError, parentPath } from "../files/format";
import { baseName } from "../files/tree";
import type { ProjectCommitsApi } from "./commits-api";
import type { DirectFiles, SeenFile } from "./direct-files";
import { conflictOf, type SaveConflictItem } from "./direct-save";
import { PROJECTS_FOLDER } from "./workspace";

/** A project or shared folder whose files the member may change without a checkout. */
export interface DirectTarget {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** The path inside it ("" = its own folder). */
  readonly path: string;
}

export interface DirectAccess {
  /** Where `path` is, when changes there are saved directly and the member may make them. */
  targetOf(path: string): DirectTarget | undefined;
  readonly files: DirectFiles;
  readonly commits: Pick<ProjectCommitsApi, "downloadAt" | "history">;
}

/** A workspace path of a file in the target's project. */
export const directPath = (target: Pick<DirectTarget, "slug">, path: string): string =>
  `${PROJECTS_FOLDER}/${target.slug}/${path}`;

const clientError = (code: string, message: string): { ok: false; error: ApiError } => ({
  ok: false,
  error: { status: 409, code, message },
});

const FOLDER_ACROSS =
  "A folder can't be moved into or out of a project that saves directly. Move its files one at a time.";

/** A move between places that copied the file and could not take it away where it was. */
export const COPIED = "copied";

const UNKNOWN_VERSION: ApiError = {
  status: 409,
  code: "version_conflict",
  message: "Could not read whether it is still the same file.",
};

const nameOf = (path: string) => baseName(path);

/** One refused change in words, for actions without a choice of their own (rename, delete…). */
function refusalText(item: SaveConflictItem, change: "changed" | "deleted"): string {
  const name = nameOf(item.path);
  switch (item.reason) {
    case "changed":
      return `${name} was changed by someone else meanwhile, so nothing was ${change}. Look at it again first.`;
    case "deleted":
      return item.movedTo === undefined
        ? `${name} was already deleted, so nothing was ${change}.`
        : `${name} is now ${item.movedTo}, so nothing was ${change}.`;
    case "name_taken":
      return `${name} is there already, so nothing was ${change}.`;
    case "path_clash":
      return `A file and a folder would both be named ${nameOf(item.clash ?? item.path)}, so nothing was ${change}.`;
  }
}

/** The same result, a conflict worded for the action that got it. */
export function wordedConflict<T>(
  res: ApiResult<T>,
  change: "changed" | "deleted" = "changed",
): ApiResult<T> {
  if (res.ok) return res;
  const first = conflictOf(res.error)?.conflicts[0];
  return first === undefined
    ? res
    : { ok: false, error: { ...res.error, message: refusalText(first, change) } };
}

export function withDirectSaving(api: FilesApi, direct: DirectAccess): FilesApi {
  const { files, targetOf } = direct;
  const entry = (
    path: string,
    sha256: string | undefined,
    sizeBytes: number | null = null,
  ): FileEntry => ({
    name: baseName(path),
    path,
    type: "file",
    sizeBytes,
    mtime: new Date().toISOString(),
    source: "synced",
    area: "projects",
    sha256,
  });

  /** A file of the project as it is now, also where the member's files have no copy of it. */
  const readNow = async (at: DirectTarget): Promise<ApiResult<Uint8Array>> => {
    const now = await files.filesAt(at.id, at.path);
    if (!now.ok) return now;
    if (now.data[0]?.path !== at.path) return clientError("not_a_file", FOLDER_ACROSS);
    const history = await direct.commits.history(at.id);
    if (!history.ok) return history;
    return direct.commits.downloadAt(at.id, history.data.commits[0]?.seq ?? 0, at.path);
  };

  /**
   * A file between My files (or a checkout) and a project that saves directly, or between two such
   * projects: copied there first, then taken away here if it is still what was copied.
   */
  const moveAcross = async (
    from: string,
    to: string,
  ): Promise<ApiResult<{ from: string; to: string; type: "file"; files: number }>> => {
    const source = targetOf(from);
    const target = targetOf(to);
    const isFile = source !== undefined || (await fileVersion(api, from)).kind !== "gone";
    if (!isFile) return clientError("not_a_file", FOLDER_ACROSS);
    const read = source === undefined ? await api.download(from) : await readNow(source);
    if (!read.ok) return read;
    const added =
      target !== undefined
        ? wordedConflict(await files.add(target.id, target.path, read.data))
        : await api.upload(
            parentPath(to),
            new File([new Uint8Array(read.data)], baseName(to), {
              type: "application/octet-stream",
            }),
          );
    if (!added.ok) return added;
    const sha256 = await sha256Hex(read.data);
    /** Whatever kept it here, the member hears that it is in both places now. */
    const copied = (why: string, error?: ApiError) =>
      clientError(
        COPIED,
        `${baseName(from)} was copied there, but it ${why} here${error === undefined ? " meanwhile" : ""}, so it also stays here.${
          error === undefined ? "" : ` ${describeFileError(error).message}`
        }`,
      );
    const notDeleted = (error: ApiError) => copied("could not be deleted", error);
    if (source !== undefined) {
      const gone = await files.remove(source.id, [{ path: source.path, sha256 }]);
      if (!gone.ok) return conflictOf(gone.error) ? copied("changed") : notDeleted(gone.error);
    } else {
      const now = await fileVersion(api, from);
      if (now.kind === "version" && now.sha256 !== sha256) return copied("changed");
      if (now.kind === "unknown") return notDeleted(UNKNOWN_VERSION);
      const gone = now.kind === "gone" ? undefined : await api.remove(from);
      if (gone?.ok === false && gone.error.status !== 404) return notDeleted(gone.error);
    }
    return { ok: true, status: 200, data: { from, to, type: "file", files: 1 } };
  };

  return {
    ...api,
    direct,
    save: async (path, baseSha256, text, proposal) => {
      const at = targetOf(path);
      if (at === undefined) return api.save(path, baseSha256, text, proposal);
      const res = await files.saveText(at.id, at.path, baseSha256 || null, text);
      if (res.ok) return { ...res, data: entry(path, res.data.sha256) };
      // The editor's own word for "nothing was saved: the file moved on"; the details stay.
      return conflictOf(res.error) === undefined
        ? res
        : { ok: false, error: { ...res.error, code: "version_conflict" } };
    },
    upload: async (folder, file) => {
      const at = targetOf(folder);
      if (at === undefined) return api.upload(folder, file);
      const res = await files.upload(at.id, at.path, [file]);
      if (res.status === "saved") {
        return {
          ok: true,
          status: 201,
          data: entry(`${folder}/${file.name}`, undefined, file.size),
        };
      }
      return res.status === "error"
        ? { ok: false, error: res.error }
        : clientError("already_exists", `${file.name} is there already.`);
    },
    remove: async (path, seen) => {
      const at = targetOf(path);
      if (at === undefined || at.path === "") return api.remove(path);
      let known: readonly SeenFile[] | undefined = seen;
      if (known === undefined) {
        const now = await files.filesAt(at.id, at.path);
        if (!now.ok) return now;
        known = now.data;
      }
      if (known.length === 0) return { ok: true, status: 200, data: undefined };
      const res = wordedConflict(await files.remove(at.id, known), "deleted");
      return res.ok ? { ...res, data: undefined } : res;
    },
    move: async (from, to) => {
      const source = targetOf(from);
      const target = targetOf(to);
      if (source === undefined && target === undefined) return api.move(from, to);
      if (source === undefined || target === undefined || source.id !== target.id) {
        return moveAcross(from, to);
      }
      const res = wordedConflict(await files.move(source.id, source.path, target.path));
      return res.ok ? { ...res, data: { from, to, ...res.data } } : res;
    },
    createFolder: async (folder, name) => {
      const at = targetOf(folder);
      if (at === undefined) return api.createFolder(folder, name);
      const path = at.path === "" ? name : `${at.path}/${name}`;
      const res = wordedConflict(await files.createFolder(at.id, path));
      return res.ok ? { ...res, data: { path: `${folder}/${name}` } } : res;
    },
  };
}
