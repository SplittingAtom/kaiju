"use client";

import { useAui } from "@assistant-ui/react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppWindowIcon, BrainIcon, FolderIcon, FolderKanbanIcon, FoldersIcon } from "lucide-react";
import type { FileEntry, FilesApi } from "../../lib/files/api";
import type { RailApp } from "../../lib/apps/app-cards";
import { useCanvas } from "../chat/canvas-state";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { useConversationProject } from "../chat/use-conversation-project";
import { mentionRefusal } from "../../lib/chat/mention-insert";
import { FileBrowser, type FileBrowserSections } from "../files/file-browser";
import { NotesSection } from "../memory/notes-section";
import { noteIdOfTab } from "../../lib/memory/note-tabs";
import { canCreateProjects } from "../../lib/projects/promote";
import { WorkspaceConflictNotices } from "../files/workspace-conflict-notices";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import type { MyTeamsState } from "../../app/team-switcher";
import type { CommandId } from "../../lib/shell/commands";
import { useRailLayout } from "../../lib/shell/workspace-rail-layout";
import {
  SECTION_TITLES,
  appSectionId,
  firstVisitLayout,
  isAppSection,
  sectionOrder,
  shownOpen,
  withSection,
  type RailLayout,
  type SectionId,
} from "../../lib/shell/workspace-rail-sections";
import { IconAction } from "./icon-action";
import { RailDropNotice, type DropStatus } from "./rail-drop-zone";
import { RailKeyHints, railPickers, useRailApps, type RailAppsState } from "./rail-apps";
import { RailAppSection } from "./rail-pickers";
import { NEW_FOLDER_HREF, NEW_PROJECT_HREF } from "../projects/use-open-on-new";
import { FILE_SECTIONS, type RailApi } from "./rail-state";
import { useBindCommands } from "./command-bindings";
import { focusSectionHeader, type RailSection } from "./workspace-rail-sections";

const NO_APPS = "No app is placed in the Workspace Rail here.";

/** The member's role in the active team, once their teams are read. */
const activeRole = ({ my }: MyTeamsState) =>
  my?.teams.find((t) => t.id === my.activeTeamId)?.role ?? null;

export interface WorkspaceRailSections {
  /** The sections on screen, in rail order (WR-1). */
  readonly list: readonly RailSection[];
  readonly layout: RailLayout;
  /** The member's layout has loaded (or failed to: the default applies). */
  readonly loaded: boolean;
  toggle(id: SectionId, open: boolean): void;
  resize(next: RailLayout): void;
  /** Above the sections: a drop's outcome, the sync conflicts. */
  readonly notices: ReactNode;
  /** Below the sections: "Add your key" for apps missing the member's key. */
  readonly footer: ReactNode;
}

interface Drop {
  readonly status: DropStatus;
  readonly showFolder: { readonly path: string; readonly seq: number } | null;
  clear(): void;
}

/** The handlers the file tree and the notes share: open, mention, history, threads. */
function useFileHandlers(rail: RailApi) {
  const panel = useCanvas();
  const session = useContext(ChatSessionContext);
  const aui = useAui();
  // A file opens in the canvas (KOBE-268); the drawer (under 1100 px) makes way for it.
  const openFile = panel
    ? (entry: FileEntry) => {
        if (rail.drawer) rail.closeDrawer();
        panel.openFile(entry.path);
      }
    : undefined;
  // KOBE-1053: a note from the Agent Notes section opens as a tab; the drawer makes way for it.
  const openNote = panel
    ? (docId: string) => {
        if (rail.drawer) rail.closeDrawer();
        panel.openNote(docId);
      }
    : undefined;
  // "Mention in message" (KOBE-374): into the composer on screen, which the drawer makes way for.
  const mention = session
    ? (entry: FileEntry) => {
        const refused =
          mentionRefusal(entry.path, entry.type) ?? session.composerMentions.request(entry.path);
        if (refused === undefined && rail.drawer) rail.closeDrawer();
        return refused;
      }
    : undefined;
  // History (KOBE-877): the file opens with its versions shown.
  const historyOf =
    session && openFile
      ? (entry: FileEntry) => {
          session.editDrafts.requestHistory(entry.path);
          openFile(entry);
        }
      : undefined;
  // "Used in (N threads)" on files (KOBE-612, TFM4); the drawer makes way for the thread.
  const fileLinks = useMemo(
    () =>
      session
        ? {
            api: session.api,
            openThread: (threadId: string) => {
              if (rail.drawer) rail.closeDrawer();
              aui.threads.switchToThread(threadId);
            },
          }
        : undefined,
    [session, rail, aui],
  );
  return { panel, session, openFile, openNote, mention, historyOf, fileLinks };
}

/**
 * The element a section's panel or header gives FileBrowser to render into, once it exists.
 * A callback ref, so a section opened later hands its element over as soon as it renders.
 */
function useTarget() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => setEl(node), []);
  return [el, ref] as const;
}

/** An app section's header actions (WR-9): Reload, and Open full once the app has opened. */
function AppActions({
  app,
  onReload,
  opened,
}: {
  readonly app: RailApp;
  onReload(): void;
  readonly opened: Record<string, unknown> | null;
}) {
  const panel = useCanvas();
  return (
    <>
      <IconAction
        command="reload-app"
        label={`Reload ${app.title}`}
        size="sm"
        side="bottom"
        variant="ghost"
        onClick={onReload}
      />
      {panel && opened !== null && (
        <IconAction
          command="open-app-full"
          label={`Open ${app.title} full`}
          size="sm"
          side="bottom"
          variant="ghost"
          onClick={() =>
            panel.openApp({
              cardKey: `rail-full:${app.appId}`,
              app,
              connectorId: app.connectorId,
              toolInput: {},
              toolResult: opened,
            })
          }
        />
      )}
    </>
  );
}

interface SectionLink {
  readonly command: CommandId;
  readonly href: string;
}

/** The + and the gear of Projects and Shared Folders (KOBE-1204, UI4); no + without the right. */
function SectionLinks({
  create,
  manage,
}: {
  readonly create: SectionLink | null;
  readonly manage: SectionLink;
}) {
  return (
    <>
      {[...(create ? [create] : []), manage].map((link) => (
        <IconAction key={link.command} {...link} size="sm" side="bottom" variant="ghost" />
      ))}
    </>
  );
}

/** Per app: a reload counter and the opening result (for Open full). */
function useAppSectionState() {
  const [reloads, setReloads] = useState<Readonly<Record<string, number>>>({});
  const [opened, setOpened] = useState<Readonly<Record<string, Record<string, unknown> | null>>>(
    {},
  );
  const reload = useCallback(
    (appId: string) => setReloads((r) => ({ ...r, [appId]: (r[appId] ?? 0) + 1 })),
    [],
  );
  const handlers = useRef(new Map<string, (result: Record<string, unknown> | null) => void>());
  const onOpenedFor = useCallback((appId: string) => {
    let h = handlers.current.get(appId);
    if (!h) {
      h = (result) => setOpened((o) => (o[appId] === result ? o : { ...o, [appId]: result }));
      handlers.current.set(appId, h);
    }
    return h;
  }, []);
  return { reloads, opened, reload, onOpenedFor };
}

/**
 * Opens and focuses what the member asked for (`rail.reveal`: Mod+Shift+F, Mod+Shift+X, the
 * strip, the palette), once per request, after the rail is expanded and the layout is known.
 */
function useReveal(
  rail: RailApi,
  ready: boolean,
  order: readonly SectionId[],
  open: (id: SectionId) => void,
) {
  const handled = useRef(0);
  const [focusId, setFocusId] = useState<{ id: SectionId; seq: number } | null>(null);
  const { revealed } = rail;
  useEffect(() => {
    if (revealed === null || !ready || handled.current === revealed.seq) return;
    const target = revealed.section === "first-app" ? order.find(isAppSection) : revealed.section;
    if (target === undefined || !order.includes(target)) return;
    handled.current = revealed.seq;
    open(target);
    setFocusId({ id: target, seq: revealed.seq });
  }, [revealed, ready, order, open]);
  const focused = useRef(0);
  useEffect(() => {
    if (focusId === null || rail.collapsed || focused.current === focusId.seq) return;
    if (focusSectionHeader(focusId.id)) focused.current = focusId.seq;
  });
}

/**
 * The Workspace Rail's sections (KOBE-1129): Projects, Shared Folders (KOBE-1204), My Files and
 * Memory from the member's workspace, then one per app a Site admin placed in the rail; with the
 * member's layout for this Workspace (open sections, heights), loaded from and saved to the server. The files are listed
 * (and the sandbox woken) the first time one of the first three is open in an expanded rail
 * (KOBE-461), never while they are all closed or the rail is collapsed; Refresh files, Mod+Shift+F
 * and `/files` list again.
 */
export function useWorkspaceRailSections({
  rail,
  filesApi,
  teams,
  teamName,
  drop,
  single,
}: {
  readonly rail: RailApi;
  readonly filesApi: FilesApi;
  readonly teams: MyTeamsState;
  readonly teamName: string;
  readonly drop: Drop;
  readonly single: boolean;
}): WorkspaceRailSections {
  const apps: RailAppsState | null = useRailApps();
  const pickers = useMemo(() => railPickers(apps), [apps]);
  const appIds = useMemo(() => pickers.map((p) => p.appId), [pickers]);
  const stored = useRailLayout(filesApi.teamId);
  const [memory, setMemory] = useState<boolean | undefined>(undefined);
  const order = useMemo(() => sectionOrder(appIds, { memory: memory === true }), [appIds, memory]);
  const desktop = useMemo(
    () => stored.stored ?? firstVisitLayout({ tab: rail.legacyTab, picker: rail.picker }, appIds),
    [stored.stored, rail.legacyTab, rail.picker, appIds],
  );
  // WR-10: on a phone one section is open at a time, on this page only: the member's desktop
  // layout (several open, their heights) is neither changed nor saved from the phone's sheet.
  const [phoneOpen, setPhoneOpen] = useState<SectionId | null | undefined>(undefined);
  const layout = useMemo<RailLayout>(
    () =>
      single && phoneOpen !== undefined
        ? { ...desktop, open: phoneOpen === null ? [] : [phoneOpen] }
        : desktop,
    [single, phoneOpen, desktop],
  );
  const ready = stored.loaded && rail.settled;
  const { commit } = stored;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const toggle = useCallback(
    (id: SectionId, open: boolean) => {
      if (single) setPhoneOpen(open ? id : null);
      else commit(withSection(layoutRef.current, id, open));
    },
    [commit, single],
  );
  const openSection = useCallback((id: SectionId) => toggle(id, true), [toggle]);
  useReveal(rail, ready, order, openSection);

  const open = ready ? shownOpen(layout, order, { single }) : [];
  const filesOpen = open.some((id) => FILE_SECTIONS.has(id));
  const { settled, collapsed, filesRequests, requestFiles, setPickerShown, setAppSections } = rail;
  useEffect(() => {
    if (settled && ready && filesOpen && !collapsed && filesRequests === 0) requestFiles();
  }, [settled, ready, filesOpen, collapsed, filesRequests, requestFiles]);
  const appOpen = !collapsed && open.some(isAppSection);
  useEffect(() => {
    setPickerShown(appOpen);
  }, [appOpen, setPickerShown]);
  useEffect(() => () => setPickerShown(false), [setPickerShown]);
  useEffect(() => {
    setAppSections(pickers.map((p) => ({ id: appSectionId(p.appId), title: p.title })));
  }, [pickers, setAppSections]);
  useBindCommands({
    "browse-apps": {
      onSelect: () => rail.reveal("first-app"),
      blocker: pickers.length > 0 ? null : NO_APPS,
    },
  });

  const handlers = useFileHandlers(rail);
  const conversation = useConversationProject();
  const workspaceProjects = useWorkspaceProjects();
  const [projectsEl, projectsRef] = useTarget();
  const [foldersEl, foldersRef] = useTarget();
  const [actionsEl, actionsRef] = useTarget();
  const [projectCount, setProjectCount] = useState<number | null>(null);
  const [folderCount, setFolderCount] = useState<number | null>(null);
  // UI4: a section's + creates its own type; the server refuses members who can't (SF4).
  const canCreate = canCreateProjects(activeRole(teams));
  const appState = useAppSectionState();
  const refresh = () => {
    drop.clear();
    requestFiles();
  };
  const fileSections: FileBrowserSections = {
    projects: projectsEl,
    folders: foldersEl,
    myFilesActions: actionsEl,
    onProjectCount: setProjectCount,
    onFolderCount: setFolderCount,
  };
  const projectName =
    conversation.activeProjectId === null
      ? undefined
      : [...(workspaceProjects?.bySlug.values() ?? [])].find(
          (p) => p.id === conversation.activeProjectId,
        )?.name;

  const fixed: RailSection[] = [
    {
      id: "projects",
      title: SECTION_TITLES.projects,
      icon: FolderKanbanIcon,
      count: projectCount,
      keepMounted: true,
      eager: true,
      actions: (
        <SectionLinks
          create={canCreate ? { command: "new-project", href: NEW_PROJECT_HREF } : null}
          manage={{ command: "manage-projects", href: "/me/projects" }}
        />
      ),
      content: <div ref={projectsRef} className="flex flex-col gap-1 px-2 py-1" />,
    },
    {
      id: "shared-folders",
      title: SECTION_TITLES["shared-folders"],
      icon: FoldersIcon,
      count: folderCount,
      keepMounted: true,
      eager: true,
      actions: (
        <SectionLinks
          create={canCreate ? { command: "new-shared-folder", href: NEW_FOLDER_HREF } : null}
          manage={{ command: "manage-folders", href: "/me/folders" }}
        />
      ),
      content: <div ref={foldersRef} className="flex flex-col gap-1 px-2 py-1" />,
    },
    {
      id: "my-files",
      title: SECTION_TITLES["my-files"],
      icon: FolderIcon,
      keepMounted: true,
      // FileBrowser lives here and also fills Projects: mounted once listing starts.
      eager: true,
      // Upload and Refresh files come from the file browser (its folder and sync state).
      actions: <span ref={actionsRef} className="contents" />,
      content:
        filesRequests > 0 ? (
          <FileBrowser
            api={filesApi}
            workspaceName={teamName}
            wakeKey={filesRequests}
            onRefresh={refresh}
            showFolder={drop.showFolder}
            onOpenFile={handlers.openFile}
            onHistory={handlers.historyOf}
            onMoved={handlers.panel?.moveFiles}
            onMention={handlers.mention}
            activeProjectId={conversation.activeProjectId}
            showEditing={conversation.showEditing}
            onNewConversationIn={conversation.newConversationIn}
            onMoveHere={conversation.moveHere}
            conversationFolders={conversation.folders}
            conversationName={conversation.name}
            canCreateProjects={canCreate}
            onPromoted={conversation.offerProject}
            events={handlers.session?.workspaceEvents}
            fileLinks={handlers.fileLinks}
            sections={fileSections}
          />
        ) : null,
    },
  ];
  const memorySection: RailSection | null = handlers.openNote
    ? {
        id: "memory",
        title: SECTION_TITLES.memory,
        icon: BrainIcon,
        keepMounted: true,
        eager: true,
        hidden: memory !== true,
        content: (
          <NotesSection
            teamId={filesApi.teamId}
            activeProjectId={conversation.activeProjectId}
            projectName={projectName}
            // Read on mount; again on each later Refresh (not when the first listing starts).
            refreshKey={Math.max(filesRequests - 1, 0)}
            openId={handlers.panel?.openId == null ? null : noteIdOfTab(handlers.panel.openId)}
            onOpenNote={handlers.openNote}
            onCopied={requestFiles}
            onOpenFile={handlers.openFile}
            headed={false}
            onAvailable={setMemory}
          />
        ),
      }
    : null;
  const appSections: RailSection[] = pickers.map((app) => ({
    id: appSectionId(app.appId),
    title: app.title,
    icon: AppWindowIcon,
    // KOBE-1134: the app's own icon (null: the generic one above).
    appIcon: app.icon ?? null,
    actions: (
      <AppActions
        app={app}
        onReload={() => appState.reload(app.appId)}
        opened={appState.opened[app.appId] ?? null}
      />
    ),
    // Only in an expanded rail: collapsed, the frame is removed like a closed section's (WR-4).
    content: collapsed ? null : (
      <RailAppSection
        app={app}
        reloadKey={appState.reloads[app.appId] ?? 0}
        onUnavailable={apps?.refresh ?? (() => undefined)}
        onOpened={appState.onOpenedFor(app.appId)}
      />
    ),
  }));
  const list = [...fixed, ...appSections, ...(memorySection ? [memorySection] : [])];
  return {
    list,
    layout,
    loaded: ready,
    toggle,
    resize: commit,
    notices: (
      <>
        <RailDropNotice status={drop.status} />
        {/* Nothing until its first showing lists it (KOBE-461). */}
        {filesRequests > 0 && <WorkspaceConflictNotices api={filesApi} readKey={filesRequests} />}
      </>
    ),
    footer: <RailKeyHints apps={apps} />,
  };
}
