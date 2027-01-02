"use client";

/**
 * The Threads panel's project header menu (Workspaces FP4; KOBE-581): Check out / Commit… for
 * editors and owners (Commit… while checked out; Update and Discard too), and Open project page
 * for everyone who can see it; Copy to a new shared folder… for members who can create one (KOBE-1205). The outcome shows under the header.
 */
import { createContext, useContext, useEffect, useState } from "react";
import type { MenuBindings } from "../../lib/shell/menu";
import { effectiveRole, mayEdit, savesDirectly } from "../../lib/projects/workspace";
import { CopyToFolderDialog } from "../folders/new-folder-dialogs";
import { ActionMenu, ROW_REVEAL } from "../ui/action-menu";
import { useNavigate } from "../shell/use-navigate";
import { ProjectWorkPanel, type ProjectRef, type WorkAction } from "./project-work";
import { useWorkspaceProjects } from "./workspace-projects";

/** Whether the member can create projects and shared folders: the panel reads it once. */
export const CanCreateProjects = createContext(false);

export function useProjectGroupMenu(projectId: string | undefined) {
  const ctx = useWorkspaceProjects();
  const navigate = useNavigate();
  const [open, setOpen] = useState<{ ref: ProjectRef; action: WorkAction } | null>(null);
  const [copying, setCopying] = useState(false);
  const canCreate = useContext(CanCreateProjects);
  const ensure = ctx?.ensure;
  useEffect(() => {
    if (projectId !== undefined) ensure?.();
  }, [projectId, ensure]);
  if (!ctx || projectId === undefined || ctx.status !== "ready") return null;
  const project = [...ctx.bySlug.values()].find((p) => p.id === projectId);
  if (!project) return null;
  const ref = { id: project.id, name: project.name };
  const act = (action: WorkAction) => ({
    onSelect: () => {
      setCopying(false);
      setOpen({ ref, action });
    },
    movesFocus: true,
  });
  // Where changes are saved directly there is nothing to check out or commit (KOBE-1203).
  const editable =
    project.archivedAt === null && mayEdit(effectiveRole(project)) && !savesDirectly(project);
  const checkedOut = ctx.checkedOut.has(project.slug);
  const bindings: MenuBindings = {
    ...(editable && !checkedOut
      ? { "checkout-project": { ...act("checkout"), label: "Check out" } }
      : {}),
    ...(editable && checkedOut
      ? {
          "commit-project": act("commit"),
          "update-project": act("update"),
          "discard-project": { ...act("discard"), destructive: true },
        }
      : {}),
    ...(canCreate && project.kind !== "repo"
      ? {
          "copy-project-to-folder": {
            onSelect: () => {
              setOpen(null);
              setCopying(true);
            },
            movesFocus: true,
          },
        }
      : {}),
    "open-project-page": { onSelect: () => navigate(`/me/projects/${project.id}`) },
  };
  return {
    menu: (
      <ActionMenu
        trigger="file-row-actions"
        label={`Actions for project ${project.name}`}
        scope="file-menu"
        size="sm"
        className={ROW_REVEAL}
        bindings={bindings}
      />
    ),
    panel: copying ? (
      <CopyToFolderDialog
        project={project}
        api={ctx.foldersApi}
        onDone={(folder) => {
          setCopying(false);
          ctx.reload();
          navigate(`/me/folders/${folder.id}`);
        }}
        onAway={ctx.reload}
        onCancel={() => setCopying(false)}
      />
    ) : (
      open && (
        <ProjectWorkPanel
          key={`${open.ref.id}:${open.action}`}
          project={open.ref}
          action={open.action}
          onClose={() => setOpen(null)}
        />
      )
    ),
  };
}
