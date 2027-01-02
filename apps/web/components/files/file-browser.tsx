"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FileEntry, FilesApi } from "../../lib/files/api";
import { expandedKey, splitProjectRows } from "../../lib/files/tree";
import { ErrorNotice } from "../admin/error-notice";
import { FileTreeView } from "./file-tree";
import { useFileTree } from "./use-file-tree";
import type { FileLinksApi } from "../../lib/threads/file-links";
import { useFileThreads } from "../shell/use-file-links";
import { useProjectHeads } from "./project-heads";
import {
  NoProjects,
  ProjectsFilter,
  ProjectsHeader,
  RefreshFiles,
  ShowAllProjects,
  useProjectsInTree,
  WorkspaceHeader,
} from "./workspace-tree";
import { ProjectWorkPanel, type ProjectRef, type WorkAction } from "../projects/project-work";
import { ConvertDialog } from "../projects/convert-dialog";
import { RepoNotices } from "../projects/repo-notices";
import { RepoPanel } from "../projects/repo-panel";
import { usedInBindings, type RepoPanelKind } from "./file-row-menus";
import { createProjectsApi } from "../../lib/projects/api";
import { createFoldersApi } from "../../lib/folders/api";
import {
  CopyToFolderDialog,
  ShareAnyFolderDialog,
  useFolderArrival,
} from "../folders/new-folder-dialogs";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import { useDirectFilesApi } from "../projects/use-direct-files";
import { PROJECTS_FOLDER, projectSlugOf } from "../../lib/projects/workspace";
import { useNavigate } from "../shell/use-navigate";
import type { WorkspaceEventFeed } from "../../lib/files/workspace-events";
import {
  FolderErrors,
  FolderNote,
  RootHeader,
  Status,
  UploadButton,
  takesUploads,
} from "./file-browser-parts";
import { UploadTaken } from "./direct-dialogs";
import { FileBrowserDialog } from "./file-browser-dialogs";
import { NewFolderButton, NewFolderForm, takesNewFolder } from "./new-folder";
import { treeActions } from "./file-tree-actions";
import { useFileActions } from "./use-file-actions";
import { requestFor, useTreeFocus } from "./use-tree-focus";
import { useWake, useWorkspaceEvents } from "./use-wake";
import { VolumeLostNotice } from "./volume-lost-notice";
import {
  FoldersFilter,
  FoldersStatus,
  folderTreeActions,
  useFoldersInTree,
  withFolderLinks,
  type FoldersHere,
} from "../folders/folders-in-tree";
import { NotesSection } from "../memory/notes-section";
import { RailSlot } from "../shell/shell-slots";

/** The sandbox syncs shortly after it starts; read the listing again after this. */
const DEFAULT_REFRESH_AFTER_WAKE_MS = 4000;

/**
 * Where the Workspace Rail's accordion (KOBE-1129) wants the parts that live in its other
 * sections: the Projects list goes into the Projects section's panel, the shared folders into
 * theirs (KOBE-1204), My Files' New folder and Upload into that section's header. null while
 * the element is not on screen yet (nothing is rendered there).
 */
export interface FileBrowserSections {
  readonly projects: HTMLElement | null;
  readonly folders: HTMLElement | null;
  readonly myFilesActions: HTMLElement | null;
  /** The number of projects listed, for the Projects header's count (null: not read yet). */
  readonly onProjectCount?: ((count: number | null) => void) | undefined;
  readonly onFolderCount?: ((count: number | null) => void) | undefined;
  /** Opens the Shared Folders section: a folder was just made there (KOBE-1205). */
  readonly onFolderMade?: (() => void) | undefined;
}

type FileBrowserProps = {
  readonly api: FilesApi;
  /** In the Workspace Rail's accordion: Projects and Upload go to their sections (WR-1, WR-9). */
  readonly sections?: FileBrowserSections | undefined;
  /**
   * The threads that used each file (KOBE-612, TFM4): "Used in (N threads)" in a file's menu,
   * read in batches for the files on screen; choosing a thread opens it. Absent: no such item.
   */
  readonly fileLinks?:
    { readonly api: FileLinksApi; openThread(threadId: string): void } | undefined;
  /**
   * The workspace's change hints (KOBE-599): the tree lists again when the member's files or the
   * projects change. Absent: only Refresh lists again.
   */
  readonly events?: WorkspaceEventFeed | undefined;
  /**
   * The member may create projects (team admins, contributors): My files folders offer Promote to
   * project… (KOBE-586, PF1). False: no such item.
   */
  readonly canCreateProjects?: boolean | undefined;
  /** A folder became this project (PF6): the conversation's project control may offer it. */
  readonly onPromoted?: ((project: ProjectRef) => void) | undefined;
  /** The project of the conversation on screen, or of the new one being drafted (FP2). */
  readonly activeProjectId?: string | null | undefined;
  /** Whether project rows show "editing ●" for a checkout (false in a private conversation, FP3). */
  readonly showEditing?: boolean | undefined;
  /** "New conversation in this project" on a greyed project (FP4). Absent: no such item. */
  readonly onNewConversationIn?: ((project: ProjectRef) => void) | undefined;
  /**
   * "Move this conversation here" on a greyed project (FP4): offered only when the conversation
   * on screen is the member's own; the answer is why it could not move, or undefined once it did.
   */
  readonly onMoveHere?: ((project: ProjectRef) => Promise<string | undefined>) | undefined;
  /** The shared folders of the conversation on screen, or of the new one (KOBE-1209). */
  readonly conversationFolders?: FoldersHere | null | undefined;
  /** What to call the conversation the rail acts on, where there are two (KOBE-1209). */
  readonly conversationName?: string | undefined;
  /** The active workspace's name (the switcher's): the tree's top row (FP1). */
  readonly workspaceName?: string | undefined;
  /** Refresh files in the top row (KOBE-461): wakes and lists again (a new `wakeKey`). Absent: none. */
  readonly onRefresh?: (() => void) | undefined;
  /**
   * "Mention in message" (KOBE-374): the file goes into the composer as an @file mention; the
   * answer is why it could not, or undefined once it did. Absent: no such item.
   */
  readonly onMention?: ((entry: FileEntry) => string | undefined) | undefined;
  /** A file opens in the canvas (KOBE-268). */
  readonly onOpenFile?: ((entry: FileEntry) => void) | undefined;
  /**
   * A memory note opens in the canvas (KOBE-1053, MN-1): the Memory section below My
   * files (My notes, the conversation's project notes). Absent: no Memory section.
   */
  readonly onOpenNote?: ((docId: string) => void) | undefined;
  /** The note of the active `note` tab, marked in the Memory section. */
  readonly openNoteId?: string | null | undefined;
  /** A text file opens in the canvas with its History (KOBE-877). */
  readonly onHistory?: ((entry: FileEntry) => void) | undefined;
  /** A file or folder moved: open tabs of it follow (KOBE-304, ac-9). */
  readonly onMoved?: ((from: string, to: string) => void) | undefined;
  readonly refreshAfterWakeMs?: number;
  /** A new value wakes the sandbox and lists again (Show files, refresh). */
  readonly wakeKey?: number;
  /** Reveals this folder, once per `seq` (uploads/ after a rail drop, KOBE-199). */
  readonly showFolder?: { readonly path: string; readonly seq: number } | null;
};

/**
 * The workspace rail's Files (KOBE-148, KOBE-304): a compact tree of the caller's synced
 * workspace with file-type icons. Files open in the canvas (KOBE-268); each row has the
 * ⋯ menu (KOBE-292); files and folders move by drag and drop or Move to…, and rename with F2 or
 * the menu, through the server's move API, which decides; files dropped from the computer onto a
 * folder upload there (anywhere else on the rail they go to uploads/, KOBE-199).
 */
export function FileBrowser({
  api,
  workspaceName = "",
  refreshAfterWakeMs = DEFAULT_REFRESH_AFTER_WAKE_MS,
  wakeKey = 0,
  showFolder = null,
  onOpenFile,
  onOpenNote,
  openNoteId = null,
  onHistory,
  onMoved,
  onMention,
  onRefresh,
  activeProjectId = null,
  showEditing = true,
  onNewConversationIn,
  onMoveHere,
  conversationFolders = null,
  conversationName,
  canCreateProjects = false,
  onPromoted,
  events,
  fileLinks,
  sections,
}: FileBrowserProps) {
  const heads = useProjectHeads(useDirectFilesApi(api));
  const tree = useFileTree(heads, expandedKey(api.teamId));
  const workspaceProjects = useWorkspaceProjects();
  const { reloadAll } = tree;
  const reloadProjects = workspaceProjects?.reload;
  const projectsLoaded = workspaceProjects !== null && workspaceProjects.status !== "idle";
  /** Everything on screen again: folders (open ones stay open), project heads and rows. */
  const live = workspaceProjects?.live === true;
  const relist = useCallback(
    (projects = true, heard = false) => {
      if (projects) {
        heads.forget();
        // A change that was heard: the projects heard it too.
        if (projectsLoaded && !(heard && live)) reloadProjects?.();
      }
      reloadAll();
    },
    [heads, reloadAll, reloadProjects, projectsLoaded, live],
  );
  const relistRef = useRef(relist);
  relistRef.current = relist;
  const stableRelist = useCallback(() => relistRef.current(), []);
  const { waking, syncing, limited } = useWake(api, stableRelist, refreshAfterWakeMs, wakeKey);
  useWorkspaceEvents(events, (moved) => relistRef.current(moved.projects, true));
  const { focus, focusRequest, focusFrom, enterTree, focusRow } = useTreeFocus();
  const shownSeq = useRef(showFolder?.seq ?? 0);
  const { reveal } = tree;
  const work = useProjectsInTree(tree, activeProjectId, showEditing);
  const sharedFolders = useFoldersInTree(tree, conversationFolders);
  const { checkedOut } = work;
  const shownFiles = useMemo(
    () =>
      fileLinks === undefined
        ? []
        : tree.rows.flatMap((r) =>
            r.kind === "entry" && r.entry.type === "file" ? [r.entry.path] : [],
          ),
    [fileLinks, tree.rows],
  );
  const fileThreads = useFileThreads(fileLinks?.api ?? null, shownFiles);
  const split = useMemo(() => splitProjectRows(tree.rows), [tree.rows]);
  const projectsTree = useMemo(() => ({ ...tree, rows: work.rows }), [tree, work.rows]);
  const foldersTree = useMemo(
    () => ({ ...tree, rows: sharedFolders.rows }),
    [tree, sharedFolders.rows],
  );
  const myTree = useMemo(() => ({ ...tree, rows: split.mine }), [tree, split]);
  const [projectAction, setProjectAction] = useState<{
    readonly project: ProjectRef;
    readonly action: WorkAction;
  } | null>(null);
  const [repoPanel, setRepoPanel] = useState<{
    readonly project: ProjectRef;
    readonly kind: RepoPanelKind;
  } | null>(null);
  const navigate = useNavigate();
  const projectsApi = useMemo(
    () => workspaceProjects?.projects ?? createProjectsApi(api.teamId),
    [workspaceProjects?.projects, api.teamId],
  );
  const foldersApi = useMemo(
    () => workspaceProjects?.foldersApi ?? createFoldersApi(api.teamId),
    [workspaceProjects?.foldersApi, api.teamId],
  );
  const arrive = useFolderArrival({
    folders: workspaceProjects?.folders,
    onMoved: (from, to) => {
      tree.moved(from, to);
      onMoved?.(from, to);
    },
    show: (path) => {
      sections?.onFolderMade?.();
      reveal(path);
      focusRow(path, "folders");
    },
  });
  /** What the Shared Folders and Projects sections ask for a new folder (KOBE-1205). */
  const [sharing, setSharing] = useState(false);
  const [copying, setCopying] = useState<string | null>(null);
  const copied = [...(workspaceProjects?.bySlug.values() ?? [])].find((p) => p.id === copying);
  const act = useFileActions({
    api: heads,
    onWritten: heads.forget,
    tree,
    mentionRefusal: work.mentionRefusal,
    retryProjects: work.retry,
    focusRow,
    onMention,
    onMoved,
    onPromoted,
    onMoveHere,
    conversationName,
    onFolderMade: arrive,
  });

  const firstShow = useRef(true);
  useEffect(() => {
    if (!showFolder) return;
    if (showFolder.seq === shownSeq.current && !firstShow.current) return;
    firstShow.current = false;
    shownSeq.current = showFolder.seq;
    reveal(showFolder.path); // a drop landed there: open it and list it again
  }, [showFolder, reveal]);

  /** KOBE-1206: what "Add to shared folder…" offers: the folders, and the ones inside them read so far. */
  const addTargets = useMemo(() => {
    const roots = sharedFolders.editable.map((f) => `${PROJECTS_FOLDER}/${f.slug}`);
    const inside = tree.knownFolders.map((f) => f.path);
    return [...new Set([...roots, ...inside])]
      .filter((path) => sharedFolders.editable.some((f) => f.slug === projectSlugOf(path)))
      .flatMap((path) => heads.direct?.targetOf(path) ?? [])
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }, [sharedFolders.editable, tree.knownFolders, heads.direct]);
  const { actions, projectActions } = treeActions({
    canAdd: addTargets.length > 0,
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
    onProjectAction: (project, action) => {
      setRepoPanel(null);
      setProjectAction({ project, action });
    },
    onOpenProjectPage: (id) => navigate(`/me/projects/${id}`),
    onRepo: (project, kind) => {
      setProjectAction(null);
      // Review L2: connections may have changed since the panel read them.
      workspaceProjects?.reloadGit();
      setRepoPanel({ project, kind });
    },
    onCopyProject: setCopying,
  });
  const projectCount = work.ready ? (work.all ?? work.rows.length) : null;
  const onProjectCount = sections?.onProjectCount;
  useEffect(() => {
    onProjectCount?.(projectCount);
  }, [onProjectCount, projectCount]);
  const onFolderCount = sections?.onFolderCount;
  useEffect(() => {
    onFolderCount?.(sharedFolders.count);
  }, [onFolderCount, sharedFolders.count]);
  const folderActions = folderTreeActions({
    work: sharedFolders,
    act,
    checkedOut,
    expanded: tree.expanded,
    onOpenFile,
    onMention: onMention && act.mention,
    onOpenPage: (id) => navigate(`/me/folders/${id}`),
    usedIn: (entry) => usedInBindings(entry, fileThreads, fileLinks?.openThread),
    here: conversationFolders,
  });
  const isShared = (path: string) => sharedFolders.folderOf(path) !== undefined;
  const repoProject =
    repoPanel === null
      ? undefined
      : [...(workspaceProjects?.bySlug.values() ?? [])].find((p) => p.id === repoPanel.project.id);
  const closeRepoPanel = () => {
    const slug = repoProject?.slug;
    setRepoPanel(null);
    if (slug !== undefined) focusRow(`projects/${slug}`);
  };

  const projectsPart: ReactNode = (
    <div className="flex flex-col gap-1">
      <div className="contents" onFocusCapture={enterTree("projects")}>
        <FileTreeView
          tree={projectsTree}
          label="Projects"
          idPrefix="kaiju-projects-row"
          actions={withFolderLinks(projectActions, folderActions, sharedFolders)}
          focusRequest={requestFor("projects", focusRequest, isShared)}
          onFocusChange={focusFrom.projects}
          header={() => (
            <>
              {sections === undefined && <ProjectsHeader />}
              {work.showFilter && <ProjectsFilter value={work.filter} onChange={work.setFilter} />}
            </>
          )}
        />
      </div>
      {work.hidden > 0 && !work.showAll && work.filter === "" && (
        <ShowAllProjects total={work.all} onShow={() => work.setShowAll(true)} />
      )}
      {work.rows.length === 0 && <NoProjects ready={work.ready} filtered={work.filter !== ""} />}
      <RepoNotices />
      {repoPanel && workspaceProjects && repoProject && repoPanel.kind === "convert" && (
        <ConvertDialog
          key={`convert:${repoProject.id}`}
          project={repoProject}
          api={workspaceProjects.repoApi}
          git={workspaceProjects.git}
          onChanged={workspaceProjects.reload}
          onClose={closeRepoPanel}
        />
      )}
      {repoPanel && workspaceProjects && repoProject && repoPanel.kind === "details" && (
        <RepoPanel
          key={`repo:${repoProject.id}`}
          project={repoProject}
          info={workspaceProjects.repos.get(repoProject.id)}
          api={workspaceProjects.repoApi}
          git={workspaceProjects.git}
          onChanged={() => workspaceProjects.reloadRepo(repoProject.id)}
          onDetached={() => {
            setRepoPanel(null);
            workspaceProjects.reload();
          }}
          onClose={closeRepoPanel}
        />
      )}
      {copied && (
        <CopyToFolderDialog
          key={`copy:${copied.id}`}
          project={copied}
          api={foldersApi}
          onDone={(folder) => {
            setCopying(null);
            act.folderMade(folder);
          }}
          onAway={(folder) => act.madeAway(folder)}
          onCancel={() => {
            setCopying(null);
            focusRow(`projects/${copied.slug}`);
          }}
        />
      )}
      {projectAction && (
        <ProjectWorkPanel
          key={`${projectAction.project.id}:${projectAction.action}`}
          project={projectAction.project}
          action={projectAction.action}
          onClose={() => setProjectAction(null)}
        />
      )}
    </div>
  );
  const foldersPart: ReactNode = (
    <div className="flex flex-col gap-1">
      <div className="contents" onFocusCapture={enterTree("folders")}>
        <FileTreeView
          tree={foldersTree}
          label="Shared folders"
          idPrefix="kaiju-folders-row"
          actions={folderActions}
          focusRequest={requestFor("folders", focusRequest, isShared)}
          onFocusChange={focusFrom.folders}
          header={() => <FoldersFilter work={sharedFolders} />}
        />
      </div>
      {sharing ? (
        <ShareAnyFolderDialog
          folders={tree.knownFolders}
          api={foldersApi}
          onDone={(folder, entry) => {
            setSharing(false);
            act.folderMade(folder, entry);
          }}
          onAway={act.madeAway}
          onCancel={() => setSharing(false)}
        />
      ) : (
        <FoldersStatus
          work={sharedFolders}
          canCreate={canCreateProjects}
          onShare={() => setSharing(true)}
        />
      )}
    </div>
  );
  const upload = (files: FileList | null) =>
    void act.uploadInto(focus.folder, { files: Array.from(files ?? []), folders: [] });
  /** New folder's inline field (KOBE-1133): the folder it creates in, or closed. */
  const [naming, setNaming] = useState<string | null>(null);
  const closeNaming = () => {
    setNaming(null);
    sections?.myFilesActions?.querySelector<HTMLElement>("[data-kaiju-new-folder]")?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto px-2 py-1.5">
      {waking && (
        <p role="status" className="text-muted-foreground m-0 text-xs">
          Showing the last synced files while your sandbox wakes.
        </p>
      )}
      {limited !== null && (
        <p role="status" className="text-muted-foreground m-0 text-xs">
          {limited} Showing the last synced files; sending a message still works.
        </p>
      )}
      <VolumeLostNotice api={api.rebuild} mode="check" />
      <FolderErrors tree={tree} />
      {act.actionError && <ErrorNotice error={act.actionError} />}
      {act.taken && (
        <UploadTaken
          pending={act.taken.pending}
          busy={act.busy}
          onChoose={(how) => void act.finishUpload(how)}
          onCancel={act.cancelUpload}
        />
      )}
      {sections === undefined && (
        <WorkspaceHeader name={workspaceName} onRefresh={onRefresh} syncing={syncing} />
      )}
      {sections !== undefined && (
        <RailSlot target={sections.myFilesActions}>
          {takesNewFolder(focus.folder, checkedOut) && (
            <NewFolderButton
              folder={focus.folder}
              busy={act.busy}
              onClick={() => setNaming(focus.folder)}
            />
          )}
          {takesUploads(focus.folder, checkedOut) && (
            <UploadButton folder={focus.folder} busy={act.busy} onUpload={upload} />
          )}
          {onRefresh && <RefreshFiles onRefresh={onRefresh} syncing={syncing} />}
        </RailSlot>
      )}
      {work.failed && (
        <p role="alert" className="m-0 text-xs">
          Your projects could not be read, so their files are read-only here.{" "}
          <button type="button" className="underline" onClick={work.retry}>
            Try again
          </button>
        </p>
      )}
      {sections === undefined ? (
        projectsPart
      ) : (
        <>
          <RailSlot target={sections.projects}>{projectsPart}</RailSlot>
          <RailSlot target={sections.folders}>{foldersPart}</RailSlot>
        </>
      )}
      {naming !== null && (
        <NewFolderForm
          key={naming}
          folder={naming}
          busy={act.busy}
          onCancel={closeNaming}
          onCreate={async (name) => {
            const made = await act.createFolder(naming, name);
            if (made) setNaming(null);
            return made;
          }}
        />
      )}
      <div className="contents" onFocusCapture={enterTree("mine")}>
        <FileTreeView
          tree={myTree}
          label="My files"
          actions={actions}
          focusRequest={focusRequest}
          onFocusChange={focusFrom.mine}
          header={(drag) => (
            <RootHeader
              drag={drag}
              folder={focus.folder}
              busy={act.busy}
              checkedOut={checkedOut}
              onUpload={sections === undefined ? upload : undefined}
            />
          )}
        />
      </div>
      <Status tree={tree} empty={split.mine.length === 0} />
      <FolderNote
        folder={focus.folder}
        checkedOut={checkedOut}
        sharedFolder={sharedFolders.folderOf(focus.folder) !== undefined}
      />
      {onOpenNote && (
        <NotesSection
          teamId={api.teamId}
          activeProjectId={activeProjectId}
          projectName={
            activeProjectId === null
              ? undefined
              : [...(workspaceProjects?.bySlug.values() ?? [])].find(
                  (p) => p.id === activeProjectId,
                )?.name
          }
          refreshKey={wakeKey}
          openId={openNoteId}
          onOpenNote={onOpenNote}
          onCopied={reloadAll}
          onOpenFile={onOpenFile}
        />
      )}
      <FileBrowserDialog
        dialog={act.dialog}
        direct={heads.direct}
        busy={act.busy}
        checkedOut={checkedOut}
        folders={tree.knownFolders}
        projectsApi={projectsApi}
        foldersApi={foldersApi}
        onRemove={(entry, seen) => void act.remove(entry, seen)}
        onMove={(from, to, verb, type) => void act.move(from, to, verb, type)}
        onPromoted={act.promoted}
        onShared={(entry, folder) => act.folderMade(folder, entry)}
        onAway={act.madeAway}
        addTargets={addTargets}
        onAdded={act.filesAdded}
        onClose={act.closeDialog}
      />
      <p role="status" className="sr-only">
        {act.notice}
      </p>
    </div>
  );
}
