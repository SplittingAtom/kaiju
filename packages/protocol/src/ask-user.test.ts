import { describe, expect, it } from "vitest";
import {
  AGENT_QUESTION_WAIT_DEFAULT_MINUTES,
  AGENT_QUESTION_WAIT_MAX_MINUTES,
  AGENT_QUESTION_WAIT_MIN_MINUTES,
  ASK_USER_OPTIONS_MAX,
  ASK_USER_PER_RUN_MAX,
  ASK_USER_QUESTIONS_MAX,
  ASK_USER_REQUEST_MAX_BYTES,
  ASK_USER_TEXT_MAX,
  ASK_USER_TOOL,
  ASK_USER_UNANSWERED_IN_A_ROW_MAX,
  BUILTIN_TOOLS,
  agentQuestionAnswerBodySchema,
  agentQuestionViewSchema,
  agentQuestionWaitMinutesSchema,
  askAnswersSchema,
  askCreateToolsRequestSchema,
  askPollToolsRequestSchema,
  askResolvedPayloadSchema,
  askToolsResponseSchema,
  askUserInputSchema,
  askUserResultSchema,
  checkAskAnswers,
  type AskUserInput,
} from "./index.js";
import {
  askCreateFrameSchema,
  askCreateResultFrameSchema,
  askPollFrameSchema,
  askPollResultFrameSchema,
} from "./sandbox-wire/index.js";
import { ASK_FRAME_EXAMPLES } from "./testing/index.js";

/** The §4 example of docs/specs/ask-user.md, one question of each kind. */
const example = {
  title: "Set up the report",
  questions: [
    {
      id: "region",
      prompt: "Which region?",
      hint: "Data is copied there",
      kind: "single",
      options: [
        { value: "eu", label: "EU", description: "Frankfurt" },
        { value: "us", label: "US" },
      ],
      allow_other: true,
      required: true,
    },
    {
      id: "tables",
      prompt: "Which tables?",
      kind: "multi",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
        { value: "c", label: "C" },
      ],
      allow_other: true,
      min: 1,
      max: 3, // "Other" counts as one of the choices
    },
    { id: "confirm", prompt: "Overwrite the old report?", kind: "yes_no" },
    { id: "note", prompt: "Anything else?", kind: "text", multiline: true, max_length: 500 },
  ],
} as const;

const parse = (value: unknown) => askUserInputSchema.safeParse(value);
const withQuestion = (q: Record<string, unknown>) => ({ questions: [q] });
const single = {
  id: "region",
  prompt: "Which region?",
  kind: "single",
  options: [
    { value: "eu", label: "EU" },
    { value: "us", label: "US" },
  ],
};

describe("ask_user input (§4)", () => {
  it("accepts the spec example and defaults required to true", () => {
    const parsed = parse(example);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.questions.map((q) => q.required)).toEqual([true, true, true, true]);
  });

  it("accepts a yes/no question with renamed labels and an optional text question", () => {
    const yesNo = { id: "go", prompt: "Go?", kind: "yes_no", yes_label: "Ship", no_label: "Wait" };
    expect(parse(withQuestion(yesNo)).success).toBe(true);
    const text = { id: "t", prompt: "Note", kind: "text", required: false, placeholder: "…" };
    expect(parse(withQuestion(text)).success).toBe(true);
  });

  it("rejects no questions and more than four (AU-7)", () => {
    expect(parse({ questions: [] }).success).toBe(false);
    const five = Array.from({ length: ASK_USER_QUESTIONS_MAX + 1 }, (_, i) => ({
      ...single,
      id: `q${i}`,
    }));
    expect(parse({ questions: five }).success).toBe(false);
    expect(parse({ questions: five.slice(0, ASK_USER_QUESTIONS_MAX) }).success).toBe(true);
  });

  it("rejects fewer than two and more than eight options (AU-7)", () => {
    expect(parse(withQuestion({ ...single, options: [single.options[0]] })).success).toBe(false);
    const nine = Array.from({ length: ASK_USER_OPTIONS_MAX + 1 }, (_, i) => ({
      value: `v${i}`,
      label: `V${i}`,
    }));
    expect(parse(withQuestion({ ...single, options: nine })).success).toBe(false);
    expect(
      parse(withQuestion({ ...single, options: nine.slice(0, ASK_USER_OPTIONS_MAX) })).success,
    ).toBe(true);
    expect(parse(withQuestion({ ...single, kind: "multi", options: undefined })).success).toBe(
      false,
    );
  });

  it("rejects over-long title, prompt, hint and option texts", () => {
    expect(parse({ ...example, title: "x".repeat(81) }).success).toBe(false);
    expect(parse(withQuestion({ ...single, prompt: "x".repeat(301) })).success).toBe(false);
    expect(parse(withQuestion({ ...single, prompt: "" })).success).toBe(false);
    expect(parse(withQuestion({ ...single, hint: "x".repeat(201) })).success).toBe(false);
    const longLabel = [{ value: "eu", label: "x".repeat(101) }, single.options[1]];
    expect(parse(withQuestion({ ...single, options: longLabel })).success).toBe(false);
    const longDescription = [{ ...single.options[0], description: "x".repeat(201) }];
    expect(
      parse(withQuestion({ ...single, options: [...longDescription, single.options[1]] })).success,
    ).toBe(false);
  });

  it("rejects bad and duplicate question ids", () => {
    for (const id of ["Region", "1st", "a-b", "", "a".repeat(33)]) {
      expect(parse(withQuestion({ ...single, id })).success).toBe(false);
    }
    expect(parse(withQuestion({ ...single, id: "a".repeat(32) })).success).toBe(true);
    expect(parse({ questions: [single, single] }).success).toBe(false);
  });

  it("rejects duplicate option values", () => {
    const dup = [single.options[0], { value: "eu", label: "Europe" }];
    expect(parse(withQuestion({ ...single, options: dup })).success).toBe(false);
  });

  it("rejects allow_other, options and min/max where the kind has none", () => {
    const text = { id: "t", prompt: "Note", kind: "text" };
    expect(parse(withQuestion({ ...text, allow_other: true })).success).toBe(false);
    expect(parse(withQuestion({ ...text, options: single.options })).success).toBe(false);
    expect(parse(withQuestion({ ...text, min: 1 })).success).toBe(false);
    const yesNo = { id: "y", prompt: "Go?", kind: "yes_no" };
    expect(parse(withQuestion({ ...yesNo, allow_other: true })).success).toBe(false);
    expect(parse(withQuestion({ ...yesNo, options: single.options })).success).toBe(false);
    expect(parse(withQuestion({ ...single, min: 1 })).success).toBe(false);
    expect(parse(withQuestion({ ...single, multiline: true })).success).toBe(false);
    expect(parse(withQuestion({ ...single, yes_label: "Yes" })).success).toBe(false);
    expect(parse(withQuestion({ ...single, allow_other: true })).success).toBe(true);
  });

  it("rejects min above max, max above the option count and max below one", () => {
    const multi = { ...single, kind: "multi" };
    expect(parse(withQuestion({ ...multi, min: 2, max: 1 })).success).toBe(false);
    expect(parse(withQuestion({ ...multi, max: 3 })).success).toBe(false);
    expect(parse(withQuestion({ ...multi, max: 0 })).success).toBe(false);
    expect(parse(withQuestion({ ...multi, min: 3 })).success).toBe(false);
    expect(parse(withQuestion({ ...multi, min: 0, max: 2 })).success).toBe(true);
  });

  it("counts Other as one more option for min and max", () => {
    const multi = { ...single, kind: "multi" };
    expect(parse(withQuestion({ ...multi, allow_other: true, max: 3 })).success).toBe(true);
    expect(parse(withQuestion({ ...multi, allow_other: true, min: 3, max: 3 })).success).toBe(true);
    expect(parse(withQuestion({ ...multi, allow_other: true, max: 4 })).success).toBe(false);
    expect(parse(withQuestion({ ...multi, allow_other: true, min: 4 })).success).toBe(false);
    const all = askUserInputSchema.parse(
      withQuestion({ ...multi, allow_other: true, min: 3, max: 3 }),
    );
    expect(
      checkAskAnswers(all.questions, { region: { choices: ["eu", "us"], other: "apac" } }),
    ).toEqual([]);
  });

  it("rejects a text max_length above the cap", () => {
    const text = { id: "t", prompt: "Note", kind: "text" };
    expect(parse(withQuestion({ ...text, max_length: ASK_USER_TEXT_MAX + 1 })).success).toBe(false);
    expect(parse(withQuestion({ ...text, max_length: 0 })).success).toBe(false);
    expect(parse(withQuestion({ ...text, max_length: ASK_USER_TEXT_MAX })).success).toBe(true);
  });

  it("rejects unknown keys, unknown kinds and control characters", () => {
    expect(parse({ ...example, extra: 1 }).success).toBe(false);
    expect(parse(withQuestion({ ...single, kind: "rating" })).success).toBe(false);
    expect(parse(withQuestion({ ...single, prompt: "a\u0000b" })).success).toBe(false);
    expect(parse(withQuestion({ ...single, prompt: "line one\nline two" })).success).toBe(true);
  });

  it("rejects a request above 16 KiB", () => {
    const options = Array.from({ length: ASK_USER_OPTIONS_MAX }, (_, i) => ({
      value: `v${i}`.padEnd(64, "x"),
      label: "L".repeat(100),
      description: "D".repeat(200),
    }));
    const big = Array.from({ length: ASK_USER_QUESTIONS_MAX }, (_, i) => ({
      id: `q${i}`,
      prompt: "P".repeat(300),
      hint: "H".repeat(200),
      kind: "single",
      options: options.map((o) => ({ ...o, label: "\u00e9".repeat(100) })),
    }));
    expect(Buffer.byteLength(JSON.stringify({ questions: big }))).toBeGreaterThan(
      ASK_USER_REQUEST_MAX_BYTES,
    );
    expect(parse({ questions: big }).success).toBe(false);
  });
});

describe("ask_user answers", () => {
  const input = askUserInputSchema.parse(example) as AskUserInput;

  it("accepts the §4 answers shape", () => {
    const answers = {
      region: { choice: "eu" },
      tables: { choices: ["a", "b"], other: "c_v2" },
      confirm: { value: true },
      note: { text: "Thanks" },
    };
    expect(askAnswersSchema.safeParse(answers).success).toBe(true);
    expect(checkAskAnswers(input.questions, answers)).toEqual([]);
  });

  it("accepts Other alone on a single question and skipped optional questions", () => {
    const optional = askUserInputSchema.parse({
      questions: [
        { ...single, allow_other: true },
        { id: "note", prompt: "Note", kind: "text", required: false },
      ],
    });
    expect(
      checkAskAnswers(optional.questions, { region: { other: "apac" }, note: { skipped: true } }),
    ).toEqual([]);
  });

  it("reports missing, unknown, misfit and over-long answers", () => {
    const issues = checkAskAnswers(input.questions, {
      region: { choice: "mars" },
      tables: { choices: ["a", "b", "c"], other: "d" },
      confirm: { skipped: true },
      note: { text: "x".repeat(501) },
      extra: { text: "?" },
    });
    expect(issues.map((i) => i.question_id).sort()).toEqual([
      "confirm",
      "extra",
      "note",
      "region",
      "tables",
    ]);
    expect(checkAskAnswers(input.questions, {}).map((i) => i.code)).toEqual([
      "missing",
      "missing",
      "missing",
      "missing",
    ]);
  });

  it("refuses Other where the question does not allow it and a wrong answer kind", () => {
    const plain = askUserInputSchema.parse(withQuestion(single));
    expect(checkAskAnswers(plain.questions, { region: { other: "x" } })[0]?.code).toBe(
      "other_not_allowed",
    );
    expect(checkAskAnswers(plain.questions, { region: { value: true } })[0]?.code).toBe(
      "wrong_kind",
    );
    expect(checkAskAnswers(plain.questions, { region: { choices: ["eu"] } })[0]?.code).toBe(
      "wrong_kind",
    );
  });

  it("refuses duplicate choices and too few choices", () => {
    const multi = askUserInputSchema.parse(withQuestion({ ...single, kind: "multi", min: 2 }));
    expect(checkAskAnswers(multi.questions, { region: { choices: ["eu", "eu"] } })[0]?.code).toBe(
      "invalid_choice",
    );
    expect(checkAskAnswers(multi.questions, { region: { choices: ["eu"] } })[0]?.code).toBe(
      "too_few",
    );
  });

  it("caps Other at 200 characters and text at 2000", () => {
    expect(askAnswersSchema.safeParse({ a: { choice: "x", other: "o".repeat(201) } }).success).toBe(
      false,
    );
    expect(askAnswersSchema.safeParse({ a: { text: "t".repeat(2001) } }).success).toBe(false);
    expect(askAnswersSchema.safeParse({ a: { choice: "x", value: true } }).success).toBe(false);
  });
});

describe("ask_user result", () => {
  it("accepts every status of §4 and rejects unknown reasons", () => {
    for (const result of [
      { status: "answered", answers: { region: { choice: "eu" } } },
      { status: "skipped" },
      { status: "timed_out", waited_s: 1800 },
      { status: "declined", reason: "unattended" },
      { status: "declined", reason: "limit" },
      { status: "declined", reason: "secret_question" },
      { status: "declined", reason: "busy" },
      { status: "declined", reason: "disabled" },
      { status: "replied", text: "EU please" },
    ]) {
      expect(askUserResultSchema.safeParse(result).success, JSON.stringify(result)).toBe(true);
    }
    expect(askUserResultSchema.safeParse({ status: "declined", reason: "bored" }).success).toBe(
      false,
    );
    expect(askUserResultSchema.safeParse({ status: "cancelled" }).success).toBe(false);
  });
});

describe("ask.resolved", () => {
  const base = { question_id: "c24d5e6f-7081-4c93-a4b5-c6d7e8f90a1b", tool_call_id: "tc_1" };
  const user = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
  const ok = (p: Record<string, unknown>) =>
    askResolvedPayloadSchema.safeParse({ ...base, ...p }).success;

  it("pairs each status with who resolved it", () => {
    expect(ok({ status: "answered", by: "member", decided_by: user, answers: {} })).toBe(true);
    expect(ok({ status: "skipped", by: "member", decided_by: user })).toBe(true);
    expect(ok({ status: "replied", by: "member", decided_by: user })).toBe(true);
    expect(ok({ status: "timed_out", by: "timeout", waited_s: 1800 })).toBe(true);
    expect(ok({ status: "declined", by: "kaiju", reason: "busy" })).toBe(true);
    expect(ok({ status: "cancelled", by: "run_ended" })).toBe(true);
    expect(ok({ status: "answered", by: "kaiju", answers: {} })).toBe(false);
    expect(ok({ status: "timed_out", by: "member", decided_by: user })).toBe(false);
    expect(ok({ status: "cancelled", by: "timeout" })).toBe(false);
  });

  it("carries decided_by only for the member, a reason only when declined", () => {
    expect(ok({ status: "skipped", by: "member" })).toBe(false);
    expect(ok({ status: "cancelled", by: "run_ended", decided_by: user })).toBe(false);
    expect(ok({ status: "declined", by: "kaiju" })).toBe(false);
    expect(ok({ status: "timed_out", by: "timeout", reason: "limit" })).toBe(false);
    expect(ok({ status: "skipped", by: "member", decided_by: user, answers: {} })).toBe(false);
  });
});

describe("answer route body and view", () => {
  it("answers carry answers, skips carry none", () => {
    const body = { action: "answer", answers: { region: { choice: "eu" } } };
    expect(agentQuestionAnswerBodySchema.safeParse(body).success).toBe(true);
    expect(agentQuestionAnswerBodySchema.safeParse({ action: "skip" }).success).toBe(true);
    expect(agentQuestionAnswerBodySchema.safeParse({ action: "answer" }).success).toBe(false);
    expect(agentQuestionAnswerBodySchema.safeParse({ ...body, action: "skip" }).success).toBe(
      false,
    );
  });

  it("views a resolved question", () => {
    const view = {
      question_id: "c24d5e6f-7081-4c93-a4b5-c6d7e8f90a1b",
      status: "answered",
      by: "member",
      expires_at: "2026-12-30T10:30:00Z",
    };
    expect(agentQuestionViewSchema.safeParse(view).success).toBe(true);
  });
});

describe("kaiju-tools ops and frames", () => {
  it("parses the create and poll requests and their answers", () => {
    expect(
      askCreateToolsRequestSchema.safeParse({
        id: "r1",
        op: "ask.create",
        tool_call_id: "tc_1",
        tool: ASK_USER_TOOL,
        input: example,
      }).success,
    ).toBe(true);
    expect(
      askPollToolsRequestSchema.safeParse({
        id: "r2",
        op: "ask.poll",
        tool_call_id: "tc_1",
        question_id: "c24d5e6f-7081-4c93-a4b5-c6d7e8f90a1b",
      }).success,
    ).toBe(true);
    expect(
      askToolsResponseSchema.safeParse({
        id: "r1",
        ok: true,
        op: "ask_waiting",
        question_id: "c24d5e6f-7081-4c93-a4b5-c6d7e8f90a1b",
        expires_at: "2026-12-30T10:30:00Z",
      }).success,
    ).toBe(true);
    expect(
      askToolsResponseSchema.safeParse({
        id: "r1",
        ok: false,
        error: { code: "run_not_active", message: "The run ended." },
      }).success,
    ).toBe(true);
  });

  it("refuses a create whose input breaks the limits", () => {
    expect(
      askCreateToolsRequestSchema.safeParse({
        id: "r1",
        op: "ask.create",
        tool_call_id: "tc_1",
        tool: ASK_USER_TOOL,
        input: { questions: [] },
      }).success,
    ).toBe(false);
  });

  it("has a valid example of every frame", () => {
    expect(askCreateFrameSchema.safeParse(ASK_FRAME_EXAMPLES["ask.create"]).success).toBe(true);
    expect(askPollFrameSchema.safeParse(ASK_FRAME_EXAMPLES["ask.poll"]).success).toBe(true);
    for (const f of ASK_FRAME_EXAMPLES["ask.create_result"]) {
      expect(askCreateResultFrameSchema.safeParse(f).success, JSON.stringify(f)).toBe(true);
    }
    for (const f of ASK_FRAME_EXAMPLES["ask.poll_result"]) {
      expect(askPollResultFrameSchema.safeParse(f).success, JSON.stringify(f)).toBe(true);
    }
  });
});

describe("registry, setting and limits", () => {
  it("registers ask_user as a Kaiju read (AU-12)", () => {
    expect(BUILTIN_TOOLS[ASK_USER_TOOL]).toEqual({
      source: "kaiju",
      risk: "read",
      scope: "kaiju",
      open_world: false,
    });
  });

  it("bounds the Agent question wait 1..60, default 30 (AU-3)", () => {
    expect([
      AGENT_QUESTION_WAIT_MIN_MINUTES,
      AGENT_QUESTION_WAIT_DEFAULT_MINUTES,
      AGENT_QUESTION_WAIT_MAX_MINUTES,
    ]).toEqual([1, 30, 60]);
    expect(agentQuestionWaitMinutesSchema.safeParse(0).success).toBe(false);
    expect(agentQuestionWaitMinutesSchema.safeParse(61).success).toBe(false);
    expect(agentQuestionWaitMinutesSchema.safeParse(1.5).success).toBe(false);
    expect(agentQuestionWaitMinutesSchema.safeParse(60).success).toBe(true);
  });

  it("states the abuse limits of AU-8", () => {
    expect([ASK_USER_PER_RUN_MAX, ASK_USER_UNANSWERED_IN_A_ROW_MAX]).toEqual([25, 5]);
  });
});
