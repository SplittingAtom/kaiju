"use client";

import { useState } from "react";
import type { ApiError } from "../../lib/api/client";
import { copyText } from "../../lib/clipboard";
import type { FileEntry, FilesApi } from "../../lib/files/api";
import type { DroppedItems } from "../../lib/files/drop";
import { folderError } from "../../lib/files/drop";
import { describeFileError, isMyFile, parentPath } from "../../lib/files/format";
import { saveBytes } from "../../lib/files/save";
import { baseName, joinPath } from "../../lib/files/tree";
import type { Project } from "../../lib/projects/api";
import type { PendingUpload, SeenFile, UploadResult } from "../../lib/projects/direct-files";
import { COPIED, type DirectTarget } from "../../lib/projects/direct-files-api";
import { conflictOf } from "../../lib/projects/direct-save";
import { PROJECTS_FOLDER } from "../../lib/projects/workspace";
import { visible } from "../../lib/security/visible";
import { toast } from "../../lib/ui/toast";
import type { ProjectRef } from "../projects/project-work";
import type { AddedFiles } from "./add-to-folder-dialog";
import { where } from "./file-browser-parts";
import type { Which } from "./use-tree-focus";
import type { FileTree } from "./use-file-tree";

const COPY_FAILED = {
  status: 0,
  code: "client_error",
  message: "The path could not be copied: the browser refused the clipboard.",
} as const;

/** An upload waiting for Replace, Keep both or Cancel. */
export interface TakenUpload {
  readonly folder: string;
  readonly projectId: string;
  readonly pending: PendingUpload;
}

export type Dialog =
  | {
      readonly kind: "delete" | "rename" | "move" | "promote" | "share";
      readonly entry: FileEntry;
    }
  /** KOBE-1206: a row of My files to a shared folder, `into` the one it was dropped on. */
  | {
      readonly kind: "add";
      readonly entry: Pick<FileEntry, "name" | "path" | "type">;
      readonly into?: DirectTarget | undefined;
      /** The tree it was dropped in: a shared folder's rows are in two (KOBE-1209). */
      readonly tree?: Which | undefined;
    }
  | null;

/**
 * The file browser's actions on files and folders (KOBE-148, KOBE-292, KOBE-304): download,
 * mention, copy path, delete, move and rename, upload, new folder, promote; and the state they share: the
 * open dialog, `busy` while one runs, the last error and the screen-reader notice.
 */
export function useFileActions({
  api,
  tree,
  mentionRefusal,
  retryProjects,
  focusRow,
  onMention,
  onMoved,
  onPromoted,
  onMoveHere,
  conversationName = "this conversation",
  onWritten,
  onFolderMade,
}: {
  readonly api: FilesApi;
  readonly tree: Pick<FileTree, "reveal" | "moved" | "reloadAll">;
  readonly mentionRefusal: (path: string) => string | undefined;
  readonly retryProjects: () => void;
  readonly focusRow: (path: string, tree?: Which) => void;
  readonly onMention: ((entry: FileEntry) => string | undefined) | undefined;
  readonly onMoved: ((from: string, to: string) => void) | undefined;
  readonly onPromoted: ((project: ProjectRef) => void) | undefined;
  readonly onMoveHere: ((project: ProjectRef) => Promise<string | undefined>) | undefined;
  /** The conversation the rail acts on, for what it says it did. */
  readonly conversationName?: string | undefined;
  /** A change went through: what was read before it is old. */
  readonly onWritten?: (() => void) | undefined;
  /** A shared folder was made, from `from` of My files or from a project (KOBE-1205). */
  readonly onFolderMade?: ((folder: Project, from?: FileEntry, away?: boolean) => void) | undefined;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState("");
  /** Uploaded files whose names are taken (KOBE-1203): the member decides. */
  const [taken, setTaken] = useState<TakenUpload | null>(null);
  const { moved } = tree;
  const reveal = (folder: string) => {
    onWritten?.();
    tree.reveal(folder);
  };

  const start = () => {
    setTaken(null);
    setActionError(null);
    setNotice("");
  };

  const closeDialog = (entry: Pick<FileEntry, "path">) => {
    setDialog(null);
    focusRow(entry.path);
  };

  const download = async (entry: FileEntry) => {
    start();
    const res = await api.download(entry.path);
    if (!res.ok) return setActionError(describeFileError(res.error));
    saveBytes(entry.name, res.data);
    setNotice(`Downloaded ${entry.name}`);
  };

  const mention = (entry: FileEntry) => {
    start();
    const refused = mentionRefusal(entry.path) ?? onMention?.(entry);
    if (refused !== undefined) {
      focusRow(entry.path);
      return setActionError({ status: 0, code: "client_error", message: refused });
    }
    setNotice(`Mentioned ${entry.name} in your message`);
  };

  /** The path inside the workspace (the agent's working directory), as the listing names it. */
  const copyPath = (entry: FileEntry) => {
    copyText(entry.path).then(
      () => setNotice(`Copied the path of ${entry.name}`),
      () => setActionError(COPY_FAILED),
    );
  };

  const remove = async (entry: FileEntry, seen?: readonly SeenFile[]) => {
    setBusy(true);
    start();
    const res = await api.remove(entry.path, seen);
    setBusy(false);
    setDialog(null);
    if (!res.ok) {
      focusRow(entry.path);
      // Someone changed it meanwhile: the list shows what is there now.
      if (conflictOf(res.error) !== undefined) reveal(parentPath(entry.path));
      return setActionError(describeFileError(res.error));
    }
    setNotice(`Deleted ${entry.name}`);
    reveal(parentPath(entry.path));
    focusRow(parentPath(entry.path));
  };

  /** Into a shared folder or a project that saves directly: the dialog asks before anything goes. */
  const askToAdd = (
    row: Pick<FileEntry, "path" | "type">,
    folder: string,
    tree: Which = "folders",
  ) => {
    const into = api.direct?.targetOf(folder);
    if (into === undefined) return;
    start();
    setDialog({ kind: "add", entry: { ...row, name: baseName(row.path) }, into, tree });
  };

  const move = async (
    from: string,
    to: string,
    verb: "Moved" | "Renamed",
    type: FileEntry["type"] = "file",
  ) => {
    // Out of My files everybody gets to read it: asked there, also for Move to… (KOBE-1206).
    if (isMyFile(from) && api.direct?.targetOf(to) !== undefined) {
      return askToAdd({ path: from, type }, parentPath(to));
    }
    setBusy(true);
    start();
    const res = await api.move(from, to);
    setBusy(false);
    setDialog(null);
    if (!res.ok) {
      if (res.error.code === COPIED) {
        reveal(parentPath(from));
        reveal(parentPath(to));
      }
      focusRow(from);
      return setActionError(describeFileError(res.error));
    }
    moved(from, to);
    reveal(parentPath(from));
    if (parentPath(to) !== parentPath(from)) reveal(parentPath(to));
    onMoved?.(from, to);
    setNotice(
      verb === "Renamed"
        ? `Renamed ${baseName(from)} to ${baseName(to)}`
        : `Moved ${baseName(from)} to ${where(parentPath(to))}`,
    );
    focusRow(to);
  };

  /** What an upload as one version answered (KOBE-1203): saved, names taken, or nothing saved. */
  const uploaded = (folder: string, res: UploadResult) => {
    setBusy(false);
    const target = api.direct?.targetOf(folder);
    if (res.status === "taken" && target !== undefined) {
      setTaken({ folder, projectId: target.id, pending: res.pending });
      return;
    }
    if (res.status === "error") {
      const { message } = describeFileError(res.error);
      setActionError({
        ...res.error,
        message: res.file === undefined ? message : `${res.file}: ${message} Nothing was uploaded.`,
      });
      return;
    }
    if (res.status !== "saved") return;
    if (taken !== null) closeTaken();
    setNotice(`Uploaded ${res.paths.map(baseName).join(", ")}`);
    reveal(folder);
  };

  /** The question goes, and the folder it was about has the focus again. */
  const closeTaken = () => {
    if (taken !== null) focusRow(taken.folder);
    setTaken(null);
  };

  const finishUpload = async (how: "replace" | "copy") => {
    const direct = api.direct;
    if (taken === null || direct === undefined) return;
    setBusy(true);
    setActionError(null);
    uploaded(taken.folder, await direct.files.finishUpload(taken.projectId, taken.pending, how));
  };

  const uploadInto = async (folder: string, items: DroppedItems) => {
    setBusy(true);
    start();
    const direct = api.direct;
    const target = direct?.targetOf(folder);
    if (direct !== undefined && target !== undefined) {
      if (items.folders.length > 0) setActionError(folderError(items.folders));
      if (items.files.length === 0) return setBusy(false);
      return uploaded(folder, await direct.files.upload(target.id, target.path, items.files));
    }
    const done: string[] = [];
    if (items.folders.length > 0) setActionError(folderError(items.folders));
    for (const file of items.files) {
      const res = await api.upload(folder, file);
      if (!res.ok) {
        const described = describeFileError(res.error);
        setActionError({ ...described, message: `${file.name}: ${described.message}` });
        if (res.error.code === "quota_exceeded") break;
        continue;
      }
      done.push(res.data.name);
    }
    setBusy(false);
    if (done.length > 0) {
      setNotice(`Uploaded ${done.join(", ")}`);
      reveal(folder);
    }
  };

  /**
   * New folder (KOBE-1133): creates `name` in `folder`; the folder lists again and the new one
   * takes the focus. A refusal is an error toast; the answer says whether it was created.
   */
  const createFolder = async (folder: string, name: string): Promise<boolean> => {
    setBusy(true);
    start();
    const res = await api.createFolder(folder, name);
    setBusy(false);
    if (!res.ok) {
      toast.error("The folder could not be created", {
        id: "kaiju-new-folder",
        description: describeFileError(res.error).message,
      });
      return false;
    }
    setNotice(`Created the folder ${baseName(res.data.path)}`);
    reveal(folder);
    focusRow(res.data.path);
    return true;
  };

  /** PF6: the tree lists again and reveals the new project under Projects. */
  const promoted = (entry: FileEntry, project: Project) => {
    setDialog(null);
    start();
    setNotice(`Moved ${entry.name} into the new project ${project.name}`);
    retryProjects();
    tree.reloadAll();
    reveal(PROJECTS_FOLDER);
    focusRow(`${PROJECTS_FOLDER}/${project.slug}`);
    onPromoted?.({ id: project.id, name: project.name });
  };

  /** KOBE-1205: shared from `from`, or copied from a project; the lists read again and show it. */
  const folderMade = (folder: Project, from?: FileEntry) => {
    setDialog(null);
    start();
    onWritten?.();
    setNotice(
      from === undefined
        ? `Copied the files to the new shared folder ${folder.name}`
        : `Moved ${from.name} into the new shared folder ${folder.name}`,
    );
    onFolderMade?.(folder, from);
    retryProjects();
    tree.reloadAll();
  };

  /** The same once the member left the dialog, without touching what they do now. */
  const madeAway = (made: Project, from?: FileEntry) => {
    onWritten?.();
    if (made.kind === "folder") onFolderMade?.(made, from, true);
    retryProjects();
    tree.reloadAll();
  };

  /**
   * KOBE-1206: the files are in the folder. `away`: the member left the dialog; their focus and page
   * stay as they are.
   */
  const filesAdded = (
    entry: Pick<FileEntry, "name" | "path">,
    result: AddedFiles,
    away = false,
  ) => {
    const { added, mode, target } = result;
    const root = `${PROJECTS_FOLDER}/${target.slug}`;
    const folder = target.path === "" ? root : `${root}/${target.path}`;
    const inFolder = (added[0]?.path ?? "").slice(target.path === "" ? 0 : target.path.length + 1);
    const to = joinPath(folder, inFolder.split("/")[0] ?? "");
    onWritten?.();
    if (mode === "move") {
      moved(entry.path, to);
      // Open tabs follow their file, each under the name it has there, with unsaved text.
      for (const { source, path } of added) onMoved?.(source, `${root}/${path}`);
    }
    if (away) return tree.reloadAll();
    setDialog(null);
    start();
    setNotice(
      `${mode === "move" ? "Moved" : "Copied"} ${added.length === 1 ? "1 file" : `${added.length} files`} to ${target.name}`,
    );
    if (mode === "move") reveal(parentPath(entry.path));
    reveal(folder);
    focusRow(to, (dialog?.kind === "add" && dialog.tree) || "folders");
  };

  /** A row let go over a folder that doesn't take it: said where it is seen. */
  const refuseRow = (reason: string) => {
    toast.error("Nothing was added", { id: "kaiju-refused-row", description: reason });
  };

  const moveHere = async (ref: ProjectRef) => {
    start();
    const refused = await onMoveHere?.(ref);
    if (refused !== undefined) {
      return setActionError({ status: 0, code: "client_error", message: refused });
    }
    setNotice(`Moved ${conversationName} to ${ref.name}`);
  };

  /** A shared folder attached to or taken off the conversation on screen (KOBE-1209). */
  const attachHere = async (
    folder: Pick<Project, "id" | "name">,
    attach: boolean,
    set: ((folderId: string, attach: boolean) => Promise<string | undefined>) | undefined,
  ) => {
    start();
    const refused = await set?.(folder.id, attach);
    if (refused !== undefined) {
      return setActionError({ status: 0, code: "client_error", message: refused });
    }
    setNotice(
      attach
        ? `Attached ${visible(folder.name)} to ${conversationName}`
        : `Detached ${visible(folder.name)} from ${conversationName}`,
    );
  };

  /** A note instead of an action (a refused drop, a file that opens nowhere). */
  const note = (message: string) => {
    setActionError(null);
    setNotice(message);
  };

  return {
    taken,
    finishUpload,
    cancelUpload: closeTaken,
    dialog,
    setDialog,
    busy,
    actionError,
    notice,
    closeDialog,
    download,
    mention,
    copyPath,
    remove,
    move,
    uploadInto,
    createFolder,
    promoted,
    folderMade,
    madeAway,
    askToAdd,
    filesAdded,
    refuseRow,
    moveHere,
    attachHere,
    note,
  };
}
