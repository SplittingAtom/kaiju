"use client";

/**
 * The chat workspace of one team (KOBE-716: out of `chat-app.tsx`): the thread on screen, its
 * runtime and the providers, rail, conversation and panels around it.
 */
import { AssistantRuntimeProvider, Suggestions, useAui } from "@assistant-ui/react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import type { ChatSession } from "../../lib/chat/session";
import { newDraftKey, paneForThread } from "../../lib/chat/panes";
import { handOverDraft } from "../../lib/chat/draft-handover";
import { threadFromUrl, useThreadUrls, UUID } from "../../lib/chat/use-thread-url";
import { createFilesApi } from "../../lib/files/api";
import { AREAS, areaFromUrl, onChatPage } from "../../lib/shell/areas";
import { rememberLastThread } from "../../lib/shell/last-thread";
import { panelOfPath, TREE_PANEL_HREF, type Panel } from "../../lib/shell/panels";
import type { LayoutPreferencesApi } from "../../lib/shell/preferences";
import { FileGoneNotice } from "../files/file-tab";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { AppCommands } from "../shell/app-commands";
import { CommandBindingsProvider } from "../shell/command-bindings";
import { CommandPalette } from "../shell/command-palette";
import { ContextViewerHost } from "../shell/context-viewer";
import { useOpenPanel } from "../shell/panel-close";
import { RailDrawerButton, RailProvider, useRail } from "../shell/rail-state";
import { ColumnsProvider, useColumns } from "../shell/column-state";
import { ShellGrid } from "../shell/shell-grid";
import { ShellSlot, useBarMenu } from "../shell/shell-slots";
import { ShortcutKeys } from "../shell/shortcut-keys";
import { ShortcutSheet } from "../shell/shortcut-sheet";
import { WhatsNew } from "../shell/whats-new";
import { ThreadGroupsProvider } from "../shell/thread-groups";
import { ThreadSearch } from "../shell/thread-search";
import { ThreadsPanelContent } from "../shell/threads-panel";
import { WorkspacePanel } from "../shell/workspace-panel";
import { WorkspaceRail } from "../shell/workspace-rail";
import { CanvasPanel } from "./canvas-panel";
import { CanvasProvider, useCanvas } from "./canvas-state";
import { AgentWithChatRequests } from "./agent-with-chat";
import {
  ConversationProviders,
  PaneFrame,
  PaneScope,
  SecondPane,
  STARTER_SUGGESTIONS,
  usePaneRuntime,
} from "./chat-pane";
import { ConversationColumn } from "./conversation-column";
import { SplitCommands } from "./split-controls";
import { SplitColumn, SplitDropBand } from "./split-layout";
import { CanvasPanes, OnScreenThreads } from "./on-screen-threads";
import { PaneTitlesProvider } from "./pane-titles";
import { SecondConversationProvider } from "./second-conversation";
import { SplitProvider, type SplitActions } from "./split-state";
import { FocusedPaneContext, type PaneId } from "./pane-context";
import { DetailProvider } from "./detail";
import { RetentionNotice } from "./retention-notice";
import { WorkspaceDeletionBanner } from "./workspace-deletion-banner";
import { SavedSkillNotice } from "./saved-skill-notice";
import { ThreadActivityWatch } from "./thread-activity";
import { ThreadNotFoundNotice } from "./thread-not-found-notice";
import { ThreadView } from "./thread-view";
import { TreeHost, type TreeRoute } from "./tree-host";
import styles from "./chat.module.css";

/**
 * The shell grid with the rail's and the canvas's dragged widths (CE6), sheet (CE7) and
 * collapsed columns (KOBE-913).
 */
function WorkspaceGrid(
  props: Omit<
    Parameters<typeof ShellGrid>[0],
    | "canvasWidth"
    | "railWidth"
    | "canvasSheet"
    | "canvasHidden"
    | "canvasCollapsed"
    | "conversationCollapsed"
  >,
) {
  const panel = useCanvas();
  const rail = useRail();
  const columns = useColumns();
  return (
    <ShellGrid
      {...props}
      canvasWidth={panel?.width ?? null}
      railWidth={rail?.shownWidth ?? null}
      canvasSheet={panel?.sheetOpen ?? false}
      canvasHidden={panel?.hidden ?? false}
      canvasCollapsed={columns?.canvasCollapsed ?? false}
      conversationCollapsed={columns?.conversationCollapsed ?? false}
    />
  );
}

export function ChatWorkspace({
  session,
  teamName,
  fetchFn,
  activityPollMs,
  pathname,
  replace,
  onClosePanel,
  layout,
}: {
  readonly session: ChatSession;
  /** The member's layout, from any device (CE8): loaded once by ChatApp, saved debounced. */
  readonly layout: LayoutPreferencesApi;
  /** The address (KOBE-452): the chat, or a panel over it. */
  readonly pathname: string;
  readonly replace: ((href: string) => void) | undefined;
  /** Closes the panel open over the workspace (the Threads panel renders in here). */
  readonly onClosePanel: () => void;
  readonly activityPollMs: number | undefined;
  /** The rail's header (CE2): the workspace is the member's view of this team. */
  readonly teamName: string;
  readonly fetchFn: typeof fetch | undefined;
}) {
  const filesApi = useMemo(() => createFilesApi(session.teamId, fetchFn), [session, fetchFn]);
  // Split conversations (SC-A, KOBE-916; layout SC-B, KOBE-917): two panes in the column.
  const {
    first: threadId,
    setFirst: setThreadId,
    second,
    setSecond,
    closeFirst,
  } = useThreadUrls(session.teamId, pathname);
  // The focused pane (the member's last click or key in one): global commands act on it.
  const [focusedPane, setFocusedPaneState] = useState<PaneId>("primary");
  // The pane meant to hold the focus as of the last action, ahead of the render that shows it
  // (the composers' own focus requests ask it, `SplitApi.focusTarget`).
  const focusTarget = useRef<PaneId>("primary");
  const setFocusedPane = useCallback((pane: PaneId) => {
    focusTarget.current = pane;
    setFocusedPaneState(pane);
  }, []);
  const readFocusTarget = useCallback(() => focusTarget.current, []);
  // Open in split and New conversation in split put the cursor in the second pane's composer.
  const [secondFocus, askSecondFocus] = useReducer((n: number) => n + 1, 0);
  const focused: PaneId = second === undefined ? "primary" : focusedPane;
  // A split that closes leaves the first pane focused, also when the next one opens.
  useEffect(() => {
    if (second === undefined) setFocusedPane("primary");
  }, [second]);
  // The panels return here, to this thread (CE4, KOBE-452), and to the split's second one where
  // Close cannot step Back (no Navigation API, KOBE-940).
  useEffect(
    () =>
      rememberLastThread(
        session.teamId,
        threadId,
        onChatPage() ? window.location.search : undefined,
      ),
    [session, threadId, second],
  );
  // A thread opens in the pane it was chosen from (the palette and the search: the focused one);
  // a thread already on screen focuses its pane instead of showing twice (`paneForThread`).
  const openFrom = useCallback(
    (from: PaneId, id: string) => {
      const { pane, open } = paneForThread(id, { first: threadId, second }, from);
      if (!open) setFocusedPane(pane);
      else if (pane === "secondary") setSecond(id);
      else setThreadId(id);
    },
    [threadId, second, setSecond, setThreadId],
  );
  const openThread = useCallback((id: string) => openFrom(focused, id), [openFrom, focused]);
  const openInSecond = useCallback((id: string) => openFrom("secondary", id), [openFrom]);
  // The second pane's own switches (a not-found thread, New conversation, its first send).
  const setSecondThread = useCallback(
    (id: string | null, how?: "push" | "replace") => {
      if (id !== null && id === threadId) setFocusedPane("primary");
      else setSecond(id, how);
    },
    [threadId, setSecond],
  );
  // A link from before KOBE-452 (`/?thread=…&area=memory`) opens that page's panel over the thread.
  useEffect(() => {
    const area = onChatPage() ? areaFromUrl() : undefined;
    if (area === undefined || replace === undefined) return;
    rememberLastThread(session.teamId, threadFromUrl());
    replace(AREAS[area].href);
    // Read once: the address of the first render.
  }, [session]);
  // The one-row bar's Menu closes once another thread is on screen (a search hit, the bell).
  const { setOpen: setBarMenuOpen } = useBarMenu();
  useEffect(() => setBarMenuOpen(false), [threadId, setBarMenuOpen]);
  const [listError, setListError] = useState<ApiError | null>(null);
  // `/?project=<id>` starts the next new conversation inside that project (KOBE-164): on the first
  // load and whenever a link brings the chat back with one (a project page's Open to mount or Open
  // in a conversation is a client-side link from a panel, so this component stays mounted and the
  // address returns to `/`, which opens a new conversation). Handled once: the parameter is dropped
  // from the address, so the draft does not follow later threads and a reload starts nothing.
  useEffect(() => {
    if (pathname !== "/") return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("project") ?? "";
    if (!UUID.test(id)) return;
    if (threadFromUrl() === undefined)
      session.drafts.setProject(newDraftKey("primary"), id.toLowerCase());
    url.searchParams.delete("project");
    window.history.replaceState(window.history.state, "", url);
  }, [session, pathname]);
  // KOBE-866: the thread the address asked for while the runtime has not switched to it yet.
  // NC4: New conversation and opening another conversation end the draft's project (a new draft
  // starts without one); switching workspace builds a new session, which starts without one too.
  // Created, retitled, pinned, archived, moved, another folder: the rail reads the list again.
  const { runtime, opening, missing, dismissMissing } = usePaneRuntime({
    pane: "primary",
    session,
    threadId,
    setThreadId,
    onListError: setListError,
  });
  const aui = useAui({ suggestions: Suggestions(STARTER_SUGGESTIONS) });
  const panel = panelOfPath(pathname);
  const threadsPanel: Panel | undefined = panel?.id === "threads" ? panel : undefined;
  // A thread chosen in the Threads panel is on screen (assistant-ui switched to it): the panel's
  // entry becomes that thread's, so Back returns to the conversation before it. A second pane on
  // another thread stays (SC-9).
  const chooseThread = useCallback(
    (id: string) => {
      const keep = typeof second === "string" && second !== id ? `&thread2=${second}` : "";
      if (replace !== undefined) replace(`/?thread=${id}${keep}`);
      else onClosePanel();
    },
    [replace, onClosePanel, second],
  );
  const threadsOpen = threadsPanel !== undefined;
  const secondFocusAfterPanel = useRef(false);
  useEffect(() => {
    if (threadsOpen || !secondFocusAfterPanel.current) return;
    secondFocusAfterPanel.current = false;
    setFocusedPane("secondary");
    askSecondFocus();
  }, [threadsOpen, setFocusedPane]);
  // SC-B (KOBE-917): open, start and close the second pane. From the Threads panel the address
  // names both threads, so the panel closes onto the split (as `chooseThread` does for one).
  const splitActions = useMemo<SplitActions>(
    () => ({
      openInSplit: (id) => {
        if (id === threadId) {
          setFocusedPane("primary");
          return;
        }
        setFocusedPane("secondary");
        if (threadsOpen && replace !== undefined) {
          // Asked once the panel has closed (and given the focus back where it was).
          secondFocusAfterPanel.current = true;
          replace(
            threadId === undefined ? `/?thread2=${id}` : `/?thread=${threadId}&thread2=${id}`,
          );
        } else {
          setSecond(id);
          askSecondFocus();
        }
      },
      openInFirst: (id) => openFrom("primary", id),
      newInSplit: () => {
        setSecond(null);
        setFocusedPane("secondary");
        askSecondFocus();
      },
      close: (pane) => {
        if (pane === "secondary") {
          session.drafts.close(newDraftKey("secondary"));
          setSecond(undefined);
        } else {
          // KOBE-940: a new conversation in the second pane keeps its draft in the first.
          if (second === null) {
            handOverDraft(
              session.composerTexts,
              session,
              newDraftKey("secondary"),
              newDraftKey("primary"),
            );
          }
          closeFirst();
        }
        setFocusedPane("primary");
      },
      focus: setFocusedPane,
    }),
    [
      threadId,
      threadsOpen,
      replace,
      second,
      session,
      setSecond,
      openFrom,
      closeFirst,
      setFocusedPane,
    ],
  );
  // Another thread on screen while the Threads panel is open (its title, Regenerate, Make a skill
  // from this): the panel closes onto it.
  const shownAtOpen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!threadsOpen) return;
    shownAtOpen.current = threadId;
    // Only the thread on screen when the panel opened: later switches are below.
  }, [threadsOpen]);
  useEffect(() => {
    if (threadsOpen && threadId !== undefined && threadId !== shownAtOpen.current) {
      chooseThread(threadId);
    }
  }, [threadsOpen, threadId, chooseThread]);
  // The Conversation tree (CT4, KOBE-546) at `/tree`: a link, a reload and Back work.
  const push = useOpenPanel();
  const treeOpen = panel?.id === "conversation-tree";
  const treeRoute = useMemo<TreeRoute>(
    () => ({
      open: treeOpen,
      show: () => push?.(TREE_PANEL_HREF),
      close: onClosePanel,
    }),
    [treeOpen, push, onClosePanel],
  );
  // A fork opened from the tree: the panel's entry becomes that thread's, as in Threads.
  const openFromTree = useCallback(
    (id: string) => {
      setThreadId(id);
      chooseThread(id);
    },
    [setThreadId, chooseThread],
  );
  return (
    <AssistantRuntimeProvider aui={aui} runtime={runtime}>
      {/* What each action does now: the `/` menu (KOBE-224), the palette and keys (KOBE-225). */}
      <CommandBindingsProvider>
        <FocusedPaneContext value={focused}>
          <WorkspaceDeletionBanner />
          <RetentionNotice />
          <SavedSkillNotice />
          <ThreadNotFoundNotice shown={missing} onDismiss={dismissMissing} />
          <ThreadGroupsProvider fetchFn={fetchFn}>
            <WorkspaceProjectsProvider
              teamId={session.teamId}
              fetchFn={fetchFn}
              events={session.workspaceEvents}
            >
              <ConversationProviders threadId={threadId ?? null} opening={opening}>
                <RailProvider preferences={layout.preferences} onSave={layout.save}>
                  <DetailProvider preferences={layout.preferences} onSave={layout.save}>
                    <CanvasProvider
                      teamId={session.teamId}
                      threadId={threadId}
                      second={second}
                      preferences={layout.preferences}
                      onSavePreferences={layout.save}
                    >
                      <ColumnsProvider
                        preferences={layout.preferences}
                        onSave={layout.save}
                        split={second !== undefined}
                      >
                        <SplitProvider
                          preferences={layout.preferences}
                          onSave={layout.save}
                          actions={splitActions}
                          focused={focused}
                          secondFocus={secondFocus}
                          focusTarget={readFocusTarget}
                          first={threadId}
                          second={second}
                        >
                          <SecondConversationProvider>
                            <PaneTitlesProvider>
                              <FileGoneNotice />
                              {/* Seen unless collapsed (KOBE-453, spec §4.4). */}
                              <OnScreenThreads
                                session={session}
                                first={threadId}
                                second={second}
                                focused={focused}
                              />
                              {/* The canvas lists the visible panes' tabs (KOBE-947). */}
                              <CanvasPanes first={threadId} second={second} focused={focused} />
                              {/* The rail's run and approval dots stay current; the tab title (KOBE-301). */}
                              <ThreadActivityWatch pollMs={activityPollMs} />
                              <AppCommands />
                              {/* KOBE-1035: Build with chat / Edit beside chat from a page over the chat. */}
                              <AgentWithChatRequests />
                              <SplitCommands />
                              {/* CE23 (KOBE-225): the keys, the palette and the `?` sheet run the bindings. */}
                              <ShortcutKeys />
                              <CommandPalette onOpenThread={openThread} />
                              <ShortcutSheet />
                              {/* KOBE-1000: the release notes once after a build, and on request. */}
                              <WhatsNew layout={layout} />
                              <ShellSlot name="search">
                                <ThreadSearch onOpenThread={openThread} />
                              </ShellSlot>
                              <ShellSlot name="nav">
                                <RailDrawerButton teamName={teamName} />
                              </ShellSlot>
                              <TreeHost route={treeRoute} onOpenThread={openFromTree}>
                                <ContextViewerHost>
                                  <WorkspaceGrid
                                    rail={
                                      <WorkspaceRail
                                        teamName={teamName || "Workspace"}
                                        listError={listError}
                                        filesApi={filesApi}
                                      />
                                    }
                                    artifact={<CanvasPanel filesApi={filesApi} />}
                                    conversation={
                                      <ConversationColumn className={styles.main}>
                                        <SplitColumn
                                          first={
                                            <PaneScope
                                              pane="primary"
                                              focused={focused === "primary"}
                                            >
                                              <PaneFrame
                                                pane="primary"
                                                focused={focused === "primary"}
                                                split={second !== undefined}
                                                onFocus={setFocusedPane}
                                              >
                                                <ThreadView onOpenThread={setThreadId} inShell />
                                              </PaneFrame>
                                            </PaneScope>
                                          }
                                          second={
                                            second === undefined ? null : (
                                              <SecondPane
                                                session={session}
                                                threadId={second}
                                                setThreadId={setSecondThread}
                                                focused={focused === "secondary"}
                                                onFocus={setFocusedPane}
                                                onOpenThread={openInSecond}
                                              />
                                            )
                                          }
                                        />
                                      </ConversationColumn>
                                    }
                                  />
                                </ContextViewerHost>
                              </TreeHost>
                              {/* The Threads panel (KOBE-453) needs the thread list: it renders in here. */}
                              {threadsPanel !== undefined && (
                                <WorkspacePanel
                                  panel={threadsPanel}
                                  path={pathname}
                                  onClose={onClosePanel}
                                >
                                  <ThreadsPanelContent
                                    listError={listError}
                                    onChosen={chooseThread}
                                    filesApi={filesApi}
                                    workspaceName={teamName}
                                    onClose={onClosePanel}
                                  />
                                </WorkspacePanel>
                              )}
                              {threadsOpen && <SplitDropBand />}
                            </PaneTitlesProvider>
                          </SecondConversationProvider>
                        </SplitProvider>
                      </ColumnsProvider>
                    </CanvasProvider>
                  </DetailProvider>
                </RailProvider>
              </ConversationProviders>
            </WorkspaceProjectsProvider>
          </ThreadGroupsProvider>
        </FocusedPaneContext>
      </CommandBindingsProvider>
    </AssistantRuntimeProvider>
  );
}
