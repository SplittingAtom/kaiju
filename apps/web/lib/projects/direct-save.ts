/**
 * Saving directly (KOBE-1203; Shared Folders SV1, SV2) over the shared client: the files of a
 * shared folder, or of a project that saves directly, change without a checkout. New content is
 * uploaded first (`POST /v1/projects/:id/uploads`), then one `POST /v1/projects/:id/save` makes all
 * changes of the action one version, or none of them. Shapes follow
 * `packages/protocol/src/project-saves.ts`, camelized by the client. Paths are inside the project.
 */
import type {
  AddFromMyFilesRequest,
  AddFromMyFilesTarget,
  ProjectSaveChange,
} from "@kaiju/protocol";
import { apiRequest, type ApiError, type ApiResult } from "../api/client";

export type SaveChange = ProjectSaveChange;

/** Most changes of one save (`PROJECT_SAVE_CHANGES_MAX` in the protocol). */
export const SAVE_CHANGES_MAX = 1000;

/** What stands in the way of a save at one path. */
export interface SaveConflictItem {
  readonly path: string;
  readonly reason: "changed" | "deleted" | "name_taken" | "path_clash";
  /** The file there now: the version Replace names. */
  readonly current?: {
    readonly fileId: string;
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly mimeType: string;
    readonly changedBy: string;
    readonly changedAt: string;
  };
  /** `deleted`: the file lives on under this name. */
  readonly movedTo?: string;
  /** `path_clash`: the file or folder in the way. */
  readonly clash?: string;
}

/** 409 `save_conflict`: nothing was saved. `headSeq`: the version the answer was read from. */
export interface SaveConflict {
  readonly headSeq: number;
  readonly conflicts: readonly SaveConflictItem[];
}

export type SaveAnswer =
  | {
      readonly status: "saved";
      readonly seq: number;
      readonly commitId: string;
      readonly files: readonly {
        readonly path: string;
        readonly sha256: string;
        readonly sizeBytes: number;
      }[];
    }
  /** The project already is as the save would make it: a repeated save, for example. */
  | { readonly status: "unchanged" };

/** An uploaded content, as a `put` names it. */
export type Staged = Extract<
  Extract<SaveChange, { op: "put" }>["content"],
  { readonly from: "upload" }
>;

export interface DirectSaveApi {
  /** Uploads the bytes for `path`; nothing is in the project until a save names them. */
  stage(id: string, path: string, body: Blob | Uint8Array): Promise<ApiResult<Staged>>;
  /** All the changes as one version, or an error and nothing changed ({@link conflictOf}). */
  save(
    id: string,
    changes: readonly SaveChange[],
    message?: string,
  ): Promise<ApiResult<SaveAnswer>>;
  /** KOBE-1206: what adding those files and folders of My files would do. Changes nothing. */
  previewAdd(id: string, target: AddFromMyFilesTarget): Promise<ApiResult<AddPreview>>;
  /** Copies or moves them here, as one version; {@link takenOf} a 409 says which names are taken. */
  addFromMyFiles(id: string, request: AddFromMyFilesRequest): Promise<ApiResult<AddAnswer>>;
}

/** A taken name: where it is, an unused one, and the version there (absent: no file to overwrite). */
export interface TakenFile {
  readonly source: string;
  readonly path: string;
  readonly suggestion: string;
  readonly currentSha256?: string;
}

export interface AddPreview {
  readonly files: number;
  /** Names those files: sent back with the request that adds them. */
  readonly filesSha256: string;
  readonly hidden: readonly string[];
  readonly hiddenCount: number;
  readonly taken: readonly TakenFile[];
  readonly mayMove: boolean;
}

export interface AddAnswer {
  readonly status: "saved" | "unchanged";
  /** Where each file is now, inside the folder or project. */
  readonly added: readonly { readonly source: string; readonly path: string }[];
}

/** The names a 409 `names_taken` lists, else undefined. */
export function takenOf(error: ApiError): readonly TakenFile[] | undefined {
  const { taken } = (error.details ?? {}) as { taken?: readonly TakenFile[] };
  return error.code === "names_taken" && Array.isArray(taken) ? taken : undefined;
}

/** What a 409 `save_conflict` says, else undefined. */
export function conflictOf(error: ApiError): SaveConflict | undefined {
  const { headSeq, conflicts } = (error.details ?? {}) as Partial<SaveConflict>;
  return Array.isArray(conflicts) && conflicts.length > 0 && typeof headSeq === "number"
    ? { headSeq, conflicts }
    : undefined;
}

const LOST_ACCESS: Readonly<Record<string, string>> = {
  forbidden: "You can no longer change these files.",
  archived: "These files are archived, so they can't change.",
  not_found: "These files are no longer there.",
};

/**
 * `saves`, where a refusal that says this page's lists of projects and folders are old calls
 * `onOld`: the member may not change the files any more (their right to edit went, or an owner
 * archived them), which is put in plain words, or the project is saved the other way by now. A legal
 * hold is a 409 `forbidden`, in its own words.
 */
export function reportingOldLists(saves: DirectSaveApi, onOld: () => void): DirectSaveApi {
  const told = <T>(res: ApiResult<T>): ApiResult<T> => {
    if (res.ok || (res.error.code === "forbidden" && res.error.status !== 403)) return res;
    const message = LOST_ACCESS[res.error.code];
    if (message === undefined && !isOtherSaveMode(res.error)) return res;
    onOld();
    return message === undefined ? res : { ok: false, error: { ...res.error, message } };
  };
  return {
    stage: async (id, path, body) => told(await saves.stage(id, path, body)),
    save: async (id, changes, message) => told(await saves.save(id, changes, message)),
    previewAdd: async (id, target) => told(await saves.previewAdd(id, target)),
    addFromMyFiles: async (id, request) => told(await saves.addFromMyFiles(id, request)),
  };
}

/** Others are saving at the same time (503 `busy`): tried again after these waits (ms). */
const BUSY_WAITS_MS: readonly number[] = [1_000, 2_000];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createDirectSaveApi(
  teamId: string,
  fetchFn?: typeof fetch,
  wait: (ms: number) => Promise<void> = pause,
): DirectSaveApi {
  const base = (id: string) => `/v1/projects/${encodeURIComponent(id)}`;
  const post = <T>(path: string, json: unknown) =>
    apiRequest<T>(path, { method: "POST", json, teamId, fetchFn, errorDetails: true });
  return {
    previewAdd: (id, target) => post(`${base(id)}/add-from-my-files/preview`, target),
    addFromMyFiles: (id, request) => post(`${base(id)}/add-from-my-files`, request),
    stage: async (id, path, body) => {
      const res = await apiRequest<{ uploadId: string; sha256: string; sizeBytes: number }>(
        `${base(id)}/uploads?${new URLSearchParams({ path }).toString()}`,
        {
          method: "POST",
          raw: { body, contentType: "application/octet-stream" },
          teamId,
          fetchFn,
        },
      );
      if (!res.ok) return res;
      const { uploadId, sha256, sizeBytes } = res.data;
      return {
        ...res,
        data: { from: "upload", upload_id: uploadId, sha256, size_bytes: sizeBytes },
      };
    },
    save: async (id, changes, message) => {
      const send = () =>
        apiRequest<SaveAnswer>(`${base(id)}/save`, {
          method: "POST",
          json: { changes, ...(message === undefined ? {} : { message }) },
          teamId,
          fetchFn,
          errorDetails: true,
        });
      let res = await send();
      for (const ms of BUSY_WAITS_MS) {
        if (res.ok || res.error.code !== "busy") break;
        await wait(ms);
        res = await send();
      }
      return res;
    },
  };
}

/**
 * The project is saved the other way by now (its owner switched it): this page's list of projects
 * is old, and is read again.
 */
export const isOtherSaveMode = (error: ApiError): boolean =>
  error.code === "checkout_required" || error.code === "saves_directly";
