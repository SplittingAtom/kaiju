"use client";

/**
 * The Workspace Rail's Shared Folders section (KOBE-1204; Shared Folders UI1): every folder that is
 * not archived as a row, its files below it, in the same tree component as Projects and My Files. A
 * folder's files are at `projects/<slug>/` when it is in the member's sandbox and list from its
 * latest version when it is not (`project-heads.ts`), so its rows come from the same file tree.
 */
import { useMemo, useState } from "react";
import { FolderClosedIcon, FolderOpenIcon } from "lucide-react";
import type { FileEntry } from "../../lib/files/api";
import { isMyFile } from "../../lib/files/format";
import { baseName, joinPath, splitProjectRows, visibleRows } from "../../lib/files/tree";
import type { Project } from "../../lib/projects/api";
import {
  PROJECTS_FILTER_AT,
  shapeProjectRows,
  unmountedProjectEntry,
} from "../../lib/projects/files-panel";
import {
  editsDirectly,
  effectiveRole,
  isProjectFolder,
  mayEdit,
  projectSlugOf,
  PROJECTS_FOLDER,
  ROLE_LABELS,
} from "../../lib/projects/workspace";
import type { MenuBindings } from "../../lib/shell/menu";
import { rowBindings } from "../files/file-row-menus";
import { ONLY_MY_FILES } from "../files/file-tree-actions";
import type { RowDecoration, TreeActions } from "../files/file-tree";
import type { useFileActions } from "../files/use-file-actions";
import type { FileTree } from "../files/use-file-tree";
import { ProjectsFilter, ShowAllProjects } from "../files/workspace-tree";
import { useWorkspaceProjects } from "../projects/workspace-projects";

const CHIP = "text-muted-foreground shrink-0 rounded-full border px-1.5 text-[0.65rem] leading-4";
const NONE: ReadonlySet<string> = new Set();

export function useFoldersInTree(tree: FileTree) {
  const ctx = useWorkspaceProjects();
  const [filter, setFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const folders = ctx?.folders;
  const { folders: loads, expanded, limits } = tree;
  const mounted = loads.get(PROJECTS_FOLDER)?.entries;
  const mountedSlugs = useMemo(() => new Set((mounted ?? []).map((e) => e.name)), [mounted]);

  const shaped = useMemo(() => {
    const live = [...(folders?.values() ?? [])].filter((f) => f.archivedAt === null);
    const loaded = new Map(loads);
    const listed = (entries: readonly FileEntry[]) => ({
      entries,
      nextCursor: null,
      loading: false,
      error: null,
    });
    loaded.set(
      "",
      listed([
        {
          ...unmountedProjectEntry({ slug: "", updatedAt: "" }),
          name: PROJECTS_FOLDER,
          path: PROJECTS_FOLDER,
        },
      ]),
    );
    loaded.set(PROJECTS_FOLDER, listed(live.map((f) => unmountedProjectEntry(f))));
    const rows = splitProjectRows(
      visibleRows(loaded, new Set([...expanded, PROJECTS_FOLDER]), limits),
    ).projects;
    return shapeProjectRows(rows, {
      projects: folders ?? new Map<string, Project>(),
      activeSlug: undefined,
      checkedOut: NONE,
      filter,
      showAll,
    });
  }, [folders, loads, expanded, limits, filter, showAll]);

  /** Folders the member may change. */
  const editable = useMemo(() => [...(folders?.values() ?? [])].filter(editsDirectly), [folders]);
  const folderOf = (path: string): Project | undefined => folders?.get(projectSlugOf(path) ?? "");
  /** In the member's sandbox, as far as their own listing says. */
  const isMounted = (path: string) => mountedSlugs.has(projectSlugOf(path) ?? "");

  return {
    rows: shaped.rows,
    total: shaped.total,
    hidden: shaped.hidden,
    filter,
    setFilter,
    showAll,
    setShowAll,
    status: ctx?.foldersStatus ?? "idle",
    retry: () => ctx?.reload(),
    /** The header's count: null until the folders are read. */
    count: ctx?.foldersStatus === "ready" ? shaped.total : null,
    folderOf,
    isMounted,
    editable,
  };
}

export type FoldersInTree = ReturnType<typeof useFoldersInTree>;

const READ_ONLY = "You can read this folder, not change it.";

const notHere = (name: string) =>
  `${name} isn't attached to this conversation, so its files can't be mentioned`;

/**
 * What the section's rows do: open and read, the folder's page, and for members who can edit it the
 * file actions of a project that saves directly (KOBE-1203): rename, move and delete here, Upload and
 * New folder in My Files' header. Rows of My Files and files from the computer are dropped on it
 * (KOBE-1206).
 */
export function folderTreeActions({
  work,
  act,
  checkedOut,
  expanded,
  onOpenFile,
  onMention,
  onOpenPage,
  usedIn,
}: {
  readonly work: FoldersInTree;
  readonly act: Pick<
    ReturnType<typeof useFileActions>,
    | "setDialog"
    | "download"
    | "copyPath"
    | "note"
    | "move"
    | "uploadInto"
    | "askToAdd"
    | "refuseRow"
  >;
  /** Slugs whose files the member may change (`WorkspaceProjects.writable`). */
  readonly checkedOut: ReadonlySet<string> | undefined;
  readonly expanded: ReadonlySet<string>;
  readonly onOpenFile: ((entry: FileEntry) => void) | undefined;
  readonly onMention: ((entry: FileEntry) => void) | undefined;
  readonly onOpenPage: (folderId: string) => void;
  /** "Used in (N threads)" of a file. */
  readonly usedIn: (entry: FileEntry) => MenuBindings;
}): TreeActions {
  const mentionRefusal = (path: string) => {
    const folder = work.folderOf(path);
    return folder !== undefined && !work.isMounted(path) ? notHere(folder.name) : undefined;
  };
  const ask = (kind: "rename" | "move" | "delete") => (entry: FileEntry) =>
    act.setDialog({ kind, entry });
  const [rename, move, remove] = [ask("rename"), ask("move"), ask("delete")];
  return {
    onOpenFile,
    onRename: rename,
    onDelete: remove,
    onMove: (row, folder) =>
      void act.move(row.path, joinPath(folder, baseName(row.path)), "Moved", row.type),
    onUpload: (folder, items) => void act.uploadInto(folder, items),
    receives: (row, path, own) => {
      const folder = work.folderOf(path);
      if (folder === undefined) return undefined;
      if (!mayEdit(effectiveRole(folder))) return { refusal: READ_ONLY };
      if (own && projectSlugOf(row.path) === folder.slug) return undefined;
      return isMyFile(row.path) ? "add" : { refusal: ONLY_MY_FILES };
    },
    onAdd: act.askToAdd,
    onRefusedRow: act.refuseRow,
    checkedOut,
    mentionRefusal,
    onRefusedDrop: act.note,
    dropRefusal: (path) => {
      const folder = work.folderOf(path);
      return folder === undefined || mayEdit(effectiveRole(folder)) ? undefined : READ_ONLY;
    },
    decorate: (entry): RowDecoration | undefined => {
      if (!isProjectFolder(entry.path)) return undefined;
      const folder = work.folderOf(entry.path);
      const role = folder ? ROLE_LABELS[effectiveRole(folder)] : undefined;
      return {
        label: folder?.name ?? entry.name,
        title: [folder?.name ?? entry.name, folder?.description, role].filter(Boolean).join(" · "),
        icon: expanded.has(entry.path) ? FolderOpenIcon : FolderClosedIcon,
        kind: "Shared folder",
        description: role ?? "",
        chips: role && <span className={CHIP}>{role}</span>,
      };
    },
    bindings: (entry): MenuBindings => {
      const folder = work.folderOf(entry.path);
      const mounted = work.isMounted(entry.path);
      const { "copy-file-path": copyPath, ...rest } = rowBindings(entry, checkedOut, {
        onOpen: entry.type === "file" && onOpenFile ? () => onOpenFile(entry) : undefined,
        onMention: mounted && onMention ? () => onMention(entry) : undefined,
        onDownload: () => void act.download(entry),
        onCopyPath: () => act.copyPath(entry),
        onRename: () => rename(entry),
        onMove: () => move(entry),
        onDelete: () => remove(entry),
        onPromote: undefined,
      });
      return {
        ...(entry.type === "file" ? usedIn(entry) : {}),
        ...rest,
        // The path is the sandbox's: nothing is there while the folder isn't.
        ...(mounted && copyPath ? { "copy-file-path": copyPath } : {}),
        ...(folder && isProjectFolder(entry.path)
          ? { "open-folder-page": { onSelect: () => onOpenPage(folder.id) } }
          : {}),
      };
    },
  };
}

export function FoldersFilter({ work }: { readonly work: FoldersInTree }) {
  if (work.total < PROJECTS_FILTER_AT) return null;
  return (
    <ProjectsFilter label="Filter shared folders" value={work.filter} onChange={work.setFilter} />
  );
}

/** Below the tree: Show all, the one line of an empty section, and a list that could not be read. */
export function FoldersStatus({
  work,
  canCreate,
  onShare,
}: {
  readonly work: FoldersInTree;
  readonly canCreate: boolean;
  /** Asks which folder of My files to share (KOBE-1205). */
  readonly onShare: () => void;
}) {
  if (work.status === "error") {
    return (
      <p role="alert" className="m-0 ps-0.5 text-xs">
        The shared folders could not be read.{" "}
        <button type="button" className="underline" onClick={work.retry}>
          Try again
        </button>
      </p>
    );
  }
  if (work.hidden > 0 && !work.showAll && work.filter === "") {
    return <ShowAllProjects total={work.total} onShow={() => work.setShowAll(true)} />;
  }
  if (work.rows.length > 0 || work.status !== "ready") return null;
  if (work.filter !== "") {
    return <p className="text-muted-foreground m-0 ps-0.5 text-xs">No shared folder matches.</p>;
  }
  return canCreate ? (
    <button
      type="button"
      className="text-muted-foreground self-start ps-0.5 text-xs underline"
      onClick={onShare}
    >
      Share a folder
    </button>
  ) : (
    <p className="text-muted-foreground m-0 ps-0.5 text-xs">No shared folders yet.</p>
  );
}
