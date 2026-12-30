/**
 * The agent's questions (KOBE-1171, AU-D; spec docs/specs/ask-user.md §3): the card's state from
 * the run's events or, after the run, from the `ask_user` call and its result; the member's
 * draft answers and the answers built from them; the words for every state. Pure; the card is
 * `components/chat/question-card.tsx`.
 *
 * The card never shows a question id or an option value: only prompts, labels and descriptions
 * (and the member's own text).
 */
import {
  askUserInputSchema,
  askUserResultSchema,
  checkAskAnswers,
  type AskAnswer,
  type AskAnswers,
  type AskDeclineReason,
  type AskQuestion,
  type AskRequestedPayload,
  type AskResolvedPayload,
  type AskUserResult,
} from "@kaiju/protocol";

/** What the stream said about one `ask_user` call: its card and how it ended. */
export interface ToolQuestion {
  readonly requested?: AskRequestedPayload | undefined;
  readonly resolved?: AskResolvedPayload | undefined;
}

/** The card's state (§3); `waiting` is the only one with controls. */
export type QuestionState =
  | { readonly kind: "waiting"; readonly expiresAt: number }
  | { readonly kind: "answered"; readonly answers: AskAnswers }
  | { readonly kind: "skipped" }
  | { readonly kind: "timed_out"; readonly minutes: number | undefined }
  | { readonly kind: "ended" }
  | { readonly kind: "not_shown"; readonly reason: AskDeclineReason | undefined }
  | { readonly kind: "replied" }
  /** The run is going but this tab has not read its events yet: no controls. */
  | { readonly kind: "loading" };

/** The questions of an `ask_user` call's input, defaults applied; undefined when they do not fit. */
export function questionsOfArgs(args: unknown): {
  readonly title?: string | undefined;
  readonly questions: readonly AskQuestion[];
} | null {
  const parsed = askUserInputSchema.safeParse(args);
  return parsed.success ? parsed.data : null;
}

/** The first balanced JSON object in `text` (strings respected), if any. */
function firstObject(text: string): string | undefined {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return undefined;
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The tool result the model got (`content`: compact JSON, then a sentence of guidance; or the
 * structured result itself); undefined when it is not one.
 */
export function parseAskResult(result: unknown): AskUserResult | undefined {
  let value: unknown = result;
  if (typeof result === "string") {
    value = tryJson(result.trim());
    if (value === undefined) {
      const object = firstObject(result);
      value = object === undefined ? undefined : tryJson(object);
    }
  }
  const parsed = askUserResultSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function minutesOf(waitedS: number | undefined): number | undefined {
  return waitedS === undefined ? undefined : Math.max(1, Math.round(waitedS / 60));
}

function fromResolved(resolved: AskResolvedPayload): QuestionState {
  switch (resolved.status) {
    case "answered":
      return { kind: "answered", answers: resolved.answers ?? {} };
    case "skipped":
      return { kind: "skipped" };
    case "timed_out":
      return { kind: "timed_out", minutes: minutesOf(resolved.waited_s) };
    case "declined":
      return { kind: "not_shown", reason: resolved.reason };
    case "replied":
      return { kind: "replied" };
    case "cancelled":
      return { kind: "ended" };
  }
}

function fromResult(result: AskUserResult): QuestionState {
  switch (result.status) {
    case "answered":
      return { kind: "answered", answers: result.answers };
    case "skipped":
      return { kind: "skipped" };
    case "timed_out":
      return { kind: "timed_out", minutes: minutesOf(result.waited_s) };
    case "declined":
      return { kind: "not_shown", reason: result.reason };
    case "replied":
      return { kind: "replied" };
  }
}

export interface StateInput {
  readonly live: ToolQuestion | undefined;
  /** The call's result as the entries hold it (string or structured), if it has one. */
  readonly result: unknown;
  /** The run that asked has ended (or this call belongs to an earlier run, a fork, a copy). */
  readonly runEnded: boolean;
  readonly now: number;
}

/**
 * The card's state, the first source that knows: the stream's `ask.resolved`, then the call's
 * result in the entries, then the stream's waiting card (timed out once past its time); a call
 * with neither whose run ended was cut short ("The run ended before you answered").
 */
export function questionState({ live, result, runEnded, now }: StateInput): QuestionState {
  if (live?.resolved !== undefined) return fromResolved(live.resolved);
  const parsed = result === undefined ? undefined : parseAskResult(result);
  if (parsed !== undefined) return fromResult(parsed);
  if (runEnded) return { kind: "ended" };
  const requested = live?.requested;
  if (requested === undefined) return { kind: "loading" };
  const expiresAt = Date.parse(requested.expires_at);
  if (Number.isFinite(expiresAt) && expiresAt <= now)
    return { kind: "timed_out", minutes: undefined };
  return { kind: "waiting", expiresAt };
}

// ----------------------------------------------------------------------------- the member's draft

/** One question's inputs as the member left them. */
export interface QuestionDraft {
  /** Chosen option values (`single`: at most one; `yes_no`: "yes" or "no"). */
  readonly picked: readonly string[];
  /** "Other" is chosen (its box is enabled). */
  readonly otherOn: boolean;
  readonly other: string;
  /** A `text` question's answer. */
  readonly text: string;
}

export type Drafts = Readonly<Record<string, QuestionDraft>>;

export const EMPTY_DRAFT: QuestionDraft = { picked: [], otherOn: false, other: "", text: "" };

export function draftOf(drafts: Drafts, id: string): QuestionDraft {
  return drafts[id] ?? EMPTY_DRAFT;
}

/** One question's answer; undefined while a required one has none. */
function answerOf(q: AskQuestion, d: QuestionDraft): AskAnswer | undefined {
  const other = d.otherOn && d.other.trim() !== "" ? d.other.trim() : undefined;
  const none: AskAnswer | undefined = q.required ? undefined : { skipped: true };
  switch (q.kind) {
    case "single": {
      if (d.otherOn) return other === undefined ? none : { other };
      const choice = d.picked[0];
      return choice === undefined ? none : { choice };
    }
    case "multi":
      if (d.picked.length === 0 && other === undefined) return q.required ? { choices: [] } : none;
      return other === undefined ? { choices: [...d.picked] } : { choices: [...d.picked], other };
    case "yes_no": {
      const v = d.picked[0];
      return v === undefined ? none : { value: v === "yes" };
    }
    case "text":
      return d.text.trim() === "" ? none : { text: d.text };
  }
}

/** The answers the drafts make (only questions that have one). */
export function answersOf(questions: readonly AskQuestion[], drafts: Drafts): AskAnswers {
  const out: Record<string, AskAnswer> = {};
  for (const q of questions) {
    const a = answerOf(q, draftOf(drafts, q.id));
    if (a !== undefined) out[q.id] = a;
  }
  return out;
}

/** What keeps one question from being sent, in words (undefined: nothing). */
export function draftProblem(q: AskQuestion, d: QuestionDraft): string | undefined {
  if (d.otherOn && d.other.trim() === "") return "Type your other answer, or untick Other.";
  if (q.kind === "multi") {
    const count = d.picked.length + (d.otherOn ? 1 : 0);
    if (q.max !== undefined && count > q.max) return `Choose at most ${q.max}.`;
    const min = Math.max(q.min ?? 0, q.required ? 1 : 0);
    if (count > 0 && count < min) return `Choose at least ${min}.`;
  }
  if (q.kind === "text" && d.text.length > (q.max_length ?? Number.POSITIVE_INFINITY)) {
    return `At most ${q.max_length} characters.`;
  }
  return undefined;
}

/** Send is enabled: every required question has an answer and every answer fits (§3, ac-2). */
export function readyToSend(questions: readonly AskQuestion[], drafts: Drafts): boolean {
  if (questions.some((q) => draftProblem(q, draftOf(drafts, q.id)) !== undefined)) return false;
  return checkAskAnswers(questions, answersOf(questions, drafts)).length === 0;
}

/** "choose up to 2", "choose 1 to 3", or nothing. */
export function multiRange(q: AskQuestion): string | undefined {
  if (q.kind !== "multi") return undefined;
  const min = q.min ?? 0;
  if (q.max === undefined) return min > 1 ? `choose at least ${min}` : undefined;
  if (min > 1) return min === q.max ? `choose ${min}` : `choose ${min} to ${q.max}`;
  return `choose up to ${q.max}`;
}

// ----------------------------------------------------------------------------- words

/** The labels of a `yes_no` question. */
export function yesNoLabels(q: AskQuestion): { readonly yes: string; readonly no: string } {
  return { yes: q.yes_label ?? "Yes", no: q.no_label ?? "No" };
}

function optionLabel(q: AskQuestion, value: string): string {
  return q.options?.find((o) => o.value === value)?.label ?? "An option that is no longer listed";
}

/**
 * One answer in words: option labels (never values), "Other: …", the yes/no label, the text, or
 * "No answer" for an optional question left empty.
 */
export function answerText(q: AskQuestion, a: AskAnswer | undefined): string {
  if (a === undefined || "skipped" in a) return "No answer";
  if ("value" in a) return a.value ? yesNoLabels(q).yes : yesNoLabels(q).no;
  if ("text" in a) return a.text.trim() === "" ? "No answer" : a.text;
  const parts: string[] = [];
  if ("choice" in a) parts.push(optionLabel(q, a.choice));
  if ("choices" in a) parts.push(...a.choices.map((v) => optionLabel(q, v)));
  if ("other" in a && a.other !== undefined) parts.push(`Other: ${a.other}`);
  return parts.length === 0 ? "No answer" : parts.join(", ");
}

const NOT_SHOWN: Readonly<Record<AskDeclineReason, string>> = {
  unattended: "nobody was there to answer (a scheduled or test run), so the agent decided itself.",
  limit: "the agent asked too many questions in this run, so it went on without asking.",
  secret_question:
    "they looked like a request for a password, token or key. Never give those in a conversation.",
  busy: "another of this run's questions was still waiting.",
  disabled: "asking you questions is turned off here.",
};

export function notShownText(reason: AskDeclineReason | undefined): string {
  const why = reason === undefined ? "the agent went on without them." : NOT_SHOWN[reason];
  return `Kaiju did not show these questions: ${why}`;
}

/** What a finished card says (`reader`: the viewer is not the run's member; `who`: their name). */
export function outcomeText(state: QuestionState, reader: boolean, who: string): string {
  switch (state.kind) {
    case "answered":
      return reader ? `${who} answered.` : "You answered.";
    case "skipped":
      return reader
        ? `${who} skipped these questions; the agent decided itself.`
        : "You skipped these questions; the agent decided itself.";
    case "timed_out":
      return state.minutes === undefined
        ? "No answer within the time limit; the agent went on without it."
        : `No answer within ${state.minutes} ${state.minutes === 1 ? "minute" : "minutes"}; the agent went on without it.`;
    case "ended":
      return reader
        ? "The run ended before the questions were answered."
        : "The run ended before you answered.";
    case "not_shown":
      return notShownText(state.reason);
    case "replied":
      return reader
        ? `${who} replied in the conversation instead.`
        : "You replied in the conversation.";
    case "waiting":
    case "loading":
      return "";
  }
}

/** A timed-out card whose answers the member sent anyway, as a message (KOBE-1172, AU-E). */
export function lateAnsweredText(reader: boolean, who: string): string {
  return reader
    ? `${who} answered after the time limit, in a message to the agent.`
    : "You answered after the time limit; your answers went to the agent as a message.";
}

/** Whole minutes left (at least 1 while waiting). */
export function minutesLeft(expiresAt: number, now: number): number {
  return Math.max(1, Math.ceil((expiresAt - now) / 60_000));
}

/** The countdown is announced only at these minutes left (§10), never every minute. */
export function countdownAnnouncement(left: number): string | undefined {
  if (left === 5) return "5 minutes left to answer the agent's questions.";
  if (left === 1) return "1 minute left to answer the agent's questions.";
  return undefined;
}

/** The live region's words when a card appears (AU-14). */
export function askedAnnouncement(count: number): string {
  return count === 1
    ? "The agent asked you a question."
    : `The agent asked you ${count} questions.`;
}

/** The newest question of the live run still waiting for the member, if any. */
export function waitingQuestion(
  tools: Readonly<Record<string, { readonly question?: ToolQuestion | undefined }>> | undefined,
  now: number,
): AskRequestedPayload | undefined {
  let found: AskRequestedPayload | undefined;
  for (const tool of Object.values(tools ?? {})) {
    const q = tool.question;
    if (q?.requested === undefined || q.resolved !== undefined) continue;
    if (Date.parse(q.requested.expires_at) <= now) continue;
    found = q.requested;
  }
  return found;
}
