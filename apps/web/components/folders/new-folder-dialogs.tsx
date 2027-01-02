"use client";

/**
 * Share with workspace… and Copy to a new shared folder… (KOBE-1205; Shared Folders SF5, SF6). Both
 * say who will be able to read and edit the files before anything is sent (SE4).
 */
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import type { FileEntry } from "../../lib/files/api";
import type { FoldersApi } from "../../lib/folders/api";
import type { Project } from "../../lib/projects/api";
import { offersPromote } from "../../lib/projects/promote";
import { PROJECTS_FOLDER, savesDirectly } from "../../lib/projects/workspace";
import { asTold, useFolderPreview, WhatMoves } from "../files/folder-preview";
import { NameDialog } from "../files/name-dialog";
import { NEW_FOLDER_HREF } from "../projects/use-open-on-new";

/** Who a new shared folder is open to: what the server creates it with. */
const AUDIENCE =
  "Everyone in this workspace will be able to read its files. Workspace admins and contributors will be able to edit them.";

const MOVES =
  "The folder moves out of My files and becomes a shared folder you own. Earlier versions of its files don't go along.";

type ShareApi = Pick<FoldersApi, "share" | "previewFolder">;

interface DialogProps {
  onDone(folder: Project): void;
  /** Done after the member left the dialog. */
  onAway?: ((folder: Project) => void) | undefined;
  onCancel(): void;
}

const shared = (entry: FileEntry | undefined, folder: Project) =>
  `Shared ${entry?.name ?? "the folder"} with the workspace as ${folder.name}`;

export function ShareFolderDialog({
  entry,
  api,
  onDone,
  onAway,
  onCancel,
}: DialogProps & { readonly entry: FileEntry; readonly api: ShareApi }) {
  const preview = useFolderPreview(api, entry.path);
  return (
    <NameDialog
      title={`Share ${entry.name} with the workspace`}
      what="shared folder"
      label="Shared folder name"
      initial={entry.name}
      submitLabel="Share"
      busyText="Sharing the folder…"
      done={(folder) => shared(entry, folder)}
      failed={`${entry.name} was not shared`}
      blocked={preview.status !== "ready"}
      submit={(name) => asTold(preview, (files) => api.share(entry.path, name, files))}
      onDone={onDone}
      onAway={onAway}
      onCancel={onCancel}
    >
      <p className="m-0">{AUDIENCE}</p>
      <p className="m-0">{MOVES}</p>
      <WhatMoves state={preview} />
    </NameDialog>
  );
}

/**
 * "Share a folder" in the empty section: one of the My files folders listed so far, or a new empty
 * shared folder.
 */
export function ShareAnyFolderDialog({
  folders,
  api,
  onDone,
  onAway,
  onCancel,
}: {
  readonly folders: readonly FileEntry[];
  readonly api: ShareApi;
  onDone(folder: Project, entry: FileEntry): void;
  onAway(folder: Project, entry: FileEntry): void;
  onCancel(): void;
}) {
  const id = useId();
  const choices = [...new Map(folders.map((f) => [f.path, f])).values()]
    .filter((f) => offersPromote(f, true))
    .sort((a, b) => a.path.localeCompare(b.path));
  const [path, setPath] = useState<string | null>(null);
  const entry = choices.find((f) => f.path === path) ?? choices[0];
  const preview = useFolderPreview(api, entry?.path);
  return (
    <NameDialog
      title="Share a folder with the workspace"
      what="shared folder"
      label="Shared folder name"
      initial={entry?.name ?? ""}
      submitLabel="Share"
      busyText="Sharing the folder…"
      done={(folder) => shared(entry, folder)}
      failed={`${entry?.name ?? "The folder"} was not shared`}
      blocked={preview.status !== "ready"}
      submit={(name) => asTold(preview, (files) => api.share(entry?.path ?? "", name, files))}
      onDone={(folder) => entry && onDone(folder, entry)}
      onAway={(folder) => entry && onAway(folder, entry)}
      onCancel={onCancel}
    >
      <p className="m-0">{AUDIENCE}</p>
      {entry === undefined ? (
        <p className="m-0">My files has no folder to share.</p>
      ) : (
        <>
          <p className="m-0">{MOVES} Open a folder in My files to list the ones inside it here.</p>
          <label htmlFor={`${id}-f`}>Folder in My files</label>
          <select
            id={`${id}-f`}
            value={entry.path}
            className="border-input bg-background rounded-md border px-1.5 py-0.5 text-sm"
            onChange={(e) => setPath(e.currentTarget.value)}
          >
            {choices.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path}
              </option>
            ))}
          </select>
          <WhatMoves state={preview} />
        </>
      )}
      <p className="m-0">
        Or{" "}
        <Link href={NEW_FOLDER_HREF} className="underline">
          create an empty shared folder
        </Link>
        .
      </p>
    </NameDialog>
  );
}

export function CopyToFolderDialog({
  project,
  api,
  onDone,
  onAway,
  onCancel,
}: DialogProps & {
  readonly project: Pick<Project, "id" | "name" | "kind" | "saveMode">;
  readonly api: Pick<FoldersApi, "copyProject">;
}) {
  return (
    <NameDialog
      title={`Copy ${project.name} to a new shared folder`}
      what="shared folder"
      label="Shared folder name"
      initial={project.name}
      submitLabel="Copy"
      busyText="Copying the files…"
      done={(folder) => `Copied ${project.name} to the shared folder ${folder.name}`}
      failed={`${project.name} was not copied`}
      submit={(name) => api.copyProject(project.id, name)}
      onDone={onDone}
      onAway={onAway}
      onCancel={onCancel}
    >
      <p className="m-0">{AUDIENCE}</p>
      <p className="m-0">
        The new folder gets a copy of the project&apos;s current files
        {savesDirectly(project) ? "" : ", as last committed"}. The project, its conversations and
        its memory stay as they are.
      </p>
    </NameDialog>
  );
}

/**
 * Shows a folder that was just made, once the lists have it: the tabs of files that moved out of My
 * files follow them with their unsaved text, and its row opens and takes the focus,
 * unless the member is elsewhere by now (`away`).
 */
export function useFolderArrival({
  folders,
  onMoved,
  show,
}: {
  readonly folders: ReadonlyMap<string, Project> | undefined;
  readonly onMoved: ((from: string, to: string) => void) | undefined;
  show(path: string): void;
}): (folder: Project, from?: FileEntry, away?: boolean) => void {
  const [made, setMade] = useState<{ slug: string; from: string | null; away: boolean } | null>(
    null,
  );
  const latest = useRef({ onMoved, show });
  latest.current = { onMoved, show };
  useEffect(() => {
    if (made === null || folders?.has(made.slug) !== true) return;
    setMade(null);
    const path = `${PROJECTS_FOLDER}/${made.slug}`;
    if (made.from !== null) latest.current.onMoved?.(made.from, path);
    if (!made.away) latest.current.show(path);
  }, [made, folders]);
  return (folder, from, away = false) =>
    setMade({ slug: folder.slug, from: from?.path ?? null, away });
}
