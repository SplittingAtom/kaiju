"use client";

import { lazy, Suspense } from "react";
import type { FileEntry } from "../../lib/files/api";
import { parentPath } from "../../lib/files/format";
import { baseName, joinPath } from "../../lib/files/tree";
import type { Project, ProjectsApi } from "../../lib/projects/api";
import { ConfirmDelete, deleteText, MoveForm, RenameForm } from "./file-dialogs";
import type { SeenFile } from "../../lib/projects/direct-files";
import type { DirectAccess, DirectTarget } from "../../lib/projects/direct-files-api";
import { DirectDelete } from "./direct-dialogs";
import { ShareFolderDialog } from "../folders/new-folder-dialogs";
import type { FoldersApi } from "../../lib/folders/api";
import { PromoteDialog } from "./promote-dialog";
import type { AddedFiles } from "./add-to-folder-dialog";
import type { Dialog } from "./use-file-actions";

const AddToFolderDialog = lazy(() => import("./add-to-folder-dialog"));

/** The file browser's open dialog, if any: delete, rename, promote to project, share, or move. */
export function FileBrowserDialog({
  dialog,
  direct,
  busy,
  checkedOut,
  folders,
  projectsApi,
  foldersApi,
  onRemove,
  onMove,
  onPromoted,
  onShared,
  onAway,
  onClose,
  addTargets,
  onAdded,
}: {
  readonly dialog: Dialog;
  /** Saving directly (KOBE-1203): Delete says what it deletes there, and for whom. */
  readonly direct?: DirectAccess | undefined;
  readonly busy: boolean;
  readonly checkedOut: ReadonlySet<string> | undefined;
  readonly folders: readonly FileEntry[];
  readonly projectsApi: ProjectsApi;
  readonly foldersApi: Pick<FoldersApi, "share" | "previewFolder">;
  onRemove(entry: FileEntry, seen?: readonly SeenFile[]): void;
  onMove(from: string, to: string, verb: "Moved" | "Renamed", type: FileEntry["type"]): void;
  onPromoted(entry: FileEntry, project: Project): void;
  onShared(entry: FileEntry, folder: Project): void;
  /** Either was made after the member left the dialog. */
  onAway(made: Project, entry: FileEntry): void;
  onClose(entry: Pick<FileEntry, "path">): void;
  /** KOBE-1206: the shared folders, and folders in them, the member may add files to. */
  readonly addTargets: readonly DirectTarget[];
  onAdded(entry: Pick<FileEntry, "name" | "path">, result: AddedFiles, away?: boolean): void;
}) {
  if (dialog === null) return null;
  if (dialog.kind === "add") {
    const { entry, into } = dialog;
    return direct === undefined ? null : (
      <Suspense fallback={null}>
        <AddToFolderDialog
          // Another row or another folder is another question.
          key={`${entry.path}:${into?.id ?? ""}:${into?.path ?? ""}`}
          entry={entry}
          into={into}
          targets={addTargets}
          files={direct.files}
          onDone={(result) => onAdded(entry, result)}
          onAway={(result) => onAdded(entry, result, true)}
          onCancel={() => onClose(entry)}
        />
      </Suspense>
    );
  }
  const { entry } = dialog;
  switch (dialog.kind) {
    case "delete": {
      const target = direct?.targetOf(entry.path);
      if (direct !== undefined && target !== undefined) {
        return (
          <DirectDelete
            // Another row, or another version of it, is another question: what it deletes is
            // read when it opens.
            key={`${entry.type}:${entry.path}:${entry.sha256 ?? ""}`}
            entry={entry}
            target={target}
            files={direct.files}
            busy={busy}
            onConfirm={(seen) => onRemove(entry, seen)}
            onCancel={() => onClose(entry)}
          />
        );
      }
      return (
        <ConfirmDelete
          text={deleteText(entry)}
          busy={busy}
          onConfirm={() => onRemove(entry)}
          onCancel={() => onClose(entry)}
        />
      );
    }
    case "rename":
      return (
        <RenameForm
          entry={entry}
          busy={busy}
          onRename={(name) =>
            onMove(entry.path, joinPath(parentPath(entry.path), name), "Renamed", entry.type)
          }
          onCancel={() => onClose(entry)}
        />
      );
    case "promote":
      return (
        <PromoteDialog
          entry={entry}
          api={projectsApi}
          onDone={(project) => onPromoted(entry, project)}
          onAway={(project) => onAway(project, entry)}
          onCancel={() => onClose(entry)}
        />
      );
    case "share":
      return (
        <ShareFolderDialog
          entry={entry}
          api={foldersApi}
          onDone={(folder) => onShared(entry, folder)}
          onAway={(folder) => onAway(folder, entry)}
          onCancel={() => onClose(entry)}
        />
      );
    case "move":
      return (
        <MoveForm
          entry={entry}
          checkedOut={checkedOut}
          folders={folders}
          busy={busy}
          onMove={(folder) =>
            onMove(entry.path, joinPath(folder, baseName(entry.path)), "Moved", entry.type)
          }
          onCancel={() => onClose(entry)}
        />
      );
  }
}
