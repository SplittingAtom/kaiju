import type { FileEntry } from "../../lib/files/api";
import { isMyFile } from "../../lib/files/format";
import type { DroppedItems } from "../../lib/files/drop";
import { baseName, joinPath } from "../../lib/files/tree";
import { isProjectFolder } from "../../lib/projects/workspace";
import { offersPromote } from "../../lib/projects/promote";
import type { MenuBindings } from "../../lib/shell/menu";
import type { FileThreads } from "../../lib/threads/file-links";
import type { ProjectRef, WorkAction } from "../projects/project-work";
import {
  projectBindings,
  repoBindings,
  rowBindings,
  usedInBindings,
  type RepoPanelKind,
} from "./file-row-menus";
import type { Dragging, TreeActions } from "./file-tree";
import type { useFileActions } from "./use-file-actions";
import type { FileTree } from "./use-file-tree";
import type { useProjectsInTree } from "./workspace-tree";

/** Why a row that is not of My files is not added. */
export const ONLY_MY_FILES = "Only files and folders of My files can be added here.";

const CHANGE_ITEMS: ReadonlySet<string> = new Set(["rename-file", "move-file", "delete-file"]);

/**
 * What the file browser's two trees do with a row (KOBE-292, KOBE-304, Workspaces FP4): `actions`
 * for My files; `projectActions` adds the project folders' own items and decorations.
 */
export function treeActions({
  work,
  act,
  tree,
  fileThreads,
  fileLinks,
  focusRow,
  onOpenFile,
  onHistory,
  onMention,
  canCreateProjects,
  activeProjectId,
  onNewConversationIn,
  onMoveHere,
  onProjectAction,
  onOpenProjectPage,
  onRepo,
  onCopyProject,
  canAdd,
}: {
  readonly work: ReturnType<typeof useProjectsInTree>;
  readonly act: ReturnType<typeof useFileActions>;
  readonly tree: Pick<FileTree, "expand">;
  readonly fileThreads: ReadonlyMap<string, FileThreads>;
  readonly fileLinks: { openThread(threadId: string): void } | undefined;
  readonly focusRow: (path: string) => void;
  readonly onOpenFile: ((entry: FileEntry) => void) | undefined;
  /** KOBE-877: opens a file with its History. */
  readonly onHistory?: ((entry: FileEntry) => void) | undefined;
  readonly onMention: ((entry: FileEntry) => string | undefined) | undefined;
  readonly canCreateProjects: boolean;
  readonly activeProjectId: string | null;
  readonly onNewConversationIn: ((project: ProjectRef) => void) | undefined;
  readonly onMoveHere: ((project: ProjectRef) => Promise<string | undefined>) | undefined;
  readonly onProjectAction: (project: ProjectRef, action: WorkAction) => void;
  readonly onOpenProjectPage: (projectId: string) => void;
  /** KOBE-768: a Repo's details, or Convert to repo…. */
  readonly onRepo: (project: ProjectRef, kind: RepoPanelKind) => void;
  /** KOBE-1205: Copy to a new shared folder…. */
  readonly onCopyProject: (projectId: string) => void;
  /** KOBE-1206: there is a shared folder the member may add files to. */
  readonly canAdd: boolean;
}): { readonly actions: TreeActions; readonly projectActions: TreeActions } {
  const { checkedOut } = work;
  const { setDialog } = act;
  // A file of a project that is not mounted is listed, not in the sandbox: it opens nowhere.
  const notMounted = (entry: FileEntry) => work.mentionRefusal(entry.path) !== undefined;
  const openHere = onOpenFile
    ? (entry: FileEntry) => {
        const refused = work.mentionRefusal(entry.path);
        if (refused === undefined) return onOpenFile(entry);
        act.note(refused.replace("to mention its files", "to open its files"));
      }
    : undefined;
  /** Where saves go straight to the project, its History has the versions (KOBE-1203). */
  const isDirect = (entry: FileEntry) => work.projectOf(entry.path)?.kind === "direct";
  /** A file that opens nowhere here can still be renamed, moved and deleted in its project. */
  const changesOnly = (entry: FileEntry): MenuBindings => {
    if (!isDirect(entry)) return {};
    const own = rowBindings(entry, checkedOut, changes(entry));
    return Object.fromEntries(
      Object.entries(own).filter(([id]) => CHANGE_ITEMS.has(id)),
    ) as MenuBindings;
  };
  const changes = (entry: FileEntry) => ({
    onOpen: undefined,
    onMention: undefined,
    onPromote: undefined,
    onDownload: () => void act.download(entry),
    onRename: () => setDialog({ kind: "rename", entry }),
    onMove: () => setDialog({ kind: "move", entry }),
    onCopyPath: () => act.copyPath(entry),
    onDelete: () => setDialog({ kind: "delete", entry }),
  });
  const actions = {
    onOpenFile: openHere,
    mentionRefusal: work.mentionRefusal,
    bindings: (entry: FileEntry): MenuBindings =>
      entry.type === "file" && notMounted(entry)
        ? changesOnly(entry)
        : {
            ...usedInBindings(
              entry,
              fileThreads,
              fileLinks && ((threadId) => fileLinks.openThread(threadId)),
            ),
            ...rowBindings(entry, checkedOut, {
              ...changes(entry),
              onOpen:
                entry.type === "dir"
                  ? () => {
                      tree.expand(entry.path);
                      focusRow(entry.path);
                    }
                  : openHere && (() => openHere(entry)),
              onMention: onMention && (() => act.mention(entry)),
              onHistory: onHistory && !isDirect(entry) ? () => onHistory(entry) : undefined,
              onPromote: offersPromote(entry, canCreateProjects)
                ? () => setDialog({ kind: "promote", entry })
                : undefined,
              onShare: offersPromote(entry, canCreateProjects)
                ? () => setDialog({ kind: "share", entry })
                : undefined,
              onAdd:
                canAdd && isMyFile(entry.path)
                  ? () => setDialog({ kind: "add", entry })
                  : undefined,
            }),
          },
    onRename: (entry: FileEntry) => setDialog({ kind: "rename", entry }),
    onDelete: (entry: FileEntry) => setDialog({ kind: "delete", entry }),
    onMove: (dragging: Dragging, folder: string) =>
      void act.move(
        dragging.path,
        joinPath(folder, baseName(dragging.path)),
        "Moved",
        dragging.type,
      ),
    onUpload: (folder: string, items: DroppedItems) => void act.uploadInto(folder, items),
    checkedOut,
    dropRefusal: work.dropRefusal,
    onRefusedDrop: (reason: string) => act.note(reason),
    onRefusedRow: act.refuseRow,
  };
  const projectActions = {
    ...actions,
    decorate: work.decorate,
    // A project that saves directly takes rows of My files as a shared folder does.
    receives: (row: Dragging, folder: string, own: boolean) => {
      if (own) return undefined;
      const refusal = work.dropRefusal(folder);
      if (refusal !== undefined) return { refusal };
      if (work.projectOf(folder)?.kind !== "direct") return undefined;
      return isMyFile(row.path) ? ("add" as const) : { refusal: ONLY_MY_FILES };
    },
    onAdd: (row: Dragging, folder: string) => act.askToAdd(row, folder, "projects"),
    bindings: (entry: FileEntry): MenuBindings => {
      const own = actions.bindings(entry);
      const project = isProjectFolder(entry.path) ? work.projectOf(entry.path) : undefined;
      if (!project) return own;
      const p = project.project;
      return {
        ...own,
        ...projectBindings(project, activeProjectId, {
          onAction: onProjectAction,
          onNewConversationIn,
          onMoveHere: onMoveHere && ((ref) => void act.moveHere(ref)),
          onOpenPage: onOpenProjectPage,
          onCopy: canCreateProjects ? () => onCopyProject(p.id) : undefined,
        }),
        ...repoBindings(
          { id: p.id, name: p.name },
          { isRepo: p.kind === "repo", info: work.repoOf(p.id), convert: work.offersConvert(p) },
          onRepo,
        ),
      };
    },
  };
  return { actions, projectActions };
}
