"use client";

import type { FileEntry } from "../../lib/files/api";
import type { Project, ProjectsApi } from "../../lib/projects/api";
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
  onCancel,
}: {
  readonly entry: FileEntry;
  readonly api: Pick<ProjectsApi, "promoteFolder">;
  onDone(project: Project): void;
  onCancel(): void;
}) {
  return (
    <NameDialog
      title={`Promote ${entry.name} to a project`}
      what="project"
      label="Project name"
      initial={entry.name}
      submitLabel="Promote"
      busyText="Creating the project…"
      submit={(name) => api.promoteFolder(entry.path, name)}
      onDone={onDone}
      onCancel={onCancel}
    >
      <p className="m-0">
        Its files move into a new project you own, as its first commit, and the folder leaves My
        files. Add a description, instructions and members on the project page.
      </p>
    </NameDialog>
  );
}
