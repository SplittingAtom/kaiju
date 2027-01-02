import type { FileEntry } from "../../lib/files/api";
import { isTextPreview } from "../../lib/files/editor";
import { isReadOnlyPath } from "../../lib/files/format";
import { previewOf } from "../../lib/files/preview";
import { hostOf } from "../../lib/admin/git/labels";
import { hostLink } from "../../lib/projects/repo";
import type { MenuBindings } from "../../lib/shell/menu";
import type { FileThreads } from "../../lib/threads/file-links";
import { threadsUsing, usedInLabel } from "../../lib/threads/file-map";
import type { ProjectRef, WorkAction } from "../projects/project-work";
import type { RepoInfo } from "../projects/workspace-repos";
import type { useProjectsInTree } from "./workspace-tree";

/**
 * A row's ⋯ menu (KOBE-292, KOBE-304): Open, Mention in message (files, KOBE-374), Download,
 * History (a text file the member may write, KOBE-877), Rename, Move to…, Copy path, Promote to
 * project… and Share with workspace… (a My files folder, KOBE-586, KOBE-1205), Add to shared
 * folder… (KOBE-1206), Delete.
 */
export function rowBindings(
  entry: FileEntry,
  checkedOut: ReadonlySet<string> | undefined,
  handlers: {
    readonly onOpen: (() => void) | undefined;
    readonly onMention: (() => void) | undefined;
    readonly onDownload: () => void;
    readonly onRename: () => void;
    readonly onMove: () => void;
    readonly onCopyPath: () => void;
    readonly onDelete: () => void;
    /** Present only where the row offers it (PF1: a My files folder, team admins and contributors). */
    readonly onPromote: (() => void) | undefined;
    /** Share with workspace… (KOBE-1205), on the same rows. */
    readonly onShare?: (() => void) | undefined;
    /** Add to shared folder… (KOBE-1206), on a My files row when there is one to add to. */
    readonly onAdd?: (() => void) | undefined;
    /** Opens the file with its History (KOBE-877); absent: no such item. */
    readonly onHistory?: (() => void) | undefined;
  },
): MenuBindings {
  const readOnly = isReadOnlyPath(entry.path, checkedOut);
  const change = (onSelect: () => void, destructive = false) => ({
    onSelect,
    movesFocus: true,
    ...(destructive ? { destructive } : {}),
  });
  return {
    ...(handlers.onOpen ? { "open-file": { onSelect: handlers.onOpen } } : {}),
    // Focus goes to the composer, so the menu doesn't give it back to its button.
    ...(entry.type === "file" && handlers.onMention
      ? { "mention-file": { onSelect: handlers.onMention, movesFocus: true } }
      : {}),
    ...(entry.type === "file" ? { "download-file": { onSelect: handlers.onDownload } } : {}),
    ...(entry.type === "file" &&
    !readOnly &&
    handlers.onHistory &&
    isTextPreview(previewOf(entry.path))
      ? { "file-history": { onSelect: handlers.onHistory } }
      : {}),
    ...(readOnly
      ? {}
      : { "rename-file": change(handlers.onRename), "move-file": change(handlers.onMove) }),
    "copy-file-path": { onSelect: handlers.onCopyPath },
    ...(handlers.onPromote ? { "promote-to-project": change(handlers.onPromote) } : {}),
    ...(handlers.onShare ? { "share-with-workspace": change(handlers.onShare) } : {}),
    ...(handlers.onAdd ? { "add-to-shared-folder": change(handlers.onAdd) } : {}),
    ...(readOnly ? {} : { "delete-file": change(handlers.onDelete, true) }),
  };
}

/** "Used in (N threads)" (TFM4): the threads that read or wrote the file, as a submenu. */
export function usedInBindings(
  entry: FileEntry,
  fileThreads: ReadonlyMap<string, FileThreads>,
  openThread: ((threadId: string) => void) | undefined,
): MenuBindings {
  if (openThread === undefined || entry.type !== "file") return {};
  const uses = threadsUsing(entry.path, false, new Map(), fileThreads);
  const count = uses.length + (fileThreads.get(entry.path)?.more ?? 0);
  if (count === 0) return {};
  return {
    "file-used-in":
      uses.length === 0
        ? { label: usedInLabel(count), blocker: "Only in threads you can't open." }
        : {
            label: usedInLabel(count),
            choices: uses.map((t) => ({
              key: t.threadId,
              label: t.title || "Untitled conversation",
              onSelect: () => openThread(t.threadId),
            })),
          },
  };
}

type KnownProject = NonNullable<ReturnType<ReturnType<typeof useProjectsInTree>["projectOf"]>>;

/** What a Repo panel shows: the Repo's details, or the Convert to repo dialog (KOBE-768). */
export type RepoPanelKind = "details" | "convert";

/**
 * A Repo's own items (KOBE-768, G19): Open on <host> (only to the connection's own host, in a new
 * tab without an opener or referrer) and Repo details…; Convert to repo… on a project the member
 * may convert (G16).
 */
export function repoBindings(
  ref: ProjectRef,
  repo: {
    readonly isRepo: boolean;
    readonly info: RepoInfo | undefined;
    readonly convert: boolean;
  },
  onRepo: (ref: ProjectRef, kind: RepoPanelKind) => void,
): MenuBindings {
  const panel = (kind: RepoPanelKind) => ({ onSelect: () => onRepo(ref, kind), movesFocus: true });
  if (!repo.isRepo) return repo.convert ? { "convert-to-repo": panel("convert") } : {};
  const view = repo.info?.view ?? null;
  const link = view === null ? null : hostLink(view);
  return {
    ...(view !== null && link !== null
      ? {
          "open-repo-on-host": {
            label: `Open on ${hostOf(view.baseUrl)}`,
            onSelect: () => void window.open(link, "_blank", "noopener,noreferrer"),
          },
        }
      : {}),
    "repo-details": panel("details"),
  };
}

/**
 * A project folder's own items (Workspaces FP4, CM): commit, update, discard or check out; and,
 * for a project other than the conversation's, new conversation in it or move this one there.
 */
export function projectBindings(
  project: KnownProject,
  activeProjectId: string | null,
  handlers: {
    readonly onAction: (ref: ProjectRef, action: WorkAction) => void;
    readonly onNewConversationIn: ((project: ProjectRef) => void) | undefined;
    readonly onMoveHere: ((ref: ProjectRef) => void) | undefined;
    readonly onOpenPage: (projectId: string) => void;
    /** Present for members who can create a shared folder (KOBE-1205); Repos never offer it. */
    readonly onCopy?: (() => void) | undefined;
  },
): MenuBindings {
  const ref = { id: project.project.id, name: project.project.name };
  const act = (action: WorkAction) => ({
    onSelect: () => handlers.onAction(ref, action),
    movesFocus: true,
  });
  const { onNewConversationIn, onMoveHere } = handlers;
  return {
    ...(project.kind === "checked_out"
      ? {
          "commit-project": act("commit"),
          "update-project": act("update"),
          "discard-project": { ...act("discard"), destructive: true },
        }
      : project.kind === "editable"
        ? { "checkout-project": act("checkout") }
        : {}),
    ...(project.project.id === activeProjectId
      ? {}
      : {
          ...(onNewConversationIn
            ? {
                "new-conversation-in-project": {
                  onSelect: () => onNewConversationIn(ref),
                  movesFocus: true,
                },
              }
            : {}),
          ...(onMoveHere
            ? {
                "move-conversation-here": {
                  onSelect: () => onMoveHere(ref),
                  movesFocus: true,
                },
              }
            : {}),
        }),
    ...(handlers.onCopy && project.project.kind !== "repo"
      ? { "copy-project-to-folder": { onSelect: handlers.onCopy, movesFocus: true } }
      : {}),
    "open-project-page": { onSelect: () => handlers.onOpenPage(project.project.id) },
  };
}
