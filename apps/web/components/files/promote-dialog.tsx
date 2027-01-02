"use client";

import type { FileEntry } from "../../lib/files/api";
import type { Project, ProjectsApi } from "../../lib/projects/api";
import { asTold, useFolderPreview, WhatMoves } from "./folder-preview";
import { NameDialog } from "./name-dialog";

/**
 * Promote to project… (KOBE-586, projects-in-conversations PF2): one field, the project's name,
 * prefilled with the folder's. The folder's files become the project's first commit and the
 * folder leaves My files; description, instructions and members are set on the project page.
 */
export function PromoteDialog({
  entry,
  api,
  onDone,
  onAway,
  onCancel,
}: {
  readonly entry: FileEntry;
  readonly api: Pick<ProjectsApi, "promoteFolder" | "previewFolder">;
  onDone(project: Project): void;
  onAway?: ((project: Project) => void) | undefined;
  onCancel(): void;
}) {
  const preview = useFolderPreview(api, entry.path);
  return (
    <NameDialog
      title={`Promote ${entry.name} to a project`}
      what="project"
      label="Project name"
      initial={entry.name}
      submitLabel="Promote"
      busyText="Creating the project…"
      done={(project) => `${entry.name} is now the project ${project.name}`}
      failed={`${entry.name} did not become a project`}
      blocked={preview.status !== "ready"}
      submit={(name) => asTold(preview, (files) => api.promoteFolder(entry.path, name, files))}
      onDone={onDone}
      onAway={onAway}
      onCancel={onCancel}
    >
      <p className="m-0">
        Its files move into a new project you own, as its first commit, and the folder leaves My
        files. Everyone in this workspace will be able to read them. Earlier versions of the files
        don&apos;t go along. Add a description, instructions and members on the project page.
      </p>
      <WhatMoves state={preview} />
    </NameDialog>
  );
}
