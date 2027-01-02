"use client";

import { AppContextChips } from "../apps/app-context-chips";
import { AppItemChips } from "../apps/app-item-chips";
import { ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { isThreadRunning } from "../../lib/chat/thread-state";
import { waitingQuestion } from "../../lib/chat/agent-question";
import { focusWaitingQuestion } from "./question-card";
import { ComposerAttachments } from "./attachment-chips";
import { ViewingChip } from "./viewing-chip";
import { ContinueChip } from "./continue-from";
import { isBrowsing } from "../../lib/chat/head";
import { MentionChips, MentionPicker } from "./mention-picker";
import { useComposerMentionDrop } from "./composer-mention-drop";
import { useComposerDictation, useSteer } from "./composer-steer";
import { useChatSession, type KaijuThreadExtras } from "./kaiju-runtime";
import { ariaKeyShortcuts } from "../../lib/shell/commands";
import { refusedPiCommand } from "../../lib/shell/pi-commands";
import { shortcutOf } from "../../lib/shell/shortcuts";
import { useBindCommands, useBoundCommands } from "../shell/command-bindings";
import { cn } from "../../lib/utils";
import {
  AttachedFolderNames,
  ComposerFolderChips,
  ComposerFolders,
} from "../folders/composer-folders";
import { useConversationFolders } from "../folders/use-conversation-folders";
import { ComposerSelectors, useComposerPicker, useFoldedSelectors } from "./composer-selectors";
import { ModelWarning } from "./model-picker";
import { useComposerHandover } from "./use-composer-handover";
import { useReloadDraft } from "./use-reload-draft";
import { useComposerAutoFocus } from "./use-composer-focus";
import { SkillPickChip } from "./plus-skills";
import { SlashMenu } from "./slash-menu";
import { useAppInserts } from "./composer-app-inserts";
import { PagePickChips, usePagePickTarget } from "./page-pick-chips";
import {
  composerBindings,
  createDragHandlers,
  createKeyDown,
  createQueue,
} from "./composer-handlers";
import {
  ComposerFooterRow,
  ComposerHint,
  ComposerNotes,
  ComposerToolbar,
  ReadOnlyBanner,
  TrashBanner,
} from "./composer-parts";
import panelStyles from "./composer.module.css";
import { MemoryToast } from "./memory-toast";
import { DeletionReadOnlyBanner, usePendingDeletion } from "./workspace-deletion-banner";
import { ComposerOpening } from "./composer-opening";
import { takeFocusAfterOpening, useThreadOpening } from "./thread-on-screen";
import { COMPOSER_HINT_ID, COMPOSER_ID, useNewDraftKey, usePaneDomId } from "./pane-context";

export { INSERT_SETTLE_MS, settlesInsert } from "./composer-app-inserts";

/**
 * The composer (D17). Idle: Enter sends. While a run holds the thread the primary button reads
 * **Queue** and Enter queues the message (it runs next, in order); Ctrl/Cmd+Shift+Enter steers it
 * into the running agent at its next safe point, as the **Steer** button next to Queue does
 * (KOBE-942). Stop sits in the steering panel above the input (CE10, `steering-panel.tsx`). The text is cleared only
 * once the server accepted it. The mic button dictates into the prompt (`lib/chat/dictation.ts`);
 * sending stops dictation. Its toolbar starts with the + menu (KOBE-451: Attach files,
 * Connectors, Memory with Learn from this chat (KOBE-395), Skills, Apps). Before the first prompt the toolbar then holds the
 * conversation's Agent, Model and Thinking selectors (KOBE-418), folded into one menu on a narrow
 * composer; after it they move to the line below, before the context gauge (KOBE-450).
 */
export function Composer({
  extras,
  footer,
  autoFocus = false,
  focusRequest,
  focusAllowed,
}: {
  readonly extras: KaijuThreadExtras;
  /** The chat shell's composer takes the focus on load and thread switches (KOBE-840). */
  readonly autoFocus?: boolean;
  /** Each new value asks for the focus again, as a thread switch does (the second pane, SC-B). */
  readonly focusRequest?: number | undefined;
  /** Asked before the focus moves here on its own (the split's focused pane, SC-B). */
  readonly focusAllowed?: (() => boolean) | undefined;
  /** The end of the row under the box (the context gauge, KOBE-418); shown under a banner too. */
  readonly footer?: ReactNode;
}) {
  const aui = useAui();
  const session = useChatSession();
  const text = useAuiState((s) => s.composer.text);
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  // KOBE-840: the focus comes here on load, New chat and another thread on screen.
  const threadKey = useAuiState((s) => s.threadListItem.id);
  const { controller, state } = extras;
  const running = isThreadRunning(state);
  const inTrash = state.summary?.deletedAt != null;
  const empty = text.trim() === "";
  // A message starting with a Pi command Kaiju doesn't offer is never sent (KOBE-450, LOW-5).
  const piRefusal = refusedPiCommand(text);
  const dictation = useComposerDictation();
  const { steer, unavailable } = useSteer(extras);
  const newDraft = useNewDraftKey();
  const draft = remoteId ?? newDraft;
  const blocker = session.attachments.blocker(draft);
  const filePicker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [dragging, setDragging] = useState(false);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const folded = useFoldedSelectors(panel);
  const picker = useComposerPicker(extras);
  // KOBE-450: the selectors leave the toolbar once the thread has its first prompt.
  const started = remoteId !== undefined;
  const folders = useConversationFolders(remoteId ?? null, state.summary, newDraft);
  // The conversation made of this pane's draft is on screen now: its chips can go (KOBE-1209).
  useEffect(() => {
    if (remoteId !== undefined) session.drafts.arrived(newDraft, remoteId);
  }, [remoteId, session, newDraft]);
  // A fork at a prompt opens with that prompt as its draft (KOBE-216), once.
  useEffect(() => {
    if (remoteId === undefined) return;
    const prefill = session.takeComposerDraft(remoteId);
    if (prefill !== undefined) aui.composer.setText(prefill);
  }, [remoteId, session, aui]);
  useReloadDraft(draft);
  useComposerHandover(draft, controller);
  useComposerAutoFocus(
    input,
    focusRequest === undefined ? threadKey : `${threadKey}#${focusRequest}`,
    autoFocus,
    focusAllowed,
    focusRequest !== undefined,
  );

  const attach = (list: FileList | null) => {
    if (list && list.length > 0) session.attachments.add(draft, [...list], remoteId);
  };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    attach(e.target.files);
    e.target.value = ""; // the same file can be picked again after removing it
  };
  // A Workspace pending deletion is read-only for everyone (KOBE-791): no composer at all.
  const pendingDeletion = usePendingDeletion();
  const readOnly = extras.state.summary?.readOnly === true || pendingDeletion !== null;
  // KOBE-866: a thread opened by its address is not on screen yet; the runtime's new conversation
  // stands in for it, so nothing may go into a draft until it is (see ComposerOpening).
  const opening = useThreadOpening();
  const writable = !readOnly && !inTrash && opening === undefined;
  // Leaving a thread still opening for a new conversation brings the focus here (review N3).
  const isOpening = opening !== undefined;
  useEffect(() => {
    if (!isOpening && takeFocusAfterOpening()) input.current?.focus();
  }, [isOpening]);
  // A workspace row from the Files tree is a mention (KOBE-374); files from the computer attach.
  // An app frame's pointer drag (KOBE-553) drops on the panel too.
  const rowDrop = useComposerMentionDrop({
    draft,
    text,
    input,
    writable,
    panel,
  });
  // A new conversation's draft takes a rail picker's text too (KOBE-460).
  const appInsert = useAppInserts(input, text, draft, writable);
  // Elements picked in a rendered HTML page come to this composer while it is on screen (KOBE-880).
  usePagePickTarget(draft, writable);
  const { onDragOver, onDrop, onDragLeave } = createDragHandlers(rowDrop, attach, setDragging);
  const queue = createQueue({
    controller,
    empty,
    blocker,
    piRefusal,
    dictation,
    session,
    draft,
    text,
    aui,
  });
  // KOBE-1171 (AU-4, AU-14): while the agent's question waits, a message answers it, and the
  // shortcut jumps to its card (in this pane).
  const asking =
    running && !readOnly && waitingQuestion(state.live?.tools, Date.now()) !== undefined;
  useBindCommands(
    composerBindings(
      () => input.current?.focus(),
      { run: () => void steer(), unavailable },
      { running, readOnly, inTrash },
      asking
        ? () => focusWaitingQuestion(input.current?.closest("[data-kaiju-pane]") ?? document)
        : undefined,
    ),
  );
  const editLast = useBoundCommands()["edit-last-message"];
  const composerId = usePaneDomId(COMPOSER_ID);
  const hintId = usePaneDomId(COMPOSER_HINT_ID);
  const onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void = createKeyDown({
    rowDrop,
    state,
    controller,
    session,
    draft,
    editLast,
    appPending: appInsert.pending,
    piRefusal,
    running,
    steer,
    queue,
  });

  if (pendingDeletion) return <DeletionReadOnlyBanner pending={pendingDeletion} footer={footer} />;
  if (opening) return <ComposerOpening key={opening.id} opening={opening} footer={footer} />;
  if (readOnly && !inTrash) {
    return (
      <ReadOnlyBanner footer={footer} folders={<AttachedFolderNames conversation={folders} />} />
    );
  }
  if (inTrash) {
    return <TrashBanner onRestore={() => void aui.threadListItem.unarchive()} footer={footer} />;
  }

  // Trigger popovers (KOBE-223 `@` files, KOBE-224 `/` actions) share the input's keys.
  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.Root
        className="relative flex w-full flex-col gap-2"
        onSubmit={() => {
          dictation.cancel();
          // A new thread is created by this send: its title is the message's first line.
          if (remoteId === undefined) session.setNextTitle(text);
        }}
      >
        <div
          ref={setPanel}
          data-kaiju-composer-panel
          data-running={running || undefined}
          data-dragging={dragging || undefined}
          data-mention-drop={rowDrop.rowDrop ?? undefined}
          data-app-insert={appInsert.flash || undefined}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            panelStyles.panel,
            "border-foreground/10 data-[dragging]:border-primary data-[dragging]:bg-primary/5 bg-muted/30 flex w-full cursor-text flex-col gap-2 rounded-2xl border p-2",
          )}
        >
          <MentionPicker input={input} onPick={rowDrop.pick} />
          <SlashMenu input={input} />
          <ComposerAttachments draft={draft} threadId={remoteId} />
          <ComposerFolderChips conversation={folders} onRemoved={() => input.current?.focus()} />
          <MentionChips draft={draft} onRemoved={() => input.current?.focus()} />
          <AppContextChips draft={draft} />
          <AppItemChips draft={draft} />
          <PagePickChips draft={draft} />
          <SkillPickChip draft={draft} />
          <ViewingChip />
          <ContinueChip extras={extras} />
          <ComposerNotes
            branching={isBrowsing(state)}
            pending={appInsert.pending}
            onConfirm={appInsert.confirm}
          />
          <label htmlFor={composerId} className="sr-only">
            Message
          </label>
          <ComposerPrimitive.Input
            ref={input}
            id={composerId}
            placeholder={
              asking
                ? "Type to answer the agent's question, or use its card"
                : running
                  ? "Type to queue a message, or steer the agent"
                  : "Message the agent"
            }
            aria-describedby={hintId}
            aria-keyshortcuts={ariaKeyShortcuts(shortcutOf("focus-composer"))}
            onKeyDown={onKeyDown}
            submitMode="enter"
            rows={1}
            enterKeyHint="send"
            className={cn(
              panelStyles.input,
              "caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none border-0 bg-transparent px-2.5 py-1 text-base leading-6 outline-none focus-visible:shadow-none",
            )}
          />
          <ComposerToolbar
            filePicker={filePicker}
            onPick={onPick}
            draft={draft}
            threadId={remoteId}
            running={running}
            started={started}
            picker={picker}
            folded={folded}
            folders={<ComposerFolders conversation={folders} />}
            dictation={dictation}
            text={text}
            queue={queue}
            queueDisabled={
              empty || blocker !== undefined || appInsert.pending !== null || piRefusal !== null
            }
            steer={steer}
            steerUnavailable={unavailable}
            sendDisabled={blocker !== undefined || appInsert.pending !== null || piRefusal !== null}
          />
          {picker && <ModelWarning picker={picker} />}
        </div>
        {/* A learning pass found memories (KOBE-900): a toast, Review now opens its dialog. */}
        <MemoryToast teamId={session.teamId} threadId={remoteId} />
        <ComposerFooterRow
          footer={footer}
          hint={
            <ComposerHint
              rowDrop={rowDrop}
              blocker={blocker}
              piRefusal={piRefusal}
              dictation={dictation}
              running={running}
              asking={asking}
            />
          }
          lead={
            started ? (
              <ComposerSelectors picker={picker} folded={false} placement="below" />
            ) : undefined
          }
        />
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
}
