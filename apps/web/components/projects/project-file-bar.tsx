"use client";

/**
 * The editor's project controls (Workspaces CM8, FP3; KOBE-581), above a file from `projects/`:
 * in a project the member checked out, its name, the "Changes" count, Commit…, Update and
 * Discard; in one they may edit but have not checked out, "Check out to edit"; for a reader, a
 * read-only notice. Where changes are saved directly (KOBE-1203): who sees a save, and the History.
 * Nothing for files outside projects.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { changesLabel } from "../../lib/projects/commits-api";
import { projectFileAccess, projectSlugOf } from "../../lib/projects/workspace";
import { ErrorNotice } from "../admin/error-notice";
import {
  CommitForm,
  DiscardConfirm,
  useProjectWork,
  useWorkDialogs,
  WorkNotice,
  WORK_BUTTON,
  type ProjectRef,
} from "./project-work";
import { useWorkspaceProjects } from "./workspace-projects";

export function ProjectFileBar({
  path,
  version,
}: {
  readonly path: string;
  /** The file's loaded version: a save changes it, and the Changes count is read again. */
  readonly version?: string | undefined;
}) {
  const ctx = useWorkspaceProjects();
  const inProject = projectSlugOf(path) !== undefined;
  const ensure = ctx?.ensure;
  useEffect(() => {
    if (inProject) ensure?.();
  }, [inProject, ensure]);
  if (!ctx || !inProject) return null;
  if (ctx.status === "error") {
    return <Unreadable what="project" onRetry={ctx.reload} />;
  }
  if (ctx.status !== "ready") return null;
  const access = projectFileAccess(path, ctx.bySlug, ctx.checkedOut, ctx.folders);
  if (access.kind === "none") return null;
  const ref: ProjectRef | undefined = access.project
    ? { id: access.project.id, name: access.project.name }
    : undefined;
  if (!ref) {
    return ctx.foldersStatus === "error" ? (
      <Unreadable what="shared folder" onRetry={ctx.reload} />
    ) : null;
  }
  const folder = access.project?.kind === "folder";
  return (
    <div
      role="region"
      aria-label={`${folder ? "Shared folder" : "Project"} ${ref.name}`}
      className="flex flex-col gap-1 border-b px-3 py-1.5 text-xs"
    >
      {access.kind === "checked_out" ? (
        <CheckedOut project={ref} version={version} />
      ) : access.kind === "direct" ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-medium">{ref.name}</span>
          <span className="text-muted-foreground">Saves are visible to everyone here</span>
          <Link
            className="underline"
            href={`/me/${folder ? "folders" : "projects"}/${ref.id}#history`}
          >
            History
          </Link>
        </div>
      ) : access.kind === "editable" ? (
        <CheckOut project={ref} />
      ) : (
        <p className="text-muted-foreground m-0">
          <span className="text-foreground font-medium">{ref.name}</span>
          {access.project?.archivedAt
            ? " is archived: its files are read-only."
            : ` · You can read this ${folder ? "folder" : "project"}, not change it.`}
        </p>
      )}
    </div>
  );
}

function Unreadable({ what, onRetry }: { readonly what: string; onRetry(): void }) {
  return (
    <div role="alert" className="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs">
      <span className="min-w-0 flex-1">
        {`Your access to this ${what} could not be read, so it opens read-only.`}
      </span>
      <button type="button" className={WORK_BUTTON} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function CheckOut({ project }: { readonly project: ProjectRef }) {
  const work = useProjectWork(project);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
        <span className="text-muted-foreground">Read-only</span>
        <button
          type="button"
          className={WORK_BUTTON}
          disabled={work.busy}
          onClick={() => void work.checkout()}
        >
          Check out to edit
        </button>
      </div>
      {work.error && <ErrorNotice error={work.error} />}
    </>
  );
}

function CheckedOut({
  project,
  version,
}: {
  readonly project: ProjectRef;
  readonly version: string | undefined;
}) {
  const ctx = useWorkspaceProjects();
  const work = useProjectWork(project);
  const dialogs = useWorkDialogs(work);
  const [changes, setChanges] = useState<number | null>(null);
  const { notice } = work;
  useEffect(() => {
    let current = true;
    void ctx?.commits.checkoutState(project.id).then((res) => {
      if (current) setChanges(res.ok && res.data ? res.data.diff.length : null);
    });
    return () => {
      current = false;
    };
  }, [ctx, project.id, version, notice]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium">
          {project.name} <span className="text-muted-foreground font-normal">· editing</span>
        </span>
        <span>{changes === null ? "Changes" : `Changes: ${changesLabel(changes)}`}</span>
        <button type="button" className={WORK_BUTTON} disabled={work.busy} onClick={dialogs.commit}>
          Commit…
        </button>
        <button
          type="button"
          className={WORK_BUTTON}
          disabled={work.busy}
          onClick={() => void work.update()}
        >
          Update
        </button>
        <button
          type="button"
          className={WORK_BUTTON}
          disabled={work.busy}
          onClick={() => void dialogs.discard()}
        >
          Discard
        </button>
      </div>
      {dialogs.open?.kind === "commit" && (
        <CommitForm project={project} work={work} onDone={dialogs.close} onCancel={dialogs.close} />
      )}
      {dialogs.open?.kind === "discard" && (
        <DiscardConfirm
          project={project}
          changes={dialogs.open.changes}
          busy={work.busy}
          onConfirm={() => {
            dialogs.close();
            void work.discard();
          }}
          onCancel={dialogs.close}
        />
      )}
      {dialogs.open === null && work.error && <ErrorNotice error={work.error} />}
      {dialogs.open === null && <WorkNotice work={work} />}
    </>
  );
}
