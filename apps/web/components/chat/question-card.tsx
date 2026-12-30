"use client";

import { MessageCircleQuestionIcon } from "lucide-react";
import {
  useContext,
  useEffect,
  useId,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  ASK_USER_OTHER_MAX,
  ASK_USER_TEXT_MAX,
  type AskAnswers,
  type AskQuestion,
} from "@kaiju/protocol";
import type { ApiError } from "../../lib/api/client";
import type { ChatApi } from "../../lib/chat/api";
import {
  answersOf,
  answerText,
  countdownAnnouncement,
  draftOf,
  draftProblem,
  lateAnsweredText,
  minutesLeft,
  multiRange,
  outcomeText,
  questionsOfArgs,
  questionState,
  readyToSend,
  yesNoLabels,
  type Drafts,
  type QuestionDraft,
  type QuestionState,
  type ToolQuestion,
} from "../../lib/chat/agent-question";
import { lateAnswersOf, lateAnswersMessage } from "../../lib/chat/late-answers";
import type { ToolActivity } from "../../lib/chat/live";
import { isThreadRunning } from "../../lib/chat/thread-state";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
import { toneClass } from "../ui/status";
import { ChoiceGroup, noEnterSubmit, type ChoiceOption } from "./elicitation-form";
import { ChatSessionContext, useKaijuExtras } from "./kaiju-runtime";
import chat from "./chat.module.css";
import styles from "./elicitation.module.css";

type Api = Pick<ChatApi, "answerAgentQuestion">;

/** Answers after which the question can no longer be answered (the card stops asking). */
const CLOSED_CODES = new Set(["already_answered", "expired", "run_not_active", "not_found"]);

/** The card's minute clock while it waits (the countdown never needs the 100 ms tick). */
function useMinuteClock(active: boolean, now: () => number): number {
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (!active) return;
    setTime(now());
    const timer = setInterval(() => setTime(now()), 15_000);
    return () => clearInterval(timer);
  }, [active, now]);
  return time;
}

function Legend({ q }: { readonly q: AskQuestion }) {
  return (
    <>
      {visible(q.prompt)}
      <span className={cn(chat.hint, "font-normal")}>
        {q.required ? " (required)" : " (optional)"}
      </span>
    </>
  );
}

function helpOf(q: AskQuestion): ReactNode {
  const range = multiRange(q);
  const parts = [q.hint === undefined ? undefined : visible(q.hint), range].filter(
    (p): p is string => p !== undefined,
  );
  return parts.length === 0 ? undefined : parts.join(" · ");
}

interface FieldProps {
  readonly id: string;
  readonly q: AskQuestion;
  readonly draft: QuestionDraft;
  readonly disabled: boolean;
  onChange(draft: QuestionDraft): void;
}

function TextQuestion({ id, q, draft, disabled, onChange }: FieldProps) {
  const help = helpOf(q);
  const problem = draftProblem(q, draft);
  const describedBy =
    [
      help === undefined ? undefined : `${id}-help`,
      problem === undefined ? undefined : `${id}-error`,
    ]
      .filter((x) => x !== undefined)
      .join(" ") || undefined;
  const common = {
    id: `${id}-input`,
    className: styles.textAnswer,
    "aria-labelledby": `${id}-legend`,
    "aria-describedby": describedBy,
    "aria-required": q.required,
    value: draft.text,
    maxLength: q.max_length ?? ASK_USER_TEXT_MAX,
    placeholder: q.placeholder,
    disabled,
  };
  return (
    <fieldset className={styles.field}>
      <legend id={`${id}-legend`} className={styles.legend}>
        <Legend q={q} />
      </legend>
      {help !== undefined && (
        <span id={`${id}-help`} className={chat.hint}>
          {help}
        </span>
      )}
      {q.multiline === true ? (
        <textarea
          {...common}
          rows={3}
          onChange={(e) => onChange({ ...draft, text: e.target.value })}
        />
      ) : (
        <input
          {...common}
          type="text"
          onKeyDown={noEnterSubmit}
          onChange={(e) => onChange({ ...draft, text: e.target.value })}
        />
      )}
      {problem !== undefined && (
        <span id={`${id}-error`} className={chat.errorText}>
          {problem}
        </span>
      )}
    </fieldset>
  );
}

function choicesOf(q: AskQuestion): readonly ChoiceOption[] {
  if (q.kind === "yes_no") {
    const { yes, no } = yesNoLabels(q);
    return [
      { value: "yes", label: yes },
      { value: "no", label: no },
    ];
  }
  return q.options ?? [];
}

function QuestionField(props: FieldProps) {
  const { id, q, draft, disabled, onChange } = props;
  if (q.kind === "text") return <TextQuestion {...props} />;
  return (
    <ChoiceGroup
      id={id}
      legend={<Legend q={q} />}
      help={helpOf(q)}
      error={draftProblem(q, draft)}
      type={q.kind === "multi" ? "checkbox" : "radio"}
      options={choicesOf(q)}
      picked={draft.picked}
      disabled={disabled}
      onPick={(picked) => onChange({ ...draft, picked })}
      other={
        q.allow_other === true
          ? {
              on: draft.otherOn,
              text: draft.other,
              maxLength: ASK_USER_OTHER_MAX,
              label: `Other answer for ${visible(q.prompt)}`,
              onChange: (otherOn, other) => onChange({ ...draft, otherOn, other }),
            }
          : undefined
      }
    />
  );
}

/** Each question and its answer, in words ("You answered"). */
function AnswerList({
  questions,
  answers,
}: {
  readonly questions: readonly AskQuestion[];
  readonly answers: AskAnswers;
}) {
  return (
    <dl className={styles.answers} aria-label="Answers">
      {questions.map((q) => (
        <div key={q.id}>
          <dt>{visible(q.prompt)}</dt>
          <dd>{visible(answerText(q, answers[q.id]))}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A reader's view of a waiting card: the questions and their choices, no controls. */
function QuestionList({ questions }: { readonly questions: readonly AskQuestion[] }) {
  return (
    <ul className={styles.answers} aria-label="Questions">
      {questions.map((q) => {
        const choices = choicesOf(q).map((o) => o.label);
        if (q.allow_other === true) choices.push("Other");
        return (
          <li key={q.id}>
            <strong>{visible(q.prompt)}</strong>
            {choices.length > 0 && (
              <span className={chat.hint}> {visible(choices.join(" · "))}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type SetDrafts = Dispatch<SetStateAction<Drafts>>;

/** One group per question, the drafts kept by the card (they outlive a timeout, AU-E). */
function Fields({
  ids,
  questions,
  drafts,
  setDrafts,
  disabled,
}: {
  readonly ids: string;
  readonly questions: readonly AskQuestion[];
  readonly drafts: Drafts;
  readonly setDrafts: SetDrafts;
  readonly disabled: boolean;
}) {
  return (
    <div className={styles.fields}>
      {questions.map((q, i) => (
        <QuestionField
          key={q.id}
          id={`${ids}-q${i}`}
          q={q}
          draft={draftOf(drafts, q.id)}
          disabled={disabled}
          onChange={(d) => setDrafts((all) => ({ ...all, [q.id]: d }))}
        />
      ))}
    </div>
  );
}

interface AskProps {
  readonly ids: string;
  readonly questionId: string;
  readonly questions: readonly AskQuestion[];
  readonly expiresAt: number;
  readonly now: number;
  readonly api: Api | undefined;
  readonly drafts: Drafts;
  readonly setDrafts: SetDrafts;
}

type Sent =
  { readonly kind: "answered"; readonly answers: AskAnswers } | { readonly kind: "skipped" };

/** The live controls: one group per question, Send answers and Skip. */
function Ask({ ids, questionId, questions, expiresAt, now, api, drafts, setDrafts }: AskProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const ready = readyToSend(questions, drafts);
  const left = minutesLeft(expiresAt, now);

  const fail = (error: ApiError) => {
    setProblem(error.message);
    if (CLOSED_CODES.has(error.code)) setClosed(true);
  };
  const send = async (action: "answer" | "skip") => {
    if (!api || busy) return;
    const answers = action === "answer" ? answersOf(questions, drafts) : undefined;
    setBusy(true);
    setProblem(null);
    const res = await api.answerAgentQuestion(questionId, {
      action,
      ...(answers === undefined ? {} : { answers }),
    });
    setBusy(false);
    if (res.ok)
      setSent(answers === undefined ? { kind: "skipped" } : { kind: "answered", answers });
    else fail(res.error);
  };

  if (sent !== null) {
    return (
      <>
        <p className={chat.notice} role="status">
          {sent.kind === "answered" ? "You answered." : outcomeText({ kind: "skipped" }, false, "")}
        </p>
        {sent.kind === "answered" && <AnswerList questions={questions} answers={sent.answers} />}
      </>
    );
  }
  const disabled = busy || closed || !api;
  return (
    <div>
      <Fields
        ids={ids}
        questions={questions}
        drafts={drafts}
        setDrafts={setDrafts}
        disabled={disabled}
      />
      {problem !== null && (
        <p className={chat.errorText} role="alert">
          {problem}
        </p>
      )}
      {!closed && (
        <div className={styles.actions}>
          <button
            type="button"
            onClick={() => void send("answer")}
            disabled={disabled || !ready}
            aria-describedby={ready ? undefined : `${ids}-not-ready`}
          >
            Send answers
          </button>
          <button type="button" onClick={() => void send("skip")} disabled={disabled}>
            Skip
          </button>
          {!ready && (
            <span id={`${ids}-not-ready`} className={chat.hint}>
              Answer the required questions to send.
            </span>
          )}
          <span className={chat.hint}>Skip lets the agent decide.</span>
        </div>
      )}
      <span className="sr-only" role="status">
        {countdownAnnouncement(left) ?? ""}
      </span>
    </div>
  );
}

/** Sends the answers as the member's next message (AU-E); false when it was not sent. */
type AnswerAnyway = (answers: AskAnswers) => Promise<boolean>;

/**
 * A timed-out card's **Answer anyway** (KOBE-1172, AU-3): opens the questions again (the drafts
 * the member left are kept) and sends the answers as their next message, which the agent reads
 * as the §4 answered shape. The card then shows the answers by label.
 */
function LateAnswer({
  ids,
  questions,
  drafts,
  setDrafts,
  answerAnyway,
  onSent,
}: {
  readonly ids: string;
  readonly questions: readonly AskQuestion[];
  readonly drafts: Drafts;
  readonly setDrafts: SetDrafts;
  readonly answerAnyway: AnswerAnyway;
  onSent(answers: AskAnswers): void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = readyToSend(questions, drafts);

  const send = async () => {
    if (busy || !ready) return;
    const answers = answersOf(questions, drafts);
    setBusy(true);
    setProblem(null);
    const ok = await answerAnyway(answers);
    setBusy(false);
    if (ok) onSent(answers);
    else setProblem("Your answers were not sent. Try again.");
  };

  if (!open) {
    return (
      <div className={styles.actions}>
        <button type="button" onClick={() => setOpen(true)}>
          Answer anyway
        </button>
        <span className={chat.hint}>Your answers go to the agent as your next message.</span>
      </div>
    );
  }
  return (
    <div>
      <Fields
        ids={ids}
        questions={questions}
        drafts={drafts}
        setDrafts={setDrafts}
        disabled={busy}
      />
      {problem !== null && (
        <p className={chat.errorText} role="alert">
          {problem}
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          onClick={() => void send()}
          disabled={busy || !ready}
          aria-describedby={ready ? undefined : `${ids}-late-not-ready`}
        >
          Send as a message
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
        {!ready && (
          <span id={`${ids}-late-not-ready`} className={chat.hint}>
            Answer the required questions to send.
          </span>
        )}
      </div>
    </div>
  );
}

export interface QuestionCardProps {
  /** The `ask_user` call's input (the questions after a reload, a fork or a copy). */
  readonly args: unknown;
  /** The call's result in the entries, if it has one. */
  readonly result: unknown;
  readonly live: ToolQuestion | undefined;
  readonly api: Api | undefined;
  /** The viewer reads a thread shared with them: the run's member answers, not them. */
  readonly readOnly?: boolean;
  /** The run that asked has ended (or the call is from an earlier run, a fork or a copy). */
  readonly runEnded?: boolean;
  readonly agentName?: string | null | undefined;
  /** The run's member, named to a reader ("Waiting for Ann to answer"). */
  readonly ownerName?: string | null | undefined;
  readonly now?: () => number;
  /**
   * Sends answers to a timed-out card as the member's next message (KOBE-1172, AU-E); absent
   * where the viewer cannot send (a reader, a test without a thread): no Answer anyway then.
   */
  readonly answerAnyway?: AnswerAnyway | undefined;
  /** Answers the member already sent anyway, found in the thread's messages (after a reload). */
  readonly lateAnswers?: AskAnswers | undefined;
}

function stateTone(state: QuestionState): "attention" | "done" | "failed" {
  if (state.kind === "waiting" || state.kind === "loading") return "attention";
  return state.kind === "answered" || state.kind === "replied" ? "done" : "failed";
}

const defaultNow = () => Date.now();

/**
 * The agent's questions as an answer card (KOBE-1171, spec docs/specs/ask-user.md §3): "_Agent_
 * asks you" with the time left, one `fieldset` per question (radio buttons, checkboxes, yes/no, a
 * text box, an optional Other), **Send answers** once every required question has an answer and
 * **Skip**. Answered, skipped, timed out, ended, not shown and replied cards say so, live and
 * after a reload. A reader (a shared thread) sees the questions and the answers, never controls.
 * Only labels, descriptions and the member's own text show: never question ids or option values.
 * The card never takes focus (AU-14): the composer's shortcut jumps to it.
 */
export function QuestionCard({
  args,
  result,
  live,
  api,
  readOnly = false,
  runEnded = false,
  agentName,
  ownerName,
  now = defaultNow,
  answerAnyway,
  lateAnswers,
}: QuestionCardProps) {
  const ids = useId();
  const [drafts, setDrafts] = useState<Drafts>({});
  const [sentLate, setSentLate] = useState<AskAnswers | undefined>(undefined);
  const waitingNow = live?.requested !== undefined && live.resolved === undefined;
  const time = useMinuteClock(waitingNow && !runEnded, now);
  const state = questionState({ live, result, runEnded, now: time });
  const fromArgs = questionsOfArgs(args);
  const questions = live?.requested?.questions ?? fromArgs?.questions ?? [];
  const title = live?.requested?.title ?? fromArgs?.title;
  const agent = agentName ?? "The agent";
  const owner = ownerName ?? "the conversation's owner";
  const waiting = state.kind === "waiting";
  const questionId = live?.requested?.question_id;
  const late = lateAnswers ?? sentLate;

  let body: ReactNode;
  if (state.kind === "loading") {
    body = <p className={chat.hint}>Loading the questions…</p>;
  } else if (waiting && readOnly) {
    body = (
      <>
        <QuestionList questions={questions} />
        <p className={chat.hint}>Waiting for {visible(owner)} to answer.</p>
      </>
    );
  } else if (waiting && questionId !== undefined) {
    body = (
      <Ask
        ids={ids}
        questionId={questionId}
        questions={questions}
        expiresAt={state.expiresAt}
        now={time}
        api={api}
        drafts={drafts}
        setDrafts={setDrafts}
      />
    );
  } else if (state.kind === "timed_out" && late !== undefined) {
    body = (
      <>
        <p className={chat.notice} role="note">
          {lateAnsweredText(readOnly, visible(owner))}
        </p>
        <AnswerList questions={questions} answers={late} />
      </>
    );
  } else {
    body = (
      <>
        <p className={state.kind === "answered" ? chat.notice : chat.denied} role="note">
          {outcomeText(state, readOnly, visible(owner))}
        </p>
        {state.kind === "answered" && <AnswerList questions={questions} answers={state.answers} />}
        {state.kind === "timed_out" &&
          !readOnly &&
          answerAnyway !== undefined &&
          questions.length > 0 && (
            <LateAnswer
              ids={ids}
              questions={questions}
              drafts={drafts}
              setDrafts={setDrafts}
              answerAnyway={answerAnyway}
              onSent={setSentLate}
            />
          )}
      </>
    );
  }
  return (
    <section
      className={`${chat.approval} kaiju-panel`}
      role="group"
      aria-labelledby={`${ids}-title`}
      tabIndex={-1}
      data-kaiju-question={waiting && !readOnly ? "waiting" : state.kind}
    >
      <p id={`${ids}-title`} className={chat.approvalTitle}>
        <MessageCircleQuestionIcon
          aria-hidden
          className={cn(chat.approvalIcon, toneClass(stateTone(state)))}
        />
        <strong>{visible(agent)}</strong> {readOnly ? "asks" : "asks you"}
        {waiting && (
          <span className={chat.hint}> · waits {minutesLeft(state.expiresAt, time)} min</span>
        )}
      </p>
      {title !== undefined && state.kind !== "not_shown" && (
        <p className={styles.message}>
          <strong>{visible(title)}</strong>
        </p>
      )}
      {body}
    </section>
  );
}

/** Where the slot reads the thread from (the tool card passes it; tests pass their own). */
export interface QuestionSlotProps {
  readonly toolCallId: string;
  readonly args: unknown;
  readonly result: unknown;
}

/**
 * The `ask_user` card in its tool call (the tool card's slot): live from the run's events, else
 * from the call and its result. A call the live run does not hold belongs to an earlier run (or a
 * fork, a copy): never answerable there.
 */
export function QuestionSlot({ toolCallId, args, result }: QuestionSlotProps) {
  const session = useContext(ChatSessionContext);
  const extras = useKaijuExtras();
  const state = extras?.state;
  const live = state?.live;
  const activity = live?.tools[toolCallId];
  const inLiveRun = activity !== undefined;
  const running = state !== undefined && isThreadRunning(state);
  const runEnded =
    live?.terminal !== undefined || (!inLiveRun && (!running || (live?.lastSeq ?? 0) > 0));
  const readOnly = state?.summary?.readOnly === true;
  const controller = extras?.controller ?? null;
  // AU-E: answers sent anyway are the member's next message, found again after a reload.
  const lateAnswers = lateAnswersOf(extras?.projection, toolCallId);
  const answerAnyway =
    readOnly || controller === null
      ? undefined
      : (answers: AskAnswers) => controller.send(lateAnswersMessage(toolCallId, answers));
  return (
    <QuestionCard
      args={args}
      result={result}
      live={activity?.question}
      api={session?.api}
      readOnly={readOnly}
      runEnded={runEnded}
      answerAnyway={answerAnyway}
      lateAnswers={lateAnswers}
      agentName={state?.summary?.agentName}
      ownerName={state?.summary?.ownerName}
    />
  );
}

/** The call's question still waits for the member (the tool card says "Waiting for your answer"). */
export function waitsForAnswer(tool: ToolActivity): boolean {
  const q = tool.question;
  return q?.requested !== undefined && q.resolved === undefined && tool.result === undefined;
}

/**
 * Brings the waiting question card into view and puts the focus on its first control (the
 * composer's shortcut and the steering panel's Show, AU-14); false when no card waits.
 */
export function focusWaitingQuestion(root: ParentNode = document): boolean {
  const card = root.querySelector<HTMLElement>('[data-kaiju-question="waiting"]');
  if (!card) return false;
  if (typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "nearest" });
  const first = card.querySelector<HTMLElement>(
    "input:not([disabled]), textarea:not([disabled]), button:not([disabled])",
  );
  (first ?? card).focus({ preventScroll: true });
  return true;
}
