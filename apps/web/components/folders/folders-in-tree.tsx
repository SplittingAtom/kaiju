"use client";

/**
 * The Workspace Rail's Shared Folders section (KOBE-1204; Shared Folders UI1): every folder that is
 * not archived as a row, and an archived one while the conversation on screen has it (KOBE-1210, SF7),
 * its files below it, in the same tree component as Projects and My Files. A
 * folder's files are at `projects/<slug>/` when it is in the member's sandbox and list from its
 * latest version when it is not (`project-heads.ts`), so its rows come from the same file tree.
 */
import { useMemo, useState } from "react";
import { FolderClosedIcon, FolderOpenIcon } from "lucide-react";
import type { FileEntry } from "../../lib/files/api";
import { isMyFile, isReadOnlyPath } from "../../lib/files/format";
import { baseName, joinPath } from "../../lib/files/tree";
import { changesInShort, changesInWords, countMarks, MARK_LABELS } from "../../lib/folders/changes";
import type { Project } from "../../lib/projects/api";
import {
  projectFolderPath,
  PROJECTS_FILTER_AT,
  shapeProjectRows,
  sharedFolderRows,
} from "../../lib/projects/files-panel";
import {
  editsDirectly,
  FOLDER_ARCHIVED,
  effectiveRole,
  isProjectFolder,
  mayEdit,
  projectSlugOf,
  PROJECTS_FOLDER,
  ROLE_LABELS,
} from "../../lib/projects/workspace";
import { isProjectOnly, type ConversationFolder } from "../../lib/folders/conversation-folders";
import type { MenuBindings } from "../../lib/shell/menu";
import { rowBindings } from "../files/file-row-menus";
import { ONLY_MY_FILES } from "../files/file-tree-actions";
import type { RowDecoration, TreeActions } from "../files/file-tree";
import type { useFileActions } from "../files/use-file-actions";
import type { FileTree } from "../files/use-file-tree";
import { ProjectsFilter, ShowAllProjects } from "../files/workspace-tree";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import { useFolderMarks } from "./use-folder-marks";

const CHIP = "text-muted-foreground shrink-0 rounded-full border px-1.5 text-[0.65rem] leading-4";
const MARK = CHIP.replace("text-muted-foreground", "text-foreground font-medium");
const NONE: ReadonlySet<string> = new Set();

export function useFoldersInTree(tree: FileTree, here: FoldersHere | null = null) {
  const ctx = useWorkspaceProjects();
  const [filter, setFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const folders = ctx?.folders;
  const { folders: loads, expanded, limits } = tree;
  const mounted = loads.get(PROJECTS_FOLDER)?.entries;
  const mountedSlugs = useMemo(() => new Set((mounted ?? []).map((e) => e.name)), [mounted]);

  const held = here?.folders;
  const shaped = useMemo(() => {
    const live = [...(folders?.values() ?? [])].filter(
      (f) => f.archivedAt === null || held?.some((h) => h.id === f.id),
    );
    const rows = sharedFolderRows(live, { folders: loads, expanded, limits });
    return shapeProjectRows(rows, {
      chosen: true,
      projects: folders ?? new Map<string, Project>(),
      activeSlug: undefined,
      checkedOut: NONE,
      filter,
      showAll,
    });
  }, [folders, held, loads, expanded, limits, filter, showAll]);

  /** Folders the member may change. */
  const editable = useMemo(() => [...(folders?.values() ?? [])].filter(editsDirectly), [folders]);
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
    if (folder === undefined || folder.archivedAt !== null) return undefined;
    const root = projectFolderPath(folder.slug);
    if (entry.path === root) return folder.changedFiles;
    const inside = entry.path.slice(root.length + 1);
    const marks = marksOf(folder.id);
    return entry.type === "file" ? marks.get(inside) : countMarks(marks, inside);
  };
  /** An archived folder's marks are on its page only (SF7), so nothing here uses them up. */
  const visit = (path: string) => {
    const folder = folderOf(path);
    if (folder?.archivedAt === null) open(folder);
  };
  /**
   * The member opens a folder's row, here or inside a project (the same folder, open in both): a
   * visit. One that was open already, or opens itself, is not.
   */
  const opening = (path: string) => {
    if (isProjectFolder(path) && !expanded.has(path)) visit(path);
  };

  /** In the member's sandbox, as far as their own listing says. */
  const isMounted = (path: string) => mountedSlugs.has(projectSlugOf(path) ?? "");

  return {
    /** The file tree, where opening a folder's row is a visit: this section's and the Projects'. */
    tree: {
      ...tree,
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
    openedFile: visit,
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

/** What changed at a row since the member last opened the folder, in words and as a chip. */
function markAt(work: Pick<FoldersInTree, "changesAt">, entry: FileEntry) {
  const changes = work.changesAt(entry);
  const words = typeof changes === "string" ? MARK_LABELS[changes] : changesInWords(changes);
  if (changes === undefined || words === undefined) return undefined;
  const short = typeof changes === "string" ? words : changesInShort(changes);
  return { words, chip: <span className={MARK}>{short}</span> };
}

/** Why the folder takes no files, if it doesn't. An archived one is still linked from its projects. */
const refusalOf = (folder: Project): string | undefined =>
  folder.archivedAt !== null
    ? FOLDER_ARCHIVED
    : mayEdit(effectiveRole(folder))
      ? undefined
      : "You can read this folder, not change it.";

const notHere = (name: string) =>
  `${name} isn't attached to this conversation, so its files can't be mentioned`;

/** The conversation on screen, or the new one, as far as the rows need it (KOBE-1209). */
export interface FoldersHere {
  /** What is attached to it, and whether the agent can read it. */
  readonly folders: readonly ConversationFolder[];
  /** Only its owner attaches. */
  readonly canChange: boolean;
  /** The new conversation is being created: its folders can't change until that is done. */
  readonly sending?: boolean;
  set(folderId: string, attach: boolean): Promise<string | undefined>;
}

/** Attach to / Detach from this conversation: not for a folder its project has. */
function hereBindings(
  folder: Project,
  here: FoldersHere | null,
  run: (folder: Project, attach: boolean) => void,
): MenuBindings {
  if (here === null || !here.canChange || here.sending === true) return {};
  const held = here.folders.find((f) => f.id === folder.id);
  if (held === undefined) {
    return folder.archivedAt === null
      ? { "attach-folder-here": { onSelect: () => run(folder, true) } }
      : {};
  }
  return isProjectOnly(held)
    ? {}
    : { "detach-folder-here": { onSelect: () => run(folder, false) } };
}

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
  here = null,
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
    | "attachHere"
  >;
  /** Slugs whose files the member may change (`WorkspaceProjects.writable`). */
  readonly checkedOut: ReadonlySet<string> | undefined;
  readonly expanded: ReadonlySet<string>;
  readonly onOpenFile: ((entry: FileEntry) => void) | undefined;
  readonly onMention: ((entry: FileEntry) => void) | undefined;
  readonly onOpenPage: (folderId: string) => void;
  /** "Used in (N threads)" of a file. */
  readonly usedIn: (entry: FileEntry) => MenuBindings;
  /** The conversation on screen; null outside the chat. */
  readonly here?: FoldersHere | null;
}): TreeActions {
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
    onMove: (row, folder) =>
      void act.move(row.path, joinPath(folder, baseName(row.path)), "Moved", row.type),
    onUpload: (folder, items) => void act.uploadInto(folder, items),
    receives: (row, path) => {
      const folder = work.folderOf(path);
      if (folder === undefined) return undefined;
      const refusal = refusalOf(folder);
      if (refusal !== undefined) return { refusal };
      if (projectSlugOf(row.path) === folder.slug) return "move";
      return isMyFile(row.path) ? "add" : { refusal: ONLY_MY_FILES };
    },
    onAdd: (row, folder) => act.askToAdd(row, folder, "folders"),
    onRefusedRow: act.refuseRow,
    checkedOut,
    mentionRefusal,
    onRefusedDrop: act.note,
    dropRefusal: (path) => {
      const folder = work.folderOf(path);
      return folder && refusalOf(folder);
    },
    decorate: (entry): RowDecoration | undefined => {
      const changes = markAt(work, entry);
      if (!isProjectFolder(entry.path)) {
        if (changes === undefined) return undefined;
        const { words, chip } = changes;
        return {
          label: entry.name,
          title: `${entry.path} · ${words}`,
          kind: "Folder",
          description: isReadOnlyPath(entry.path, checkedOut) ? `${words}, read-only` : words,
          chips: chip,
        };
      }
      const folder = work.folderOf(entry.path);
      const role = folder ? ROLE_LABELS[effectiveRole(folder)] : undefined;
      const held = here?.folders.find((f) => f.id === folder?.id);
      // SF7: nobody's role counts while it is archived.
      const state = folder !== undefined && folder.archivedAt !== null ? "Archived" : role;
      return {
        active: held !== undefined && held.available !== false,
        label: folder?.name ?? entry.name,
        title: [folder?.name ?? entry.name, folder?.description, state, changes?.words]
          .filter(Boolean)
          .join(" · "),
        icon: expanded.has(entry.path) ? FolderOpenIcon : FolderClosedIcon,
        kind: "Shared folder",
        description: [state, changes?.words].filter(Boolean).join(", "),
        chips: (
          <>
            {changes?.chip}
            {state && <span className={CHIP}>{state}</span>}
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
          ? hereBindings(folder, here, (f, attach) => void act.attachHere(f, attach, here?.set))
          : {}),
        ...(folder && isProjectFolder(entry.path)
          ? { "open-folder-page": { onSelect: () => onOpenPage(folder.id) } }
          : {}),
      };
    },
  };
}

/**
 * The Projects tree with the folders attached to its projects (AT1): their rows do what they do in
 * the Shared Folders section, and say that they are links.
 */
export function withFolderLinks(
  projects: TreeActions,
  folders: TreeActions,
  work: Pick<FoldersInTree, "folderOf" | "changesAt">,
): TreeActions {
  const of = (path: string) => (work.folderOf(path) === undefined ? projects : folders);
  return {
    ...projects,
    onOpenFile: (entry) => of(entry.path).onOpenFile?.(entry),
    bindings: (entry) => of(entry.path).bindings(entry),
    onMove: (row, folder) => of(folder).onMove(row, folder),
    onUpload: (folder, items) => of(folder).onUpload(folder, items),
    receives: (row, folder, own) => {
      if (of(folder) === folders) return folders.receives?.(row, folder, own);
      // A file of a shared folder stays in it, as when it is dragged from the other section.
      const linked = of(row.path) === folders;
      return (
        projects.receives?.(row, folder, own && !linked) ??
        (linked ? { refusal: ONLY_MY_FILES } : undefined)
      );
    },
    // Shown where it was dropped, not in the other section.
    onAdd: (row, folder) => projects.onAdd?.(row, folder),
    dropRefusal: (path) => of(path).dropRefusal?.(path),
    mentionRefusal: (path) => of(path).mentionRefusal?.(path),
    decorate: (entry) => {
      const shown = of(entry.path).decorate?.(entry);
      const folder = work.folderOf(entry.path);
      if (shown === undefined || folder === undefined || !isProjectFolder(entry.path)) return shown;
      const archived = folder.archivedAt !== null;
      const words = archived ? "attached, archived" : "attached";
      return {
        ...shown,
        title: `${shown.title} · attached`,
        description: archived ? words : `${words}, ${shown.description}`,
        chips: (
          <>
            {markAt(work, entry)?.chip}
            <span className={CHIP}>{words}</span>
          </>
        ),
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
