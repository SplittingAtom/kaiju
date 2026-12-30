import { z } from "zod";
import { idSchema, timestampSchema, utf8ByteLength, uuidSchema } from "./common.js";

/**
 * `ask_user` (KOBE-1167, docs/specs/ask-user.md; decisions AU-1..AU-16): the agent asks the run's
 * member one to four questions, the conversation shows them as an answer card, the run waits in
 * `waiting_approval`, and the answer comes back to the agent as structured data.
 *
 * Flow: kaiju-tools sends `ask.create` on fd 4; kaiju-sandbox-agent forwards it as the `ask.create`
 * frame; the server records an `agent_questions` row, appends `ask.requested` and answers with the
 * question's id (or a terminal result, e.g. `declined`). The tool then polls (`ask.poll`, held up to
 * {@link ASK_POLL_HOLD_MS} by the server) until a result, so a dropped wire or a server restart never
 * loses the question (AU-2). The member answers with `POST /v1/agent-questions/{id}`.
 *
 * The question text is written by the model: untrusted, plain text only, never markup or links.
 * Answers are untrusted member input: the tool result carries them as JSON, never spliced into
 * instructions. Audit records status and counts only, never prompts or answers (AU-13).
 */

export const ASK_USER_TOOL = "ask_user";
/** `hello.capabilities` entry of an agent that registers `ask_user` (AU-12). */
export const CAPABILITY_ASK_USER = "ask_user";

// ----------------------------------------------------------------------------- limits (§4, §9)

/** Questions per call (AU-7). */
export const ASK_USER_QUESTIONS_MIN = 1;
export const ASK_USER_QUESTIONS_MAX = 4;
/** Options per `single` / `multi` question (AU-7). */
export const ASK_USER_OPTIONS_MIN = 2;
export const ASK_USER_OPTIONS_MAX = 8;
export const ASK_USER_TITLE_MAX = 80;
export const ASK_USER_PROMPT_MAX = 300;
export const ASK_USER_HINT_MAX = 200;
export const ASK_USER_OPTION_VALUE_MAX = 64;
export const ASK_USER_OPTION_LABEL_MAX = 100;
export const ASK_USER_OPTION_DESCRIPTION_MAX = 200;
/** `yes_no` labels the agent may rename "Yes" and "No" to. */
export const ASK_USER_YES_NO_LABEL_MAX = 40;
export const ASK_USER_PLACEHOLDER_MAX = 100;
/** Longest `text` answer, and the largest `max_length` a question may set (its default). */
export const ASK_USER_TEXT_MAX = 2000;
/** Longest "Other" answer. */
export const ASK_USER_OTHER_MAX = 200;
/** Largest request (UTF-8 JSON of the tool input). */
export const ASK_USER_REQUEST_MAX_BYTES = 16 * 1024;
/** Longest member reply carried in a `replied` result (AU-4); the message itself is in the thread. */
export const ASK_USER_REPLY_TEXT_MAX = 8000;

/** AU-8: one pending question per run (a parallel call is declined `busy`). */
export const ASK_USER_PENDING_PER_RUN_MAX = 1;
/** AU-8: `ask_user` calls per run, then `declined` / `limit`. */
export const ASK_USER_PER_RUN_MAX = 25;
/** AU-8: calls in a row the member left unanswered, then `declined` / `limit`. */
export const ASK_USER_UNANSWERED_IN_A_ROW_MAX = 5;

/** AU-3: Site setting **Agent question wait** (System settings), minutes a question waits. */
export const AGENT_QUESTION_WAIT_DEFAULT_MINUTES = 30;
export const AGENT_QUESTION_WAIT_MIN_MINUTES = 1;
export const AGENT_QUESTION_WAIT_MAX_MINUTES = 60;
export const agentQuestionWaitMinutesSchema = z
  .number()
  .int()
  .min(AGENT_QUESTION_WAIT_MIN_MINUTES)
  .max(AGENT_QUESTION_WAIT_MAX_MINUTES);

/** AU-2: how long the server holds one `ask.poll` before answering `ask_waiting`. */
export const ASK_POLL_HOLD_MS = 25_000;
/** AU-2: the tool keeps polling (with backoff across wire drops) until `expires_at` plus this. */
export const ASK_POLL_GRACE_MS = 60_000;
/** A pending question no poll touched for this long is timed out by the sweep (as KOBE-1025). */
export const ASK_STRANDED_AFTER_MS = 2 * 60_000;

// ----------------------------------------------------------------------------- tool input (§4)

export const ASK_QUESTION_KINDS = ["single", "multi", "yes_no", "text"] as const;
export type AskQuestionKind = (typeof ASK_QUESTION_KINDS)[number];

export const ASK_QUESTION_ID_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

// eslint-disable-next-line no-control-regex
const NO_CONTROLS = /^[^\u0000-\u001f\u007f]*$/u;
// eslint-disable-next-line no-control-regex
const NO_CONTROLS_BUT_LINES = /^[^\u0000-\u0008\u000b-\u001f\u007f]*$/u;

/** One line of plain text: no control characters. */
const line = (max: number) => z.string().min(1).max(max).regex(NO_CONTROLS);
/** Plain text that may hold line breaks and tabs, nothing else below U+0020. */
const lines = (max: number) => z.string().min(1).max(max).regex(NO_CONTROLS_BUT_LINES);

export const askOptionSchema = z.strictObject({
  value: line(ASK_USER_OPTION_VALUE_MAX),
  label: line(ASK_USER_OPTION_LABEL_MAX),
  description: line(ASK_USER_OPTION_DESCRIPTION_MAX).optional(),
});
export type AskOption = z.infer<typeof askOptionSchema>;

const CHOICE_KINDS: readonly AskQuestionKind[] = ["single", "multi"];

/** Which optional fields each kind may carry; any other is refused (fast, model-readable). */
const KIND_FIELDS: Readonly<Record<AskQuestionKind, readonly string[]>> = {
  single: ["options", "allow_other"],
  multi: ["options", "allow_other", "min", "max"],
  yes_no: ["yes_label", "no_label"],
  text: ["multiline", "max_length", "placeholder"],
};
const KIND_SPECIFIC = [...new Set(Object.values(KIND_FIELDS).flat())];

export const askQuestionSchema = z
  .strictObject({
    id: z.string().regex(ASK_QUESTION_ID_PATTERN),
    prompt: lines(ASK_USER_PROMPT_MAX),
    hint: line(ASK_USER_HINT_MAX).optional(),
    kind: z.enum(ASK_QUESTION_KINDS),
    /** Default true; an optional question may be left empty (`{ skipped: true }`). */
    required: z.boolean().default(true),
    /** `single` / `multi`: 2..8 options with unique values. */
    options: z
      .array(askOptionSchema)
      .min(ASK_USER_OPTIONS_MIN)
      .max(ASK_USER_OPTIONS_MAX)
      .optional(),
    /** `single` / `multi`: a last "Other" option with a text box. */
    allow_other: z.boolean().optional(),
    /** `multi`: how many choices the member must and may make. */
    min: z
      .number()
      .int()
      .min(0)
      .max(ASK_USER_OPTIONS_MAX + 1)
      .optional(),
    max: z
      .number()
      .int()
      .min(1)
      .max(ASK_USER_OPTIONS_MAX + 1)
      .optional(),
    /** `yes_no`: the two labels, "Yes" and "No" when absent. */
    yes_label: line(ASK_USER_YES_NO_LABEL_MAX).optional(),
    no_label: line(ASK_USER_YES_NO_LABEL_MAX).optional(),
    /** `text`: a 3-line area instead of one line, the longest answer, and a placeholder. */
    multiline: z.boolean().optional(),
    max_length: z.number().int().min(1).max(ASK_USER_TEXT_MAX).optional(),
    placeholder: line(ASK_USER_PLACEHOLDER_MAX).optional(),
  })
  .superRefine((q, ctx) => {
    const allowed = KIND_FIELDS[q.kind];
    for (const field of KIND_SPECIFIC) {
      if (q[field as keyof typeof q] !== undefined && !allowed.includes(field)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `"${field}" is not allowed on a ${q.kind} question`,
        });
      }
    }
    if (!CHOICE_KINDS.includes(q.kind)) return;
    if (q.options === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: `a ${q.kind} question needs ${ASK_USER_OPTIONS_MIN} to ${ASK_USER_OPTIONS_MAX} options`,
      });
      return;
    }
    const values = q.options.map((o) => o.value);
    if (new Set(values).size !== values.length) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "option values must be unique" });
    }
    // "Other" counts as one more choice (checkAskAnswers counts it too).
    const choices = q.options.length + (q.allow_other === true ? 1 : 0);
    if (q.max !== undefined && q.max > choices) {
      ctx.addIssue({ code: "custom", path: ["max"], message: "max is above the option count" });
    }
    if (q.min !== undefined && q.min > (q.max ?? choices)) {
      ctx.addIssue({ code: "custom", path: ["min"], message: "min is above max" });
    }
  });
/** A question as stored and shown (after defaults). */
export type AskQuestion = z.infer<typeof askQuestionSchema>;

/** Model-facing input of `ask_user`; the extension checks it first, the server again (authority). */
export const askUserInputSchema = z
  .strictObject({
    /** Card header; "_Agent_ asks you" when absent. */
    title: line(ASK_USER_TITLE_MAX).optional(),
    questions: z.array(askQuestionSchema).min(ASK_USER_QUESTIONS_MIN).max(ASK_USER_QUESTIONS_MAX),
  })
  .superRefine((input, ctx) => {
    const ids = input.questions.map((q) => q.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", path: ["questions"], message: "question ids must be unique" });
    }
    if (utf8ByteLength(JSON.stringify(input)) > ASK_USER_REQUEST_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: `the request is larger than ${ASK_USER_REQUEST_MAX_BYTES / 1024} KiB`,
      });
    }
  });
export type AskUserInput = z.infer<typeof askUserInputSchema>;

export const askUserToolInputSchema = { [ASK_USER_TOOL]: askUserInputSchema } as const;

// ----------------------------------------------------------------------------- answers

/** One question's answer, by kind (§4): exactly one shape per kind. */
export const askAnswerSchema = z.union([
  /** `single`: the chosen value, or only the Other text. */
  z.strictObject({ choice: line(ASK_USER_OPTION_VALUE_MAX) }),
  z.strictObject({ other: line(ASK_USER_OTHER_MAX) }),
  /** `multi`: the chosen values, plus the Other text. */
  z.strictObject({
    choices: z.array(line(ASK_USER_OPTION_VALUE_MAX)).max(ASK_USER_OPTIONS_MAX),
    other: line(ASK_USER_OTHER_MAX).optional(),
  }),
  /** `yes_no`. */
  z.strictObject({ value: z.boolean() }),
  /** `text`. */
  z.strictObject({ text: z.string().max(ASK_USER_TEXT_MAX).regex(NO_CONTROLS_BUT_LINES) }),
  /** An optional question the member left empty. */
  z.strictObject({ skipped: z.literal(true) }),
]);
export type AskAnswer = z.infer<typeof askAnswerSchema>;

/** Answers keyed by question id. */
export const askAnswersSchema = z.record(
  z.string().regex(ASK_QUESTION_ID_PATTERN),
  askAnswerSchema,
);
export type AskAnswers = z.infer<typeof askAnswersSchema>;

export const ASK_ANSWER_ISSUE_CODES = [
  "missing",
  "unknown_question",
  "wrong_kind",
  "invalid_choice",
  "other_not_allowed",
  "too_few",
  "too_many",
  "too_long",
  "required",
] as const;
export type AskAnswerIssueCode = (typeof ASK_ANSWER_ISSUE_CODES)[number];
export interface AskAnswerIssue {
  readonly question_id: string;
  readonly code: AskAnswerIssueCode;
}

function choiceIssue(q: AskQuestion, values: readonly string[]): AskAnswerIssueCode | undefined {
  const known = new Set((q.options ?? []).map((o) => o.value));
  if (new Set(values).size !== values.length || values.some((v) => !known.has(v))) {
    return "invalid_choice";
  }
  return undefined;
}

function answerIssue(q: AskQuestion, a: AskAnswer): AskAnswerIssueCode | undefined {
  if ("skipped" in a) return q.required ? "required" : undefined;
  if ("other" in a && a.other !== undefined && q.allow_other !== true) return "other_not_allowed";
  switch (q.kind) {
    case "single":
      if ("choice" in a) return choiceIssue(q, [a.choice]);
      return "other" in a && !("choices" in a) ? undefined : "wrong_kind";
    case "multi": {
      if (!("choices" in a)) return "wrong_kind";
      const bad = choiceIssue(q, a.choices);
      if (bad) return bad;
      const count = a.choices.length + (a.other === undefined ? 0 : 1);
      if (count < Math.max(q.min ?? 0, q.required ? 1 : 0)) return "too_few";
      if (q.max !== undefined && count > q.max) return "too_many";
      return undefined;
    }
    case "yes_no":
      return "value" in a ? undefined : "wrong_kind";
    case "text":
      if (!("text" in a)) return "wrong_kind";
      if (a.text.length > (q.max_length ?? ASK_USER_TEXT_MAX)) return "too_long";
      return q.required && a.text.trim() === "" ? "required" : undefined;
  }
}

/**
 * Checks answers against their questions (server authority; the card uses it to enable Send):
 * every question answered once (an optional one may be `{ skipped: true }`), choices among the
 * options, Other only where allowed, multi counts within min/max, text within `max_length`.
 * Empty when they fit.
 */
export function checkAskAnswers(
  questions: readonly AskQuestion[],
  answers: Readonly<Record<string, AskAnswer>>,
): AskAnswerIssue[] {
  const issues: AskAnswerIssue[] = [];
  const byId = new Map(questions.map((q) => [q.id, q]));
  for (const id of Object.keys(answers)) {
    if (!byId.has(id)) issues.push({ question_id: id, code: "unknown_question" });
  }
  for (const q of questions) {
    const a = Object.hasOwn(answers, q.id) ? answers[q.id] : undefined;
    const code = a === undefined ? "missing" : answerIssue(q, a);
    if (code) issues.push({ question_id: q.id, code });
  }
  return issues;
}

// ----------------------------------------------------------------------------- tool result

/** Why Kaiju answered without showing the card (or before the member could answer). */
export const ASK_DECLINE_REASONS = [
  /** AU-6: a scheduled run, a skill eval or a scenario run: nobody is there to answer. */
  "unattended",
  /** AU-8: 25 calls in this run, or 5 in a row left unanswered. */
  "limit",
  /** AU-9: a prompt, hint or option looks like a question for a password, token or key. */
  "secret_question",
  /** AU-8: another question of this run is still waiting. */
  "busy",
  /** Turned off (a deny rule, or the feature is unavailable). */
  "disabled",
] as const;
export const askDeclineReasonSchema = z.enum(ASK_DECLINE_REASONS);
export type AskDeclineReason = z.infer<typeof askDeclineReasonSchema>;

/**
 * What the tool returns to the model (`details`; `content` is the same as compact JSON plus one
 * sentence of guidance). A stopped run gets no result: Pi aborts the call.
 */
export const askUserResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("answered"), answers: askAnswersSchema }),
  z.strictObject({ status: z.literal("skipped") }),
  z.strictObject({
    status: z.literal("timed_out"),
    waited_s: z.number().int().nonnegative(),
  }),
  z.strictObject({ status: z.literal("declined"), reason: askDeclineReasonSchema }),
  /** AU-4: the member typed a message instead; `truncated` when it was cut for the result. */
  z.strictObject({
    status: z.literal("replied"),
    text: z.string().max(ASK_USER_REPLY_TEXT_MAX),
    truncated: z.boolean().optional(),
  }),
]);
export type AskUserResult = z.infer<typeof askUserResultSchema>;

// ----------------------------------------------------------------------------- stored state

/**
 * `agent_questions.status`: pending until resolved, then how. `cancelled`: the run ended first
 * (Stop, failure, sandbox lost); the tool gets no result.
 */
export const AGENT_QUESTION_STATUSES = [
  "pending",
  "answered",
  "skipped",
  "timed_out",
  "declined",
  "replied",
  "cancelled",
] as const;
export const agentQuestionStatusSchema = z.enum(AGENT_QUESTION_STATUSES);
export type AgentQuestionStatus = z.infer<typeof agentQuestionStatusSchema>;

/** Who or what resolved it: the member, the time limit, the run ending, or Kaiju (declined). */
export const AGENT_QUESTION_ANSWERED_BY = ["member", "timeout", "run_ended", "kaiju"] as const;
export const agentQuestionAnsweredBySchema = z.enum(AGENT_QUESTION_ANSWERED_BY);
export type AgentQuestionAnsweredBy = z.infer<typeof agentQuestionAnsweredBySchema>;

/**
 * Who resolves each final status (the table's `agent_questions_resolved_by` check says the same):
 * the member answers, skips or replies; the time limit (or the stranded sweep) times out; Kaiju
 * declines; the run ending cancels.
 */
export const AGENT_QUESTION_RESOLVED_BY: Readonly<
  Record<Exclude<AgentQuestionStatus, "pending">, AgentQuestionAnsweredBy>
> = {
  answered: "member",
  skipped: "member",
  replied: "member",
  timed_out: "timeout",
  declined: "kaiju",
  cancelled: "run_ended",
};

// ----------------------------------------------------------------------------- events

/** `ask.requested`: the card (server-written only), shown until `expires_at`. */
export const askRequestedPayloadSchema = z.strictObject({
  question_id: uuidSchema,
  tool_call_id: idSchema,
  title: askUserInputSchema.shape.title,
  /** As the server checked them, defaults applied. */
  questions: z.array(askQuestionSchema).min(ASK_USER_QUESTIONS_MIN).max(ASK_USER_QUESTIONS_MAX),
  expires_at: timestampSchema,
});
export type AskRequestedPayload = z.infer<typeof askRequestedPayloadSchema>;

/**
 * `ask.resolved`: how a question ended, with the answers for the card (they are conversation
 * content, AU-1). Also written alone for a call Kaiju declined without a card ("Not shown").
 */
export const askResolvedPayloadSchema = z
  .strictObject({
    question_id: uuidSchema,
    tool_call_id: idSchema,
    status: agentQuestionStatusSchema.exclude(["pending"]),
    by: agentQuestionAnsweredBySchema,
    reason: askDeclineReasonSchema.optional(),
    /** The member who answered, skipped or replied (`by: "member"`). */
    decided_by: uuidSchema.optional(),
    /** `answered`: the member's answers. */
    answers: askAnswersSchema.optional(),
    /** `timed_out`: seconds the question waited. */
    waited_s: z.number().int().nonnegative().optional(),
  })
  .superRefine((p, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (AGENT_QUESTION_RESOLVED_BY[p.status] !== p.by) {
      issue("by", `a ${p.status} question is resolved by ${AGENT_QUESTION_RESOLVED_BY[p.status]}`);
    }
    if ((p.by === "member") !== (p.decided_by !== undefined)) {
      issue("decided_by", "decided_by comes with by member, and only with it");
    }
    if ((p.status === "declined") !== (p.reason !== undefined)) {
      issue("reason", "a reason comes with declined, and only with it");
    }
    if (p.answers !== undefined && p.status !== "answered") {
      issue("answers", "answers come only with answered");
    }
  });
export type AskResolvedPayload = z.infer<typeof askResolvedPayloadSchema>;

// ----------------------------------------------------------------------------- REST

/** `POST /v1/agent-questions/{id}` (`team.chat`, the run's member only; AU-10). */
export const agentQuestionAnswerBodySchema = z
  .strictObject({
    action: z.enum(["answer", "skip"]),
    answers: askAnswersSchema.optional(),
  })
  .refine((b) => (b.action === "answer") === (b.answers !== undefined), {
    message: "answers come with answer, and only with answer",
  });
export type AgentQuestionAnswerBody = z.infer<typeof agentQuestionAnswerBodySchema>;

/** A question as the answer route returns it (200, and the 409 body when already resolved). */
export const agentQuestionViewSchema = z.strictObject({
  question_id: uuidSchema,
  status: agentQuestionStatusSchema,
  by: agentQuestionAnsweredBySchema.optional(),
  expires_at: timestampSchema,
  answered_at: timestampSchema.optional(),
});
export type AgentQuestionView = z.infer<typeof agentQuestionViewSchema>;

// ----------------------------------------------------------------------------- kaiju-tools (fd 4)

/** Server answer codes; open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const ASK_ERROR_CODES = [
  "not_allowed",
  "invalid_request", // the input breaks §4 (the message says how)
  "not_found", // no such question of this run
  "run_not_active",
  "storage_failed",
] as const;
export const askErrorSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});

/** Still waiting: poll again (create's answer, and a poll the server held without a result). */
export const askWaitingFields = {
  ok: z.literal(true),
  op: z.literal("ask_waiting"),
  question_id: uuidSchema,
  expires_at: timestampSchema,
} as const;
/** Resolved: the result for the model (create's answer when Kaiju declined at once). */
export const askResultFields = {
  ok: z.literal(true),
  op: z.literal("ask_result"),
  question_id: uuidSchema,
  result: askUserResultSchema,
} as const;
export const askFailFields = { ok: z.literal(false), error: askErrorSchema } as const;

export const askCreateCallShape = {
  tool: z.literal(ASK_USER_TOOL),
  input: askUserInputSchema,
} as const;
export const askPollShape = { question_id: uuidSchema } as const;

/** kaiju-tools request (fd 4) of `ask_user`'s first step: show the card. */
export const askCreateToolsRequestSchema = z.strictObject({
  id: idSchema,
  op: z.literal("ask.create"),
  tool_call_id: idSchema,
  ...askCreateCallShape,
});
export type AskCreateToolsRequest = z.infer<typeof askCreateToolsRequestSchema>;

/** kaiju-tools request (fd 4): wait for the answer; repeated until a result. */
export const askPollToolsRequestSchema = z.strictObject({
  id: idSchema,
  op: z.literal("ask.poll"),
  tool_call_id: idSchema,
  ...askPollShape,
});
export type AskPollToolsRequest = z.infer<typeof askPollToolsRequestSchema>;

/**
 * Both ops' responses. The requests and the two ok shapes are in `kaijuToolsRequestSchema` /
 * `kaijuToolsResponseSchema` (artifacts.ts) since the sandbox agent's ticket (AU-C, KOBE-1170);
 * a failure there is the shared `artifactFailFields` (its codes include these).
 */
export const askToolsResponseSchema = z.union([
  z.strictObject({ id: idSchema, ...askWaitingFields }),
  z.strictObject({ id: idSchema, ...askResultFields }),
  z.strictObject({ id: idSchema, ...askFailFields }),
]);
export type AskToolsResponse = z.infer<typeof askToolsResponseSchema>;
