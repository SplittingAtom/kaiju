"use client";

import { usePaneDomId } from "./pane-context";
import { splitAppContext } from "../../lib/apps/app-context";
import { parseLateAnswers } from "../../lib/chat/late-answers";
import {
  splitConnectorTaskResult,
  splitItemReferences,
  splitSkillRequest,
  type ConnectorTaskResult,
} from "@kaiju/protocol";
import {
  ActionBarPrimitive,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  useAuiState,
  type DataMessagePartProps,
  type TextMessagePartProps,
} from "@assistant-ui/react";
import { CheckIcon, CopyIcon, WandSparklesIcon, XIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import {
  branchPointOfMeta,
  retryPoint,
  type KaijuMessageMeta,
  type SkippedReport,
} from "../../lib/chat/tree";
import { shortcutOf } from "../../lib/shell/shortcuts";
import { Button } from "../ui/button";
import { IconAction } from "../shell/icon-action";
import { AppCardPart } from "../apps/app-card";
import { AppItemChips, SentItemChips } from "../apps/app-item-chips";
import { itemsOfReferences } from "../../lib/apps/app-items";
import { editSkillKey, useChatSession, useKaijuExtras } from "./kaiju-runtime";
import { useSkillPick } from "./plus-skills";
import { isReadOnlyThread } from "./project-bar";
import { WhyMemoriesAction } from "./why-memories";
import { SaveAsCaseAction } from "../skills/save-test-case-action";
import { SentAttachments } from "./attachment-chips";
import { Markdown } from "./markdown";
import {
  AnswerFeedbackButtons,
  AnswerFeedbackDetails,
  AnswerFeedbackScope,
} from "./answer-feedback";
import { MessageFooter } from "./message-footer";
import { RunEndBlock } from "./run-error-block";
import { AnswerBlockedNotices } from "./answer-blocked";
import { ForkAction } from "./fork-dialog";
import { ContinueAction, useDimmed } from "./continue-from";
import { RegenerateWith } from "./regenerate-with";
import { AnswerDetailScope, AnswerDetailToggle, Disclosure, useDisclosure } from "./detail";
import { CompactNowButton } from "./compact-now";
import { MarkerPart, MessageMarkers, withApprovalMarker } from "./markers";
import { UsedSkills, useUsedSkills } from "./skill-badge";
import {
  AppAnswerParts,
  hiddenInAppAnswer,
  keptInAppAnswer,
  withAppAnswerPass,
} from "./app-answer";
import { useAppAnswer } from "../apps/use-app-answer";
import { Reasoning } from "./reasoning";
import { FullOutputStatus, Output, useFullOutput } from "./tool-output";
import { ToolCallCard } from "./tool-call";
import { useArriving } from "./use-arriving";
import styles from "./chat.module.css";

/** A skill the member picked for this message (KOBE-451): the server's line, shown as a chip. */
function SentSkill({ name }: { readonly name: string }) {
  return (
    <p
      data-kaiju-sent-skill={name}
      className="text-muted-foreground m-0 mb-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
    >
      <WandSparklesIcon aria-hidden className="size-3" />
      Skill: {name}
    </p>
  );
}

/**
 * A finished connector task's result (KOBE-987): the server posted it to continue the
 * conversation, so it shows as the task's result, not as the member's words. Untrusted data.
 */
export function SentTaskResult({ result }: { readonly result: ConnectorTaskResult }) {
  return (
    <section
      aria-label="Connector task result"
      data-kaiju-task-result={result.status}
      className="rounded-md border px-2 py-1 text-xs"
    >
      <details>
        <summary className="cursor-pointer">
          {result.status === "failed"
            ? "Connector task ended with an error"
            : "Connector task finished"}
          : {result.tool} ({result.connector})
        </summary>
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap">{result.text}</pre>
      </details>
    </section>
  );
}

/**
 * Answers sent with Answer anyway (KOBE-1172, AU-E): the message's JSON block is for the agent
 * (question ids, option values); the member sees this note, the card above shows the answers.
 */
export function SentLateAnswers() {
  return (
    <span data-kaiju-sent-late-answers className="text-muted-foreground italic">
      Answers to the agent&apos;s questions, sent after the time limit. They show on its questions
      card.
    </span>
  );
}

/** The user's message as typed (React escapes it). */
function PlainText({ text }: TextMessagePartProps) {
  const task = splitConnectorTaskResult(text);
  if (task !== undefined) return <SentTaskResult result={task} />;
  if (parseLateAnswers(text) !== undefined) return <SentLateAnswers />;
  // MCP Apps context sent with the message (KOBE-439): shown as chips, the JSON one click away.
  const { contexts, rest: afterContext } = splitAppContext(text);
  // The skill it was sent with (KOBE-451): the projection takes the server's line out of the text
  // (meta.skill); a prompt shown before Pi saved it may still carry the line.
  const meta = useMeta();
  const parsed = splitSkillRequest(afterContext);
  const skill = (meta?.kind === "user" ? meta.skill : undefined) ?? parsed.skill;
  // Items an app put in the composer as chips (KOBE-490): the server's line, shown as chips.
  // The projection takes the line out of the text (meta.references), like the skill's.
  const split = splitItemReferences(parsed.rest);
  const references = (meta?.kind === "user" ? meta.references : undefined) ?? split.references;
  const rest = split.rest;
  if (contexts.length === 0 && skill === null && references.length === 0) {
    return <span>{text}</span>;
  }
  return (
    <>
      {contexts.length > 0 && (
        <ul aria-label="App context sent" className="m-0 mb-1 flex list-none flex-col gap-1 p-0">
          {contexts.map((c, i) => (
            <li key={i} data-kaiju-sent-app-context className="rounded-md border px-2 py-1 text-xs">
              <details>
                <summary className="cursor-pointer">
                  Context from {c.source} (untrusted data)
                </summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">{c.json}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      {skill !== null && <SentSkill name={skill} />}
      <span className={skill !== null ? "block" : undefined}>{rest}</span>
      <SentItemChips references={references} />
    </>
  );
}

function Problem({ data }: DataMessagePartProps) {
  const problem = data as { readonly reason?: string; readonly message?: string };
  return (
    <p className={problem.reason === "error" ? styles.denied : styles.notice} role="note">
      {problem.message}
    </p>
  );
}

/**
 * A scheduled run's skipped-actions summary (KOBE-178): the server's template text, one line per
 * skipped call ("- tool (risk): reason"), shown as plain text. Empty text: the body is offloaded.
 */
function SkippedReportCard({ text, count }: SkippedReport) {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const calls = lines.filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
  const intro = lines.filter((l) => !l.startsWith("- ") && l !== "Skipped actions");
  return (
    <section className={styles.skipped} aria-label="Skipped actions">
      <p className={styles.skippedTitle}>Skipped actions{count > 0 ? ` (${count})` : ""}</p>
      {lines.length === 0 && (
        <p className={styles.hint}>This scheduled run&apos;s report is too large to show here.</p>
      )}
      {intro.map((line, i) => (
        <p key={i} className={styles.hint}>
          {line}
        </p>
      ))}
      {calls.length > 0 && (
        <ul className={styles.skippedList}>
          {calls.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SkippedActions({ data }: DataMessagePartProps) {
  const { text = "", count = 0 } = data as Partial<SkippedReport>;
  return <SkippedReportCard text={text} count={count} />;
}

/**
 * An entry whose body is in object storage (D15): its role is unknown until read, so it shows as
 * its own block, read when opened (a tool output then shows; anything else says it can't).
 */
function Offloaded({ data }: DataMessagePartProps) {
  const { entryId } = data as { readonly entryId?: string };
  const { open, setOpen } = useDisclosure();
  const { output, retry } = useFullOutput(entryId, open);
  return (
    <Disclosure
      open={open}
      onOpenChange={setOpen}
      className="text-muted-foreground -ms-2 text-sm"
      bodyClassName="ps-2"
      summary={<span>A large part of this answer, stored separately</span>}
    >
      {output.status === "ready" ? (
        <Output text={output.text} error={output.isError} truncated={output.truncated} />
      ) : (
        <FullOutputStatus output={output} retry={retry} />
      )}
    </Disclosure>
  );
}

/**
 * Agent text: sanitised Markdown (`markdown.tsx`); the user's own text stays as typed. The part
 * being written fades its words in (KOBE-207); the status changes once per part, not per token.
 */
function MarkdownText({ text, status }: TextMessagePartProps) {
  return <Markdown text={text} words arriving={useArriving(status)} />;
}

const ASSISTANT_PARTS = {
  Text: MarkdownText,
  Reasoning,
  tools: { Override: withApprovalMarker(ToolCallCard) },
  data: {
    by_name: {
      "kaiju-marker": MarkerPart,
      "kaiju-problem": Problem,
      "kaiju-offloaded": Offloaded,
      "kaiju-skipped": SkippedActions,
      "kaiju-app-card": AppCardPart,
    },
  },
} as const;

/**
 * An answer's parts (KOBE-608): the same, each in its pass of an app answer (`app-answer.tsx`):
 * content hides behind "Show response", approvals, problems and markers never do.
 */
const ANSWER_PARTS = {
  Text: hiddenInAppAnswer(MarkdownText),
  Reasoning: hiddenInAppAnswer(Reasoning),
  tools: { Override: withAppAnswerPass(ToolCallCard) },
  data: {
    by_name: {
      "kaiju-marker": keptInAppAnswer(MarkerPart),
      "kaiju-problem": keptInAppAnswer(Problem),
      "kaiju-offloaded": hiddenInAppAnswer(Offloaded),
      "kaiju-skipped": hiddenInAppAnswer(SkippedActions),
      "kaiju-app-card": keptInAppAnswer(AppCardPart),
    },
  },
} as const;

function useMeta(): KaijuMessageMeta | undefined {
  return useAuiState((s) => s.message.metadata.custom as KaijuMessageMeta | undefined);
}

export function UserMessage() {
  const meta = useMeta();
  const waiting = meta?.kind === "user" && meta.waiting === true;
  const extras = useKaijuExtras();
  const readOnly = isReadOnlyThread(extras);
  const canEdit =
    !readOnly && extras !== undefined && branchPointOfMeta(extras.projection, meta) !== undefined;
  // The last message sent is the one Mod+Shift+E edits (CE23): its Edit tooltip names the key.
  const lastSent = useAuiState(
    (s) => s.thread.messages.findLast((m) => m.role === "user")?.id === s.message.id,
  );
  const dimmed = useDimmed();
  return (
    <MessagePrimitive.Root
      data-role="user"
      data-kaiju-dimmed={dimmed || undefined}
      className={cn(
        "group/user animate-in fade-in slide-in-from-bottom-1 grid auto-rows-auto grid-cols-[minmax(72px,1fr)_fit-content(85%)] content-start gap-y-2 px-2 duration-150 [&:where(>*)]:col-start-2",
        waiting && "opacity-75",
        dimmed && "opacity-50",
      )}
    >
      <h3 className="sr-only">You said</h3>
      <MessageMarkers place="before" className="col-span-full col-start-1" />
      {meta?.kind === "user" && meta.attachments && meta.attachments.length > 0 && (
        <div className="col-start-2 min-w-0">
          <SentAttachments files={meta.attachments} />
        </div>
      )}
      <div className="relative col-start-2 min-w-0">
        <div className="peer bg-muted text-foreground rounded-2xl px-4 py-2 wrap-break-word whitespace-pre-wrap empty:hidden">
          <MessagePrimitive.Parts components={{ Text: PlainText }} />
        </div>
        <div className="absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <div className="text-muted-foreground flex items-center [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/user:opacity-100 [@media(hover:hover)]:group-hover/user:opacity-100">
            <ActionBarPrimitive.Root hideWhenRunning className="flex items-center">
              {canEdit && (
                <ActionBarPrimitive.Edit asChild>
                  <IconAction
                    command="edit"
                    size="sm"
                    shortcut={lastSent ? shortcutOf("edit-last-message") : undefined}
                  />
                </ActionBarPrimitive.Edit>
              )}
              <ForkAction meta={meta} />
            </ActionBarPrimitive.Root>
          </div>
        </div>
      </div>
      {meta?.kind === "user" &&
        meta.skipped?.map((report, i) => (
          <div key={i} className="col-span-full col-start-1 min-w-0">
            <SkippedReportCard text={report.text} count={report.count} />
          </div>
        ))}
      {waiting && (
        <span className="text-muted-foreground col-span-full col-start-1 justify-self-end text-xs">
          Sent, waiting for the agent
        </span>
      )}
      <MessageMarkers place="after" className="col-span-full col-start-1" />
    </MessagePrimitive.Root>
  );
}

/** Regenerate re-sends the question before this answer from that question's parent entry. */
function useCanRegenerate(): boolean {
  const parentId = useAuiState((s) => s.message.parentId);
  const extras = useKaijuExtras();
  // KOBE-1117: a prompt Pi never saved (its run failed first) is sent again as it was.
  return extras !== undefined && retryPoint(extras.projection, parentId) !== undefined;
}

export function AssistantMessage() {
  const meta = useMeta();
  if (meta?.kind === "assistant" && meta.appCard === true) return <AppCardMessage />;
  return <AnswerMessage meta={meta} />;
}

/** A rail-launched app card (KOBE-440): the app in the conversation, no answer actions. */
function AppCardMessage() {
  return (
    <MessagePrimitive.Root
      data-role="assistant"
      className="animate-in fade-in slide-in-from-bottom-1 relative duration-150"
    >
      <h3 className="sr-only">An app you opened</h3>
      <MessageMarkers place="before" className="mb-2" />
      <div className="flex flex-col gap-2 px-2">
        <MessagePrimitive.Parts components={ASSISTANT_PARTS} />
      </div>
      <MessageMarkers place="after" className="mt-2" />
    </MessagePrimitive.Root>
  );
}

function AnswerMessage({ meta }: { readonly meta: KaijuMessageMeta | undefined }) {
  const running = useAuiState((s) => s.message.status?.type === "running");
  // KOBE-1117 (ES-4): a run that failed, hit its budget or was stopped left this answer unfinished.
  const incomplete = useAuiState((s) => s.message.status?.type === "incomplete");
  const readOnly = isReadOnlyThread(useKaijuExtras());
  const canRegenerate = useCanRegenerate();
  const dimmed = useDimmed();
  return (
    <MessagePrimitive.Root
      data-role="assistant"
      aria-busy={running}
      data-kaiju-dimmed={dimmed || undefined}
      data-kaiju-incomplete={incomplete || undefined}
      className={cn(
        "group/answer animate-in fade-in slide-in-from-bottom-1 relative duration-150",
        dimmed && "opacity-50",
      )}
    >
      <AnswerFeedbackScope>
        <AnswerDetailScope>
          <h3 className="sr-only">
            {incomplete ? "The agent said (incomplete)" : "The agent said"}
          </h3>
          <MessageMarkers place="before" className="mb-2" />
          <AnswerParts>
            {running && (
              <span className="text-muted-foreground animate-pulse text-sm motion-reduce:animate-none">
                Working…
              </span>
            )}
          </AnswerParts>
          <AnswerBlockedNotices />
          <RunEndBlock canRetry={!readOnly && canRegenerate} />
          <div className="ms-2 flex min-h-7.5 items-center gap-2 pe-2 pt-1.5">
            <ActionBarPrimitive.Root
              hideWhenRunning
              data-kaiju-answer-actions
              className="text-muted-foreground animate-in fade-in -ms-1 flex gap-1 duration-200"
            >
              <CopyAction />
              {!readOnly && canRegenerate && (
                <>
                  <ActionBarPrimitive.Reload asChild>
                    <IconAction command="regenerate" size="sm" />
                  </ActionBarPrimitive.Reload>
                  <RegenerateWith />
                </>
              )}
              <ForkAction meta={meta} />
              <AnswerDetailToggle />
              <WhyMemoriesAction />
              <ContinueAction />
              <AnswerFeedbackButtons />
              <CompactNowButton />
              <SaveAsCaseAction />
            </ActionBarPrimitive.Root>
            {!running && <MessageFooter />}
          </div>
          {!running && <AnswerFeedbackDetails />}
          <MessageMarkers place="after" className="mt-2" />
        </AnswerDetailScope>
      </AnswerFeedbackScope>
    </MessagePrimitive.Root>
  );
}

/** An answer's Copy (the conversation's action bar and Compare's columns). */
function CopyAction() {
  return (
    <ActionBarPrimitive.Copy asChild>
      <IconAction command="copy" size="sm">
        <AuiIf condition={(s) => s.message.isCopied}>
          <CheckIcon aria-hidden />
        </AuiIf>
        <AuiIf condition={(s) => !s.message.isCopied}>
          <CopyIcon aria-hidden />
        </AuiIf>
      </IconAction>
    </ActionBarPrimitive.Copy>
  );
}

/**
 * An answer's parts (markdown, tool cards collapsed, skills), as the conversation shows them; an
 * answer with an MCP App shows only the app, the rest behind "Show response" (KOBE-608).
 */
function AnswerParts({ children }: { readonly children?: ReactNode }) {
  const apps = useAppAnswer();
  const skills = useUsedSkills();
  return (
    <div className="text-foreground flex flex-col gap-2 px-2 leading-relaxed wrap-break-word">
      <AppAnswerParts
        apps={apps}
        parts={ANSWER_PARTS}
        skills={<UsedSkills names={skills} />}
        hasSkills={skills.length > 0}
      />
      {children}
    </div>
  );
}

/**
 * Compare versions (CT10, KOBE-547): an answer read-only, rendered as the conversation renders it,
 * with Copy and the answer's feedback (KOBE-467) and no other action. Needs a message context
 * (`MessageProvider`), since the version shown may be off the branch on screen.
 */
export function ReadOnlyAnswer() {
  return (
    <MessagePrimitive.Root data-role="assistant" className="group/answer relative">
      <AnswerFeedbackScope>
        <AnswerDetailScope>
          <AnswerParts />
          <div
            data-kaiju-answer-actions
            className="text-muted-foreground ms-2 flex min-h-7.5 items-center gap-1 pe-2 pt-1.5"
          >
            <CopyAction />
            <AnswerFeedbackButtons />
          </div>
          <AnswerFeedbackDetails />
        </AnswerDetailScope>
      </AnswerFeedbackScope>
    </MessagePrimitive.Root>
  );
}

/** Compare versions (CT10): a prompt as the conversation shows it, without its actions. */
export function ReadOnlyPrompt() {
  const meta = useMeta();
  return (
    <MessagePrimitive.Root data-role="user" className="flex flex-col items-end gap-1 px-2">
      {meta?.kind === "user" && meta.attachments && meta.attachments.length > 0 && (
        <SentAttachments files={meta.attachments} />
      )}
      <div className="bg-muted text-foreground max-w-[85%] rounded-2xl px-4 py-2 wrap-break-word whitespace-pre-wrap">
        <MessagePrimitive.Parts components={{ Text: PlainText }} />
      </div>
    </MessagePrimitive.Root>
  );
}

/** Edit-and-regenerate: sending the edit branches from the edited message's parent entry. */
/**
 * The edited message's skill (KOBE-451 review MEDIUM-2): kept for the new version unless the
 * member removes the chip. Seeded from the message when the edit box opens.
 */
function EditSkillChip() {
  const meta = useMeta();
  const messageId = useAuiState((s) => s.message.id);
  const session = useChatSession();
  const key = editSkillKey(messageId);
  const sent = meta?.kind === "user" ? meta.skill : undefined;
  useEffect(() => {
    if (sent !== undefined) session.skillPicks.set(key, sent);
    return () => session.skillPicks.clear(key);
  }, [session, key, sent]);
  const picked = useSkillPick(key);
  if (picked === undefined) return null;
  return (
    <span
      data-kaiju-edit-skill={picked}
      className="mx-4 mt-2 inline-flex items-center gap-1.5 self-start rounded-full border px-2 py-0.5 text-xs"
    >
      <WandSparklesIcon aria-hidden className="size-3" />
      Skill: {picked}
      <button
        type="button"
        aria-label={`Remove the skill ${picked}`}
        onClick={() => session.skillPicks.clear(key)}
      >
        <XIcon aria-hidden className="size-3" />
      </button>
    </span>
  );
}

/**
 * The edited message's app items (KOBE-490 review LOW-4): chips again, kept for the new version
 * unless the member removes them; never typed text. Seeded when the edit box opens.
 */
function EditItemChips() {
  const meta = useMeta();
  const messageId = useAuiState((s) => s.message.id);
  const session = useChatSession();
  const key = editSkillKey(messageId);
  const sent = meta?.kind === "user" ? meta.references : undefined;
  useEffect(() => {
    if (sent !== undefined) session.appItems.add(key, itemsOfReferences(sent));
    return () => session.appItems.clear(key);
  }, [session, key, sent]);
  return <AppItemChips draft={key} />;
}

export function EditComposer() {
  // One per pane and per test chat (KOBE-982): the label names only its own box.
  const inputId = usePaneDomId("kaiju-edit-message");
  return (
    <div className="flex flex-col px-2">
      <ComposerPrimitive.Root className="border-foreground/10 focus-within:border-foreground/25 bg-muted/30 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-2xl border transition-[border-color]">
        <EditSkillChip />
        <EditItemChips />
        <label className="sr-only" htmlFor={inputId}>
          Edit your message
        </label>
        <ComposerPrimitive.Input
          id={inputId}
          autoFocus
          className="text-foreground min-h-14 w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1 text-base outline-none focus-visible:shadow-none"
        />
        <div className="mx-2.5 mb-2.5 flex flex-wrap items-center gap-1.5 self-end">
          <span className="text-muted-foreground me-auto text-xs">
            Sending starts a new version from here.
          </span>
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              Send
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </div>
  );
}
