/**
 * After the editor's text was saved at another path (KOBE-1203): this tab opens it, unless the
 * member's own files don't show it. A project (or shared folder) none of their conversations is in
 * takes the save, but a tab can't read it there: the tab then stays as it is.
 */
import type { FilesApi } from "./api";
import type { EditDraftStore } from "./editor-state";

/** Whether a tab can show `to`. Only "not there" says no: another error is the tab's to tell. */
export async function opensHere(api: FilesApi, to: string): Promise<boolean> {
  const res = await api.read(to, 0, true);
  return res.ok || res.error.status !== 404;
}

/**
 * Opens the copy in the tab of `path`, with what was typed since as its draft. False: nothing
 * changed here, the draft is kept too, and the caller says where the copy is.
 */
export async function openCopy(options: {
  readonly api: FilesApi;
  readonly drafts: EditDraftStore;
  readonly path: string;
  readonly to: string;
  /** What was saved there, and its version. */
  readonly text: string;
  readonly sha256: string | undefined;
  readonly onOpenPath: ((path: string) => void) | undefined;
}): Promise<boolean> {
  const { api, drafts, path, to, text, sha256, onOpenPath } = options;
  if (onOpenPath === undefined || !(await opensHere(api, to))) return false;
  const latest = drafts.get(path);
  if (latest?.text === text) drafts.clear(path);
  else if (latest !== undefined) {
    // Typed since: the tab takes it along to the copy, based on the version saved there.
    // Not over unsaved text of the copy's own tab.
    if (sha256 === undefined || (to !== path && drafts.get(to) !== undefined)) return false;
    drafts.clear(path);
    drafts.set(path, { text: latest.text, baseSha256: sha256 });
  }
  onOpenPath(to);
  return true;
}
