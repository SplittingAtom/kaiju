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
import { isReadOnlyPath } from "../../lib/files/format";
import { splitProjectRows, visibleRows } from "../../lib/files/tree";
import { changesInShort, changesInWords, countMarks, MARK_LABELS } from "../../lib/folders/changes";
import type { Project } from "../../lib/projects/api";
import {
  projectFolderPath,
  PROJECTS_FILTER_AT,
  shapeProjectRows,
  unmountedProjectEntry,
} from "../../lib/projects/files-panel";
import {
  effectiveRole,
  isProjectFolder,
  mayEdit,
  projectSlugOf,
  PROJECTS_FOLDER,
  ROLE_LABELS,
} from "../../lib/projects/workspace";
import type { MenuBindings } from "../../lib/shell/menu";
import { rowBindings } from "../files/file-row-menus";
import type { RowDecoration, TreeActions } from "../files/file-tree";
import type { useFileActions } from "../files/use-file-actions";
import type { FileTree } from "../files/use-file-tree";
import { ProjectsFilter, ShowAllProjects } from "../files/workspace-tree";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import { useFolderMarks } from "./use-folder-marks";

const CHIP = "text-muted-foreground shrink-0 rounded-full border px-1.5 text-[0.65rem] leading-4";
const MARK = CHIP.replace("text-muted-foreground", "text-foreground font-medium");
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

  const folderOf = (path: string): Project | undefined => folders?.get(projectSlugOf(path) ?? "");

  const shown = useMemo(
    () =>
      [...(folders?.values() ?? [])].filter(
        (f) => f.archivedAt === null && expanded.has(projectFolderPath(f.slug)),
      ),
    [folders, expanded],
  );
  const { marksOf, open } = useFolderMarks(ctx?.foldersApi, shown);
  /** A file's mark, or how many files below a folder have one (KOBE-1207). */
  const changesAt = (entry: FileEntry) => {
    const folder = folderOf(entry.path);
    if (folder === undefined) return undefined;
    const root = projectFolderPath(folder.slug);
    if (entry.path === root) return folder.changedFiles;
    const inside = entry.path.slice(root.length + 1);
    const marks = marksOf(folder.id);
    return entry.type === "file" ? marks.get(inside) : countMarks(marks, inside);
  };
  /** The member opens a folder's row: a visit. One that was open already, or opens itself, is not. */
  const opening = (path: string) => {
    const folder = isProjectFolder(path) && !expanded.has(path) ? folderOf(path) : undefined;
    if (folder) open(folder);
  };

  /** In the member's sandbox, as far as their own listing says. */
  const isMounted = (path: string) => mountedSlugs.has(projectSlugOf(path) ?? "");

  return {
    /** The section's tree: the whole one's, with only its rows. */
    tree: {
      ...tree,
      rows: shaped.rows,
      toggle: (path: string) => {
        opening(path);
        tree.toggle(path);
      },
      expand: (path: string) => {
        opening(path);
        tree.expand(path);
      },
    },
    changesAt,
    /** The member opens one of a folder's files. */
    openedFile: (path: string) => {
      const folder = folderOf(path);
      if (folder) open(folder);
    },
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
  };
}

export type FoldersInTree = ReturnType<typeof useFoldersInTree>;

const notHere = (name: string) =>
  `${name} isn't attached to this conversation, so its files can't be mentioned`;

/**
 * What the section's rows do: open and read, the folder's page, and for members who can edit it the
 * file actions of a project that saves directly (KOBE-1203): rename, move and delete here, Upload and
 * New folder in My Files' header. Dragging is KOBE-1206.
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
    "setDialog" | "download" | "copyPath" | "note"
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
  const nothing = () => undefined;
  const mentionRefusal = (path: string) => {
    const folder = work.folderOf(path);
    return folder !== undefined && !work.isMounted(path) ? notHere(folder.name) : undefined;
  };
  const openFile =
    onOpenFile &&
    ((entry: FileEntry) => {
      work.openedFile(entry.path);
      onOpenFile(entry);
    });
  const ask = (kind: "rename" | "move" | "delete") => (entry: FileEntry) =>
    act.setDialog({ kind, entry });
  const [rename, move, remove] = [ask("rename"), ask("move"), ask("delete")];
  return {
    onOpenFile: openFile,
    onRename: rename,
    onDelete: remove,
    onMove: nothing,
    onUpload: nothing,
    noDrops: true,
    checkedOut,
    mentionRefusal,
    onRefusedDrop: act.note,
    dropRefusal: (path) => {
      const folder = work.folderOf(path);
      if (folder === undefined) return undefined;
      return mayEdit(effectiveRole(folder))
        ? `Files can't be dropped on ${folder.name} yet: select it, then use Upload.`
        : "You can read this folder, not change it.";
    },
    decorate: (entry): RowDecoration | undefined => {
      const changes = work.changesAt(entry);
      const words = typeof changes === "string" ? MARK_LABELS[changes] : changesInWords(changes);
      const mark = words !== undefined && changes !== undefined && (
        <span className={MARK}>
          {typeof changes === "string" ? words : changesInShort(changes)}
        </span>
      );
      if (!isProjectFolder(entry.path)) {
        if (words === undefined) return undefined;
        return {
          label: entry.name,
          title: `${entry.path} · ${words}`,
          kind: "Folder",
          description: isReadOnlyPath(entry.path, checkedOut) ? `${words}, read-only` : words,
          chips: mark,
        };
      }
      const folder = work.folderOf(entry.path);
      const role = folder ? ROLE_LABELS[effectiveRole(folder)] : undefined;
      return {
        label: folder?.name ?? entry.name,
        title: [folder?.name ?? entry.name, folder?.description, role, words]
          .filter(Boolean)
          .join(" · "),
        icon: expanded.has(entry.path) ? FolderOpenIcon : FolderClosedIcon,
        kind: "Shared folder",
        description: [role, words].filter(Boolean).join(", "),
        chips: (
          <>
            {mark}
            {role && <span className={CHIP}>{role}</span>}
          </>
        ),
      };
    },
    bindings: (entry): MenuBindings => {
      const folder = work.folderOf(entry.path);
      const mounted = work.isMounted(entry.path);
      const { "copy-file-path": copyPath, ...rest } = rowBindings(entry, checkedOut, {
        onOpen: entry.type === "file" && openFile ? () => openFile(entry) : undefined,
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
