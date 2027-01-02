/**
 * What a member does with files where changes are saved directly (KOBE-1203, SV1): save a text,
 * upload, rename or move, delete, new folder. Each is one version of the project or shared folder,
 * whose id and paths inside it are all these functions need, so the project tree, the project page
 * and a shared folder's page use the same ones.
 *
 * Every change names the version it starts from (SV2). A file that is no longer so answers a
 * conflict and nothing is saved; no function here overwrites a version the caller did not name.
 */
import type { ApiError, ApiResult } from "../api/client";
import type { ProjectFile } from "./api";
import {
  conflictOf,
  SAVE_CHANGES_MAX,
  type DirectSaveApi,
  type SaveAnswer,
  type SaveChange,
  type SaveConflict,
  type Staged,
} from "./direct-save";

/** A file as the member saw it: its path inside the project and its version. */
export interface SeenFile {
  readonly path: string;
  readonly sha256: string;
}

/** Uploaded files waiting for the member's answer: some names are taken. */
export interface PendingUpload {
  readonly files: readonly { readonly path: string; readonly content: Staged }[];
  readonly conflict: SaveConflict;
  /** The versions the member agreed to replace so far, by path. */
  readonly accepted?: ReadonlyMap<string, string> | undefined;
}

export type UploadResult =
  | { readonly status: "saved"; readonly paths: readonly string[] }
  | { readonly status: "taken"; readonly pending: PendingUpload }
  /** Nothing was saved. `file`: the one it failed on. */
  | { readonly status: "error"; readonly error: ApiError; readonly file?: string };

export interface DirectFiles extends Pick<DirectSaveApi, "previewAdd" | "addFromMyFiles"> {
  /**
   * Saves `text` at `path` over the version `base` (null: a new file) and answers the new version.
   * A conflict is the error's details ({@link conflictOf}).
   */
  saveText(
    id: string,
    path: string,
    base: string | null,
    text: string,
  ): Promise<ApiResult<SeenFile>>;
  /** The files go into `folder` ("" = the top) as one version. Taken names: nothing is saved. */
  upload(id: string, folder: string, files: readonly File[]): Promise<UploadResult>;
  /** The member's answer to taken names: over the versions they were told of, or beside them. */
  finishUpload(id: string, pending: PendingUpload, how: "replace" | "copy"): Promise<UploadResult>;
  /** Renames or moves a file, or a folder with everything in it, to the full path `to`. */
  move(
    id: string,
    from: string,
    to: string,
  ): Promise<ApiResult<{ readonly type: "file" | "dir"; readonly files: number }>>;
  /** Deletes exactly the files the member saw. */
  remove(id: string, seen: readonly SeenFile[]): Promise<ApiResult<SaveAnswer>>;
  /** What is at `path` now: the file, or every file of the folder. */
  filesAt(id: string, path: string): Promise<ApiResult<readonly SeenFile[]>>;
  createFolder(id: string, path: string): Promise<ApiResult<SaveAnswer>>;
  /** `bytes` as a new file; a taken name is a conflict. */
  add(id: string, path: string, bytes: Uint8Array): Promise<ApiResult<SeenFile>>;
  /** A path beside `path` that no file has: `plan-copy.md`, then `plan-copy-2.md`. */
  copyPath(id: string, path: string): Promise<ApiResult<string>>;
}

/** Uploads of one action sent at once. */
const STAGE_AT_ONCE = 3;

const fail = (status: number, code: string, message: string): ApiError => ({
  status,
  code,
  message,
});

const TOO_MANY = fail(
  422,
  "too_many_files",
  `That is more than ${SAVE_CHANGES_MAX.toLocaleString("en")} files at once. Nothing was saved.`,
);

const join = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);

/** `a/plan.md`, 1 -> `a/plan-copy.md`; 2 -> `a/plan-copy-2.md`. */
export function copyName(path: string, n: number): string {
  const slash = path.lastIndexOf("/") + 1;
  const dot = path.lastIndexOf(".");
  const at = dot > slash ? dot : path.length;
  return `${path.slice(0, at)}-copy${n === 1 ? "" : `-${n}`}${path.slice(at)}`;
}

/** The first copy name of `path` that `taken` does not hold. */
function freeCopyName(path: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n += 1) {
    const name = copyName(path, n);
    if (!taken.has(name)) return name;
  }
}

export function createDirectFiles(
  saves: DirectSaveApi,
  listFiles: (id: string) => Promise<ApiResult<readonly ProjectFile[]>>,
): DirectFiles {
  /** Saves; when an upload is gone by then, makes the changes again once. */
  const saveFresh = async (
    id: string,
    changes: readonly SaveChange[],
    again: () => Promise<ApiResult<readonly SaveChange[]>>,
  ): Promise<ApiResult<SaveAnswer>> => {
    const res = await saves.save(id, changes);
    if (res.ok || res.error.code !== "upload_missing") return res;
    const fresh = await again();
    return fresh.ok ? saves.save(id, fresh.data) : fresh;
  };

  const putBytes = async (
    id: string,
    path: string,
    base: string | null,
    bytes: Uint8Array,
  ): Promise<ApiResult<SeenFile>> => {
    let sha256 = "";
    const changes = async (): Promise<ApiResult<readonly SaveChange[]>> => {
      const staged = await saves.stage(id, path, bytes);
      if (!staged.ok) return staged;
      sha256 = staged.data.sha256;
      return { ...staged, data: [{ op: "put", path, base_sha256: base, content: staged.data }] };
    };
    const first = await changes();
    if (!first.ok) return first;
    const res = await saveFresh(id, first.data, changes);
    return res.ok ? { ...res, data: { path, sha256 } } : res;
  };

  const filesAt: DirectFiles["filesAt"] = async (id, path) => {
    const res = await listFiles(id);
    if (!res.ok) return res;
    const inside = res.data.filter((f) => f.path === path || f.path.startsWith(`${path}/`));
    return { ...res, data: inside.map((f) => ({ path: f.path, sha256: f.sha256 })) };
  };

  const put = async (
    id: string,
    files: PendingUpload["files"],
    bases: ReadonlyMap<string, string>,
  ): Promise<UploadResult> => {
    const res = await saves.save(
      id,
      files.map(({ path, content }) => ({
        op: "put",
        path,
        base_sha256: bases.get(path) ?? null,
        content,
      })),
    );
    if (res.ok) return { status: "saved", paths: files.map((f) => f.path) };
    const conflict = conflictOf(res.error);
    return conflict === undefined
      ? { status: "error", error: res.error }
      : { status: "taken", pending: { files, conflict, accepted: bases } };
  };

  return {
    saveText: (id, path, base, text) => putBytes(id, path, base, new TextEncoder().encode(text)),
    add: (id, path, bytes) => putBytes(id, path, null, bytes),
    filesAt,
    upload: async (id, folder, files) => {
      if (files.length > SAVE_CHANGES_MAX) return { status: "error", error: TOO_MANY };
      const staged = new Array<PendingUpload["files"][number] | undefined>(files.length);
      let failed: { readonly error: ApiError; readonly file: string } | undefined;
      let next = 0;
      const worker = async () => {
        while (failed === undefined) {
          const i = next++;
          const file = files[i];
          if (file === undefined) return;
          const path = join(folder, file.name);
          const res = await saves.stage(id, path, file);
          if (res.ok) staged[i] = { path, content: res.data };
          else failed ??= { error: res.error, file: file.name };
        }
      };
      await Promise.all(Array.from({ length: STAGE_AT_ONCE }, worker));
      if (failed !== undefined) return { status: "error", ...failed };
      return put(
        id,
        staged.flatMap((f) => f ?? []),
        new Map(),
      );
    },
    finishUpload: async (id, { files, conflict, accepted = new Map<string, string>() }, how) => {
      if (how === "replace") {
        // Every version the member was told of, also in an earlier answer; one that is gone by now
        // is a new file.
        const versions = new Map(accepted);
        for (const { path, current } of conflict.conflicts) {
          if (current === undefined) versions.delete(path);
          else versions.set(path, current.sha256);
        }
        return put(id, files, versions);
      }
      const listed = await listFiles(id);
      if (!listed.ok) return { status: "error", error: listed.error };
      const taken = new Set([...listed.data.map((f) => f.path), ...files.map((f) => f.path)]);
      const inTheWay = new Set([...accepted.keys(), ...conflict.conflicts.map((c) => c.path)]);
      const renamed = files.map((f) => {
        if (!inTheWay.has(f.path)) return f;
        const path = freeCopyName(f.path, taken);
        taken.add(path);
        return { ...f, path };
      });
      return put(id, renamed, new Map());
    },
    move: async (id, from, to) => {
      const at = await filesAt(id, from);
      if (!at.ok) return at;
      const { data: files } = at;
      if (files.length === 0) {
        return { ok: false, error: fail(404, "not_found", "It is no longer there.") };
      }
      if (files.length > SAVE_CHANGES_MAX) return { ok: false, error: TOO_MANY };
      const res = await saves.save(
        id,
        files.map((f) => ({
          op: "move",
          path: f.path,
          base_sha256: f.sha256,
          to: `${to}${f.path.slice(from.length)}`,
        })),
      );
      const type = files.length === 1 && files[0]?.path === from ? "file" : "dir";
      return res.ok ? { ...res, data: { type, files: files.length } } : res;
    },
    remove: async (id, seen) => {
      if (seen.length > SAVE_CHANGES_MAX) return { ok: false, error: TOO_MANY };
      return saves.save(
        id,
        seen.map((f) => ({ op: "delete", path: f.path, base_sha256: f.sha256 })),
      );
    },
    previewAdd: saves.previewAdd,
    addFromMyFiles: saves.addFromMyFiles,
    createFolder: (id, path) => saves.save(id, [{ op: "new_folder", path }]),
    copyPath: async (id, path) => {
      const res = await listFiles(id);
      if (!res.ok) return res;
      return { ...res, data: freeCopyName(path, new Set(res.data.map((f) => f.path))) };
    },
  };
}
