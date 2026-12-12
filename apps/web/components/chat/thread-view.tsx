"use client";

import { AuiIf, SuggestionPrimitive, ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { useCallback, useState } from "react";
import { newSince, shownCount } from "../../lib/chat/scroll-follow";
import { cn } from "../../lib/utils";
import { IconAction } from "../shell/icon-action";
import { Skeleton } from "../ui/skeleton";
import { StatusBadge, type StatusTone } from "../ui/status";
import { initialThreadState, isThreadRunning, type ThreadState } from "../../lib/chat/thread-state";
import { ErrorNotice } from "../admin/error-notice";
import { ThreadContextGauge } from "../shell/context-gauge";
import { AgentVersionBadge } from "./agent-version";
import { ArtifactList } from "./artifact-list";
import { CompactNowProvider, useCompactNow } from "./compact-now";
import { useEdgeGlow } from "./edge-glow";
import { HeaderCollapseButton } from "./pane-strip";
import { PaneAnnouncer } from "./pane-announcer";
import { PaneSplitControls } from "./split-controls";
import { useSplit } from "./split-state";
import { Composer } from "./composer";
import { ComposerDictationProvider } from "./composer-steer";
import { DraftProjectControl } from "./draft-project-control";
import { ProjectBar } from "./project-bar";
import { OpenThreadContext } from "./fork-dialog";
import { useKaijuExtras, type KaijuThreadExtras } from "./kaiju-runtime";
import { LineageStrip } from "./lineage-strip";
import { ContinueProvider } from "./continue-from";
import { TreeBranchBar, TreeButton } from "./tree-entry-points";
import { TreeHost, useTreeData } from "./tree-host";
import { AssistantMessage, EditComposer, UserMessage } from "./messages";
import { RunNotices } from "./run-notices";
import { SteeringPanel } from "./steering-panel";
import { SyncConflictNotices } from "../files/sync-conflict-notice";
import { DroppedAppNotice } from "../apps/queued-app-cards";
import { ThreadCommands } from "./thread-commands";
import { SmartStarterChips } from "./smart-starter-chips";
import { ContextStarterChips, useContextStarters } from "./context-starter-chips";
import { AgentStarters, FollowupChips, useAgentStarters } from "./suggestion-chips";
import { ThreadTitle } from "./thread-title";
import { useThreadOpening } from "./thread-on-screen";
import { useFollowLatest } from "./use-follow";
import { useReveal, useRevealRequests } from "./use-reveal";
import { THREAD_TITLE_ID, usePane, usePaneDomId } from "./pane-context";

interface ThreadStatusCue {
  readonly label: string;
  readonly tone: StatusTone;
  readonly pulse: boolean;
}

/**
 * The header's state badge (KOBE-301): Running is green with a softly pulsing dot, Interrupted
 * amber (it needs the member: Retry or Continue), In Trash grey. The label always shows.
 */
export function statusLabel(state: ThreadState): ThreadStatusCue | undefined {
  if (state.summary?.deletedAt != null) return { label: "In Trash", tone: "idle", pulse: false };
  if (isThreadRunning(state)) return { label: "Running", tone: "running", pulse: true };
  if (state.interruptedRun !== null || state.summary?.status === "interrupted")
    return { label: "Interrupted", tone: "attention", pulse: false };
  return undefined;
}

/**
 * The conversation column's width (KOBE-418: 80rem, 1280 px; 44rem before): the messages, the run
 * notices, the steering panel, the composer and the gauge under it. It still shrinks to fit beside
 * the rail and an artifact column (the grid's 400 px floor, KOBE-305).
 */
export const THREAD_MAX_WIDTH = "80rem";
const DRAFT_STATE = initialThreadState(null);
const COMPOSER_VARS = { "--thread-max-width": THREAD_MAX_WIDTH } as React.CSSProperties;

/** The gauge at the end of the row under the composer (KOBE-418), with its red Compact. */
function ComposerGauge() {
  const { blocker, open } = useCompactNow();
  return <ThreadContextGauge compactBlocker={blocker} onCompact={open} />;
}

function ThreadWelcome() {
  return (
    <div className="mb-6 flex flex-col px-2">
      <p className="animate-in fade-in slide-in-from-bottom-1 fill-mode-both text-2xl font-medium tracking-tight duration-200">
        How can I help you today?
      </p>
      <p className="text-muted-foreground animate-in fade-in fill-mode-both mt-2 text-sm duration-300">
        Ask the agent anything. It works in your own isolated workspace, and every tool it uses
        follows your team&apos;s policy.
      </p>
    </div>
  );
}

/** Suggestions fill the composer; the person reviews the text and sends it (nothing is sent for them). */
function ThreadSuggestions() {
  return (
    <div className="flex w-full flex-col">
      <ThreadPrimitive.Suggestions>
        {() => (
          <div className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-200">
            <SuggestionPrimitive.Trigger asChild>
              <button
                type="button"
                className="group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md border-0 bg-transparent px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none"
              >
                <span
                  aria-hidden
                  className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs"
                >
                  {">"}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <SuggestionPrimitive.Title className="text-foreground" />{" "}
                  <SuggestionPrimitive.Description className="text-muted-foreground empty:hidden" />
                </span>
              </button>
            </SuggestionPrimitive.Trigger>
          </div>
        )}
      </ThreadPrimitive.Suggestions>
    </div>
  );
}

/**
 * The floating Jump to latest pill (CE9): mounted while the member is scrolled up, once per thread
 * (keyed), so the count starts from what was on screen then. assistant-ui's ScrollToBottom scrolls
 * and re-pins.
 */
function JumpToLatest() {
  const count = useAuiState((s) => shownCount(s.thread.messages));
  const [atUnpin] = useState(count);
  const fresh = newSince(atUnpin, count);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
      <ThreadPrimitive.ScrollToBottom asChild>
        <IconAction
          command="jump-to-latest"
          variant="outline"
          side="top"
          badge={fresh > 0 ? `${fresh} new ${fresh === 1 ? "message" : "messages"}` : undefined}
          count={fresh > 0 ? fresh : undefined}
          className="bg-background pointer-events-auto size-9 rounded-full shadow-md"
        />
      </ThreadPrimitive.ScrollToBottom>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div role="status" className="animate-in fade-in flex flex-col gap-y-6 px-2 duration-200">
      <span className="sr-only">Loading the conversation…</span>
      <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
      <div className="flex flex-col gap-y-2">
        <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

/**
 * The message list over the composer (CE9, KOBE-205). Once a thread has messages the list is its
 * own scroll container and the composer a fixed footer below it, outside the scroll; an empty
 * thread centres the welcome and the composer instead. Scroll anchoring (`overflow-anchor`) keeps
 * what is on screen still while content above it grows, such as a tool card. `turnAnchor` stays
 * assistant-ui's default (bottom) on purpose: Chris asked for the chat to follow the stream, and
 * `top` does not follow during a run. assistant-ui follows only while `useFollowLatest` is pinned.
 */
function MessagesAndComposer({
  extras,
  welcome,
  inShell,
}: {
  readonly extras: KaijuThreadExtras;
  readonly welcome: boolean;
  /** The chat shell shows the context gauge under the composer; the builder's test pane not. */
  readonly inShell: boolean;
}) {
  // A second pane (SC-A) leaves the focus where the member is, unless Open in split or New
  // conversation in split asked for it (SC-B).
  const pane = usePane();
  const split = useSplit();
  const secondFocus = split?.secondFocus ?? 0;
  // Only the focus target's composer takes the focus on its own: a late request from the other
  // pane (the first pane's thread settling as the Threads panel closes) never pulls it across.
  const focusTarget = split?.focusTarget;
  const focusAllowed = useCallback(
    () => focusTarget === undefined || focusTarget() === pane,
    [focusTarget, pane],
  );
  const autoFocus = inShell && (pane === "primary" || secondFocus > 0);
  const focusRequest = inShell && pane === "secondary" ? secondFocus : undefined;
  const { state } = extras;
  const starters = useAgentStarters(extras);
  // KOBE-866 review H2: the stand-in new conversation of a thread still opening offers nothing.
  const opening = useThreadOpening() !== undefined;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const hasMessages = useAuiState((s) => s.thread.messages.length > 0);
  const offersStarters = state.phase === "ready" && !opening && state.summary?.readOnly !== true;
  // KOBE-1002 (CS-9): context chips only in a new, empty conversation; they replace the others.
  const contextStarters = useContextStarters(
    offersStarters && state.threadId === null && !hasMessages,
  );
  const follow = useFollowLatest(
    viewport,
    state.threadId,
    state.phase === "ready" && hasMessages,
    state.actionError,
  );
  useReveal(state, extras.projection, viewport);
  // To review's evidence quotes scroll here (KOBE-396).
  useRevealRequests(state.threadId, extras.controller);
  const tree = useTreeData();
  const titleId = usePaneDomId(THREAD_TITLE_ID);
  // The palette's message actions act on the message last focused or hovered (CT4).
  const remember = (target: EventTarget) => {
    const id = (target as Element).closest?.("[data-message-id]")?.getAttribute("data-message-id");
    if (tree && id) tree.focusedMessage.current = id;
  };
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ThreadPrimitive.Viewport
          ref={setViewport}
          autoScroll={follow === "pinned"}
          scrollToBottomOnRunStart={false}
          scrollToBottomOnInitialize={false}
          scrollToBottomOnThreadSwitch={false}
          role="region"
          aria-labelledby={titleId}
          // Only the message list is busy: the opening box's status stays announced (review N2).
          aria-busy={opening || undefined}
          data-kaiju-scroll="messages"
          data-kaiju-follow={follow}
          onFocusCapture={(e) => remember(e.target)}
          onPointerOverCapture={(e) => remember(e.target)}
          className="flex min-h-0 flex-1 flex-col overflow-x-auto overflow-y-auto overscroll-contain scroll-smooth [overflow-anchor:auto] motion-reduce:scroll-auto"
        >
          <div
            className={cn(
              "mx-auto flex w-full max-w-(--thread-max-width) flex-col px-4 pt-4 pb-14",
              welcome ? "mt-auto pb-6" : "flex-1",
            )}
          >
            {state.phase === "loading" && <LoadingSkeleton />}
            <ThreadPrimitive.Empty>
              {state.phase === "ready" && !opening && <ThreadWelcome />}
            </ThreadPrimitive.Empty>
            <div className="flex flex-col gap-y-6 empty:hidden">
              <ThreadPrimitive.Messages>
                {({ message }) =>
                  message.role === "user" ? (
                    message.composer.isEditing ? (
                      <EditComposer />
                    ) : (
                      <UserMessage />
                    )
                  ) : (
                    <AssistantMessage />
                  )
                }
              </ThreadPrimitive.Messages>
            </div>
          </div>
        </ThreadPrimitive.Viewport>
        {follow === "unpinned" && hasMessages && <JumpToLatest key={state.threadId ?? ""} />}
      </div>
      <div data-kaiju-composer className={cn("bg-card shrink-0", welcome && "flex-1")}>
        <div
          data-kaiju-composer-column
          className="mx-auto flex w-full max-w-(--thread-max-width) flex-col gap-3 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-6"
        >
          {/* Long notices scroll on their own, so they never push the composer away. */}
          <div className="max-h-[30dvh] overflow-y-auto overscroll-contain empty:hidden">
            <RunNotices extras={extras} />
            <DroppedAppNotice />
            <SyncConflictNotices />
          </div>
          <FollowupChips extras={extras} />
          <ComposerDictationProvider>
            {/* The overlay sheet at 768–820 px ends above this box (KOBE-269, chat-global.css). */}
            <div className="flex flex-col" data-kaiju-composer-box>
              <SteeringPanel extras={extras} />
              <Composer
                extras={extras}
                footer={inShell ? <ComposerGauge /> : undefined}
                autoFocus={autoFocus}
                focusRequest={focusRequest}
                focusAllowed={focusAllowed}
              />
            </div>
          </ComposerDictationProvider>
          <AuiIf condition={(s) => s.thread.messages.length === 0 && s.composer.isEmpty}>
            {offersStarters &&
              (contextStarters.replacing ? (
                <ContextStarterChips context={contextStarters} />
              ) : (
                <>
                  {starters.length > 0 ? (
                    <AgentStarters starters={starters} />
                  ) : (
                    <ThreadSuggestions />
                  )}
                  {state.threadId === null && <SmartStarterChips />}
                </>
              ))}
          </AuiIf>
        </div>
      </div>
    </>
  );
}

/**
 * The conversation on screen: the active branch of the entry tree, the run notices, the steering
 * panel (CE10) and the composer, whose toolbar holds the agent, model and thinking selectors and
 * whose footer the context gauge (KOBE-418).
 * It fills its column and never grows past it: only the message list scrolls (KOBE-205).
 * In the chat shell (`inShell`) the title is editable and Compact now is offered; the builder's
 * test pane has neither.
 */
export function ThreadView(
  props: {
    readonly onOpenThread?: ((threadId: string) => void) | undefined;
    readonly inShell?: boolean;
  } = {},
) {
  // The workspace hosts the Conversation tree at `/tree`; a test pane hosts its own (CT19).
  const host = useTreeData();
  const view = <ThreadViewBody {...props} />;
  return host ? view : <TreeHost onOpenThread={props.onOpenThread}>{view}</TreeHost>;
}

function ThreadViewBody({
  onOpenThread,
  inShell = false,
}: {
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
  readonly inShell?: boolean;
}) {
  // The pane it fills (split conversations, SC-A); the first when not split.
  const pane = usePane();
  const extras = useKaijuExtras();
  const isEmpty = useAuiState((s) => s.thread.messages.length === 0);
  const glow = useEdgeGlow(extras?.state ?? DRAFT_STATE);
  // KOBE-866: while a thread opened by its address loads, the new conversation on screen in its
  // place is not the member's: no project chooser.
  const opening = useThreadOpening() !== undefined;
  if (!extras) return null;
  const { state } = extras;
  const label = statusLabel(state);
  const welcome = state.phase === "ready" && isEmpty;

  return (
    <ThreadPrimitive.Root
      data-kaiju-thread-root
      data-kaiju-thread-pane={pane}
      data-kaiju-edge-glow={glow ?? undefined}
      className="bg-card @container relative flex min-h-0 flex-1 flex-col overflow-hidden"
      style={COMPOSER_VARS}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3 pb-2">
        {/* KOBE-913 / KOBE-918: the column's collapse, or with two panes the pane's own. */}
        {inShell && <HeaderCollapseButton />}
        <ThreadTitle state={state} controller={extras.controller} editable={inShell} />
        {state.threadId === null && inShell && !opening && <DraftProjectControl />}
        {label && (
          <StatusBadge tone={label.tone} pulse={label.pulse}>
            {label.label}
          </StatusBadge>
        )}
        <AgentVersionBadge extras={extras} />
        <TreeButton extras={extras} />
        {/* Split conversations (SC-B, KOBE-917): the Split menu, the pane's × and switch. */}
        {inShell && <PaneSplitControls />}
      </header>
      <div className="mx-auto w-full max-w-(--thread-max-width) px-4">
        <ProjectBar extras={extras} onOpenThread={onOpenThread} />
        <OpenThreadContext.Provider value={onOpenThread}>
          <LineageStrip extras={extras} />
        </OpenThreadContext.Provider>
        <TreeBranchBar extras={extras} />
      </div>
      <ArtifactList />
      {state.phase === "error" && state.loadError && (
        <div className="mx-auto flex w-full max-w-(--thread-max-width) flex-col gap-2 px-4">
          <ErrorNotice error={state.loadError} />
          {extras.controller && (
            <button type="button" className="self-start" onClick={extras.controller.retryLoad}>
              Try again
            </button>
          )}
        </div>
      )}
      <OpenThreadContext.Provider value={onOpenThread}>
        <ThreadCommands extras={extras} />
        <CompactNowProvider extras={extras} enabled={inShell}>
          <ThreadPrimitive.ViewportProvider>
            <ContinueProvider extras={extras}>
              <MessagesAndComposer extras={extras} welcome={welcome} inShell={inShell} />
            </ContinueProvider>
          </ThreadPrimitive.ViewportProvider>
        </CompactNowProvider>
      </OpenThreadContext.Provider>
      {/* Names its conversation while two are open (KOBE-919). */}
      <PaneAnnouncer state={state} />
    </ThreadPrimitive.Root>
  );
}
