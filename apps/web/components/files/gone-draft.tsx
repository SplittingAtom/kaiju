"use client";

/**
 * A file that left the member's files while they had unsaved text in it (KOBE-1203): deleted,
 * renamed, or in a project that is not in their files any more. The tab stays with their text until
 * they saved it, at the same path or as a copy, or closed the tab themselves (which asks). For the
 * file editor and the notebook, in My files, projects and shared folders.
 */
import { useState, type ReactNode } from "react";
import type { ApiError, ApiResult } from "../../lib/api/client";
import type { FileEntry, FilesApi } from "../../lib/files/api";
import type { EditDraftStore } from "../../lib/files/editor-state";
import { describeFileError } from "../../lib/files/format";
import { openCopy } from "../../lib/files/open-copy";
import { fileName } from "../../lib/files/preview";
import { defaultSaveAsPath } from "../../lib/files/save-as";
import { copyName } from "../../lib/projects/direct-files";
import { directPath } from "../../lib/projects/direct-files-api";
import { ErrorNotice } from "../admin/error-notice";
import type { useSave } from "./editor-save";
import { BUTTON } from "./text-modes";

/** Names tried for a copy in My files before the member is told. */
const COPY_NAMES = 20;

/**
 * After Save As: the copy opens in this tab, with what was typed while it was saved (`openCopy`). A
 * path to name instead when the tab stays: the file then shows as saved, unless it is gone or there
 * is newer text.
 */
export async function afterSaveAs(
  options: Parameters<typeof openCopy>[0] & { readonly gone: boolean },
): Promise<string | null> {
  const { drafts, path, to, text, gone } = options;
  if (await openCopy(options)) return null;
  if (!gone && drafts.get(path)?.text === text) drafts.clear(path);
  return to;
}

/** Where the tab stays and the copy is somewhere it can't open. */
export const savedCopyNote = (path: string) => `Saved a copy as ${path}.`;

export interface GoneDraftOptions {
  readonly api: FilesApi;
  readonly path: string;
  /** The tab's file is gone, and this is the member's text. */
  readonly gone: boolean;
  readonly text: string;
  readonly base: string | undefined;
  readonly drafts: EditDraftStore;
  readonly saver: Pick<ReturnType<typeof useSave>, "state" | "saveAgain">;
  /** The member may write there. */
  readonly writable: boolean;
  /** Slugs of the projects whose folders take their changes. */
  readonly projects: ReadonlySet<string> | undefined;
  readonly onOpenPath?: ((path: string) => void) | undefined;
}

export function useGoneDraft(options: GoneDraftOptions): ReactNode {
  const { api, path, gone, text, base, drafts, saver, writable, onOpenPath } = options;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  if (!gone) return null;

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setSavedAs(null);
    await work();
    setBusy(false);
  };
  /** Never over a file: a taken name is the next name's turn. */
  const saveBeside = async (): Promise<ApiResult<FileEntry>> => {
    const target = api.direct?.targetOf(path);
    if (api.direct !== undefined && target !== undefined) {
      const free = await api.direct.files.copyPath(target.id, target.path);
      return free.ok ? api.save(directPath(target, free.data), "", text) : free;
    }
    const first = defaultSaveAsPath(path, options.projects);
    let res = await api.save(first, "", text);
    for (let n = 1; n <= COPY_NAMES; n += 1) {
      if (res.ok || res.error.code !== "version_conflict") break;
      res = await api.save(copyName(first, n), "", text);
    }
    return res;
  };
  const saveCopy = () =>
    act(async () => {
      const res = await saveBeside();
      if (!res.ok) return setError(describeFileError(res.error));
      const { path: to, sha256 } = res.data;
      if (!(await openCopy({ api, drafts, path, to, text, sha256, onOpenPath }))) setSavedAs(to);
    });
  const saveAgain = () => act(async () => void (await saver.saveAgain(base ?? "", text)));
  const name = fileName(path);
  // A save that makes the file again was refused: another file is there, and it stays.
  const taken = saver.state.status === "conflict";
  return (
    <div role="alert" data-kaiju-file-gone="" className="rounded-md border p-2 text-sm">
      <p>
        {taken
          ? `${name} is no longer in your files, and a new file has its name now, so nothing was saved. Save your changes as a copy.`
          : `${name} is no longer in your files. Your changes are not saved yet.`}
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        {writable && (
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void saveAgain()}>
            Save it again
          </button>
        )}
        <button type="button" className={BUTTON} disabled={busy} onClick={() => void saveCopy()}>
          Save as a copy
        </button>
      </div>
      {savedAs !== null && <p role="status">{savedCopyNote(savedAs)}</p>}
      {error && <ErrorNotice error={error} />}
    </div>
  );
}
