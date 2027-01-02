/**
 * The Workspace view of projects (Workspaces FP1-FP3, CM8; KOBE-581), pure: which project a
 * scratchspace path belongs to, the member's effective role and what it lets them do with a
 * project's files, and the words the Files panel and the editor use for it.
 */
import type { Project, ProjectRole } from "./api";

/** Where projects are mounted in the scratchspace (`projects/<slug>/`; WS3 keeps the path). */
export const PROJECTS_FOLDER = "projects";

/** The slug of the project `path` is in (`projects/<slug>` or below), else undefined. */
export function projectSlugOf(path: string): string | undefined {
  const [root, slug] = path.split("/", 2);
  return root === PROJECTS_FOLDER && slug !== undefined && slug !== "" ? slug : undefined;
}

/** `projects/<slug>` itself: a mounted project's folder. */
export const isProjectFolder = (path: string): boolean =>
  projectSlugOf(path) !== undefined && path.split("/").length === 2;

/** The role the member acts with: a team admin who is not listed acts as owner (PR3). */
export const effectiveRole = (project: Pick<Project, "myRole">): ProjectRole =>
  project.myRole ?? "owner";

/** Editors and owners check out, edit and commit; readers read and converse (PR3). */
export const mayEdit = (role: ProjectRole): boolean => role !== "reader";

/**
 * Changes are saved directly (KOBE-1203): a shared folder always, a Repo never, a project by its
 * setting. An answer without the setting is an older server's, which has checkouts.
 */
export const savesDirectly = (project: Pick<Project, "kind" | "saveMode">): boolean =>
  project.kind === "folder" || (project.kind !== "repo" && project.saveMode === "direct");

/** The member may change the project's files now, each save being a version. */
export const editsDirectly = (project: Project): boolean =>
  savesDirectly(project) && project.archivedAt === null && mayEdit(effectiveRole(project));

/** What the member may do with a project's file right now (FP3, CM8). */
export type ProjectFileAccess =
  /** Not a project path. */
  | { readonly kind: "none" }
  /** The member may edit and the project saves directly: no checkout (KOBE-1203). */
  | { readonly kind: "direct"; readonly slug: string; readonly project: Project }
  /** Checked out by the member: writable, with Commit… / Update / Discard. */
  | { readonly kind: "checked_out"; readonly slug: string; readonly project: Project }
  /** The member may edit but has not checked out: "Check out to edit". */
  | { readonly kind: "editable"; readonly slug: string; readonly project: Project }
  /** Read-only: a reader, an archived project, or a project not known (yet). */
  | { readonly kind: "readable"; readonly slug: string; readonly project: Project | undefined };

export function projectFileAccess(
  path: string,
  bySlug: ReadonlyMap<string, Project>,
  checkedOut: ReadonlySet<string>,
  /** The shared folders by slug (KOBE-1204): they are in `projects/` too, never in `bySlug`. */
  folders?: ReadonlyMap<string, Project>,
): ProjectFileAccess {
  const slug = projectSlugOf(path);
  if (slug === undefined) return { kind: "none" };
  const project = bySlug.get(slug) ?? folders?.get(slug);
  // An unknown or archived project is readable whatever checkout row exists.
  if (!project || project.archivedAt !== null) return { kind: "readable", slug, project };
  if (editsDirectly(project)) return { kind: "direct", slug, project };
  if (checkedOut.has(slug)) return { kind: "checked_out", slug, project };
  if (mayEdit(effectiveRole(project))) return { kind: "editable", slug, project };
  return { kind: "readable", slug, project };
}

/** Why a reader's project or shared folder doesn't change. */
function readableReason(project: Project | undefined): string {
  return project?.kind === "folder"
    ? "You can read this folder, not change it."
    : "You can read this project, not change it.";
}

/** Why files dropped onto a read-only project folder are refused (FP1). */
export function dropRefusal(access: ProjectFileAccess): string | undefined {
  if (access.kind === "editable") return `Check out to edit: ${access.project.name} is read-only.`;
  if (access.kind === "readable") return readableReason(access.project);
  return undefined;
}

/** Why nothing in an archived shared folder changes (SF7). */
export const FOLDER_ARCHIVED = "This folder is archived, so it can't change.";

export const ROLE_LABELS: Readonly<Record<ProjectRole, string>> = {
  owner: "owner",
  editor: "editor",
  reader: "reader",
};

/** Why a project file opens read-only (FP3), or undefined inside the member's checkout. */
export function projectReadOnlyReason(access: ProjectFileAccess): string | undefined {
  if (access.kind === "none" || access.kind === "checked_out" || access.kind === "direct") {
    return undefined;
  }
  if (access.kind === "editable") {
    return "Project files are read-only until you check the project out.";
  }
  if (!access.project) return "Project files are read-only here.";
  if (access.project.archivedAt !== null) {
    return access.project.kind === "folder"
      ? FOLDER_ARCHIVED
      : "This project is archived: its files are read-only.";
  }
  return readableReason(access.project);
}
