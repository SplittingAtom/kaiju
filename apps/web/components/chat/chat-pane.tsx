"use client";

/**
 * Conversation panes (split conversations SC-A, KOBE-916): the chat column holds one or two, each
 * a full conversation with its own runtime and per-conversation providers. The first pane's stack
 * wraps the whole workspace (the rail and the Threads panel read its thread list); a second pane
 * brings its own inside the column. Their layout (stacked or side by side, the divider, below
 * 820 px a switcher) is `split-layout.tsx` (SC-B, KOBE-917).
 */
import {
  AssistantRuntimeProvider,
  AuiConfig,
  AuiProvider,
  Suggestions,
  useAui,
} from "@assistant-ui/react";
import { useCallback, useEffect, useMemo, type ComponentProps, type ReactNode } from "react";
import type { ApiError } from "../../lib/api/client";
import type { ChatSession } from "../../lib/chat/session";
import { createThreadListAdapter } from "../../lib/chat/thread-list-adapter";
import { newDraftKey } from "../../lib/chat/panes";
import { useThreadListReload } from "../../lib/chat/use-thread-list-reload";
import { ThreadAppsProvider } from "../apps/thread-apps";
import { ThreadTasksProvider } from "./thread-tasks";
import { PaneCommands } from "../shell/app-commands";
import { CommandScope } from "../shell/command-bindings";
import { ThreadBlockedProvider } from "./answer-blocked";
import { AnswerFeedbackProvider } from "./answer-feedback";
import { useKaijuRuntime } from "./kaiju-runtime";
import { ThreadMarkersProvider } from "./markers";
import { ThreadUsageProvider } from "./message-footer";
import { PaneContext, type PaneId } from "./pane-context";
import { ThreadNotFoundNotice } from "./thread-not-found-notice";
import { PaneBody } from "./pane-strip";
import { PaneArtifactScope, SecondPaneArtifacts } from "./canvas-state";
import { PublishSecondConversation } from "./second-conversation";
import { ThreadOnScreenContext, ThreadOpeningContext } from "./thread-on-screen";
import { ThreadView } from "./thread-view";
import { TreeHost } from "./tree-host";
import { useOpeningThread } from "./use-opening-thread";
import { TeamModelsProvider } from "./use-team-models";

/** Starter prompts on an empty conversation; picking one fills the composer. */
export const STARTER_SUGGESTIONS = [
  {
    title: "Analyse a spreadsheet",
    label: "and chart the result",
    prompt: "Analyse the CSV in my files and chart the most important trend.",
  },
  {
    title: "Write a script",
    label: "and run it in the sandbox",
    prompt: "Write a Python script that renames my files by date, and run it.",
  },
  {
    title: "Summarise my files",
    label: "what is in it?",
    prompt: "List my files and summarise what each one is for.",
  },
];

/**
 * One pane's runtime: the thread list (its own adapter) controlled by `threadId`, the thread it
 * is opening (KOBE-866) and the not-found notice (KOBE-933: `setThreadId(undefined, "replace")`).
 * NC4: another conversation in the pane ends its draft's project and shared folders.
 */
export function usePaneRuntime({
  pane,
  session,
  threadId,
  setThreadId,
  onListError,
}: {
  readonly pane: PaneId;
  readonly session: ChatSession;
  readonly threadId: string | undefined;
  readonly setThreadId: (id: string | undefined, how?: "push" | "replace") => void;
  readonly onListError: (error: ApiError) => void;
}) {
  const { opening, onFetchFailed, markSwitched, missing, dismissMissing } = useOpeningThread(
    threadId,
    setThreadId,
  );
  const newDraft = newDraftKey(pane);
  const adapter = useMemo(
    () => createThreadListAdapter(session, { onError: onListError, onFetchFailed, newDraft }),
    [session, onListError, onFetchFailed, newDraft],
  );
  const changeThread = useCallback(
    (next: string | undefined) => {
      session.drafts.end(newDraft, next);
      // The runtime switched itself (a row chosen, a first send): nothing to await (KOBE-866).
      markSwitched(next);
      setThreadId(next);
    },
    [session, newDraft, setThreadId, markSwitched],
  );
  const runtime = useKaijuRuntime({
    session,
    adapter,
    threadId,
    onThreadIdChange: changeThread,
    newDraft,
  });
  // The thread the address asked for is on screen: nothing waits for it any more, nor a test chat
  // in the canvas, which is a new conversation of its own (KOBE-1214).
  useEffect(() => {
    if (threadId === undefined) return;
    const item = runtime.threads.mainItem;
    const check = () => {
      if (item.getState().remoteId === threadId) markSwitched(threadId);
    };
    check();
    return item.subscribe(check);
  }, [runtime, threadId, markSwitched]);
  // Created, retitled, pinned, archived, moved: the list is read again (its titles too).
  useThreadListReload(session, runtime);
  return { runtime, opening, missing, dismissMissing };
}

/**
 * The providers each conversation has of its own: the thread asked for and opening, usage,
 * blocked answers, answer feedback, the team's models, markers and apps. The first pane's wrap
 * the workspace (the rail and the panels read them); a second pane's wrap only it.
 */
export function ConversationProviders({
  threadId,
  opening,
  children,
}: {
  readonly threadId: string | null;
  readonly opening: ReturnType<typeof useOpeningThread>["opening"];
  readonly children: ReactNode;
}) {
  return (
    <ThreadOnScreenContext value={threadId}>
      <ThreadOpeningContext value={opening}>
        <ThreadUsageProvider>
          <ThreadBlockedProvider>
            <AnswerFeedbackProvider>
              <TeamModelsProvider>
                <ThreadMarkersProvider>
                  <ThreadAppsProvider>
                    <ThreadTasksProvider>{children}</ThreadTasksProvider>
                  </ThreadAppsProvider>
                </ThreadMarkersProvider>
              </TeamModelsProvider>
            </AnswerFeedbackProvider>
          </ThreadBlockedProvider>
        </ThreadUsageProvider>
      </ThreadOpeningContext>
    </ThreadOnScreenContext>
  );
}

/**
 * A pane's scope: which pane its components are in (their element ids), and its command bindings
 * (with New conversation and previous/next conversation on its runtime), which the palette and
 * the shortcuts use while it is the focused pane (SC-A).
 */
export function PaneScope({
  pane,
  focused,
  children,
}: {
  readonly pane: PaneId;
  readonly focused: boolean;
  readonly children: ReactNode;
}) {
  return (
    <PaneContext value={pane}>
      <CommandScope scope={pane} focused={focused}>
        <PaneCommands />
        {/* Opens from inside the pane tag its own thread (KOBE-947). */}
        <PaneArtifactScope pane={pane}>{children}</PaneArtifactScope>
      </CommandScope>
    </PaneContext>
  );
}

/**
 * A pane's frame in the column: the member's last click or key in it makes it the focused pane
 * (`data-kaiju-pane-focused` while split, drawn as a ring on its edge, SC-B).
 */
export function PaneFrame({
  pane,
  focused,
  split,
  onFocus,
  children,
}: {
  readonly pane: PaneId;
  readonly focused: boolean;
  /** Two panes on screen: the focus is marked. */
  readonly split: boolean;
  readonly onFocus: (pane: PaneId) => void;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-kaiju-pane={pane}
      data-kaiju-pane-focused={split && focused ? "" : undefined}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onFocusCapture={() => onFocus(pane)}
      onPointerDownCapture={() => onFocus(pane)}
    >
      <PaneBody>{children}</PaneBody>
    </div>
  );
}

/** The second pane's own assistant-ui root (see `SecondPane`); the same empty config each time. */
const ISOLATED = AuiConfig({});

/**
 * The second pane: its own runtime and provider stack around a full conversation. Its address is
 * `?thread2=<id>` (null: a new conversation in it, not in the address). assistant-ui refuses a
 * thread-list runtime made inside another's provider, so the pane's runtime is made under an
 * isolated root; the workspace's own React contexts (commands, columns, rail) still reach it.
 */
export function SecondPane(props: ComponentProps<typeof SecondPaneBody>) {
  return (
    <AuiProvider extends={null} config={ISOLATED}>
      <SecondPaneBody {...props} />
    </AuiProvider>
  );
}

function SecondPaneBody({
  session,
  threadId,
  setThreadId,
  focused,
  onFocus,
  onOpenThread,
}: {
  readonly session: ChatSession;
  readonly threadId: string | null;
  readonly setThreadId: (id: string | null, how?: "push" | "replace") => void;
  readonly focused: boolean;
  readonly onFocus: (pane: PaneId) => void;
  readonly onOpenThread: (id: string) => void;
}) {
  // A thread not found (KOBE-933) leaves a new conversation in this pane, as in the first.
  const setPaneThread = useCallback(
    (id: string | undefined, how?: "push" | "replace") => setThreadId(id ?? null, how),
    [setThreadId],
  );
  // The first pane's rail shows list errors; this pane's list is only its own runtime's.
  const ignoreListError = useCallback(() => {}, []);
  const { runtime, opening, missing, dismissMissing } = usePaneRuntime({
    pane: "secondary",
    session,
    threadId: threadId ?? undefined,
    setThreadId: setPaneThread,
    onListError: ignoreListError,
  });
  const aui = useAui({ suggestions: Suggestions(STARTER_SUGGESTIONS) });
  return (
    <AssistantRuntimeProvider aui={aui} runtime={runtime}>
      <ConversationProviders threadId={threadId} opening={opening}>
        {/* This pane's tabs, artifacts and live run, for the canvas (KOBE-947). */}
        <SecondPaneArtifacts teamId={session.teamId} threadId={threadId ?? undefined} />
        <PaneScope pane="secondary" focused={focused}>
          <PublishSecondConversation />
          <PaneFrame pane="secondary" focused={focused} split onFocus={onFocus}>
            <ThreadNotFoundNotice shown={missing} onDismiss={dismissMissing} />
            {/* Its own Conversation tree, not at `/tree` (that one is the first pane's). */}
            <TreeHost onOpenThread={onOpenThread}>
              <ThreadView onOpenThread={onOpenThread} inShell />
            </TreeHost>
          </PaneFrame>
        </PaneScope>
      </ConversationProviders>
    </AssistantRuntimeProvider>
  );
}
