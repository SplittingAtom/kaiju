import { describe, expect, it } from "vitest";
import { askQuestionSchema, type AskQuestion, type AskResolvedPayload } from "@kaiju/protocol";
import {
  answerText,
  answersOf,
  askedAnnouncement,
  countdownAnnouncement,
  draftProblem,
  EMPTY_DRAFT,
  minutesLeft,
  multiRange,
  notShownText,
  outcomeText,
  parseAskResult,
  questionState,
  questionsOfArgs,
  readyToSend,
  waitingQuestion,
} from "./agent-question";

/** The agent's questions (KOBE-1171, AU-D): state, drafts, answers and words. */

const QID = "00000000-0000-4000-8000-000000001171";

const q = (raw: Record<string, unknown>): AskQuestion => askQuestionSchema.parse(raw);

const region = q({
  id: "region",
  prompt: "Which region?",
  kind: "single",
  allow_other: true,
  options: [
    { value: "eu", label: "EU", description: "Frankfurt" },
    { value: "us", label: "US" },
  ],
});
const tables = q({
  id: "tables",
  prompt: "Which tables?",
  kind: "multi",
  allow_other: true,
  max: 2,
  options: [
    { value: "a", label: "Orders" },
    { value: "b", label: "Customers" },
    { value: "c", label: "Refunds" },
  ],
});
const confirm = q({ id: "confirm", prompt: "Overwrite?", kind: "yes_no", yes_label: "Overwrite" });
const note = q({ id: "note", prompt: "Anything else?", kind: "text", required: false });

const requested = (expires: number) => ({
  question_id: QID,
  tool_call_id: "tc1",
  questions: [region],
  expires_at: new Date(expires).toISOString(),
});

const resolved = (p: Partial<AskResolvedPayload>): AskResolvedPayload =>
  ({
    question_id: QID,
    tool_call_id: "tc1",
    status: "skipped",
    by: "member",
    ...p,
  }) as AskResolvedPayload;

describe("questionState", () => {
  const now = 1_000_000;
  it("waits while the stream's card is open and before its time", () => {
    expect(
      questionState({
        live: { requested: requested(now + 60_000) },
        result: undefined,
        runEnded: false,
        now,
      }),
    ).toEqual({ kind: "waiting", expiresAt: now + 60_000 });
  });
  it("times out once past expires_at", () => {
    expect(
      questionState({
        live: { requested: requested(now - 1) },
        result: undefined,
        runEnded: false,
        now,
      }).kind,
    ).toBe("timed_out");
  });
  it("follows ask.resolved first", () => {
    const live = {
      requested: requested(now + 1),
      resolved: resolved({ status: "answered", answers: { region: { choice: "eu" } } }),
    };
    expect(questionState({ live, result: undefined, runEnded: false, now })).toEqual({
      kind: "answered",
      answers: { region: { choice: "eu" } },
    });
    for (const [status, kind] of [
      ["skipped", "skipped"],
      ["replied", "replied"],
    ] as const) {
      expect(
        questionState({
          live: { resolved: resolved({ status }) },
          result: undefined,
          runEnded: true,
          now,
        }).kind,
      ).toBe(kind);
    }
    expect(
      questionState({
        live: { resolved: resolved({ status: "timed_out", by: "timeout", waited_s: 1800 }) },
        result: undefined,
        runEnded: false,
        now,
      }),
    ).toEqual({ kind: "timed_out", minutes: 30 });
    expect(
      questionState({
        live: { resolved: resolved({ status: "cancelled", by: "run_ended" }) },
        result: undefined,
        runEnded: false,
        now,
      }).kind,
    ).toBe("ended");
    expect(
      questionState({
        live: { resolved: resolved({ status: "declined", by: "kaiju", reason: "unattended" }) },
        result: undefined,
        runEnded: false,
        now,
      }),
    ).toEqual({ kind: "not_shown", reason: "unattended" });
  });
  it("after a reload reads the call's result in the entries", () => {
    const text = '{"status":"answered","answers":{"region":{"other":"APAC"}}}\nUse these answers.';
    expect(questionState({ live: undefined, result: text, runEnded: true, now })).toEqual({
      kind: "answered",
      answers: { region: { other: "APAC" } },
    });
    expect(
      questionState({ live: undefined, result: { status: "skipped" }, runEnded: true, now }).kind,
    ).toBe("skipped");
  });
  it("a call without a result in an ended run was cut short; a running one loads", () => {
    expect(questionState({ live: undefined, result: undefined, runEnded: true, now }).kind).toBe(
      "ended",
    );
    expect(questionState({ live: undefined, result: undefined, runEnded: false, now }).kind).toBe(
      "loading",
    );
  });
});

describe("parseAskResult", () => {
  it("reads JSON then guidance, braces inside strings included", () => {
    const text = 'Result: {"status":"replied","text":"use {x}"} Decide yourself.';
    expect(parseAskResult(text)).toEqual({ status: "replied", text: "use {x}" });
  });
  it("refuses what is not a result", () => {
    expect(parseAskResult("no json here")).toBeUndefined();
    expect(parseAskResult('{"status":"maybe"}')).toBeUndefined();
  });
});

describe("questionsOfArgs", () => {
  it("applies defaults and refuses a broken input", () => {
    const parsed = questionsOfArgs({ questions: [{ id: "x", prompt: "P", kind: "text" }] });
    expect(parsed?.questions[0]?.required).toBe(true);
    expect(questionsOfArgs({ questions: [] })).toBeNull();
  });
});

describe("drafts and answers", () => {
  const all = [region, tables, confirm, note];
  it("Send stays disabled until every required question is answered", () => {
    expect(readyToSend(all, {})).toBe(false);
    const drafts = {
      region: { ...EMPTY_DRAFT, picked: ["eu"] },
      tables: { ...EMPTY_DRAFT, picked: ["a"] },
      confirm: { ...EMPTY_DRAFT, picked: ["yes"] },
    };
    expect(readyToSend(all, drafts)).toBe(true);
    expect(answersOf(all, drafts)).toEqual({
      region: { choice: "eu" },
      tables: { choices: ["a"] },
      confirm: { value: true },
      note: { skipped: true },
    });
  });
  it("Other needs its text, and counts toward max", () => {
    const empty = { region: { ...EMPTY_DRAFT, otherOn: true } };
    expect(readyToSend([region], empty)).toBe(false);
    expect(draftProblem(region, empty.region)).toMatch(/other answer/);
    const typed = { region: { ...EMPTY_DRAFT, otherOn: true, other: " APAC " } };
    expect(answersOf([region], typed)).toEqual({ region: { other: "APAC" } });
    const three = { ...EMPTY_DRAFT, picked: ["a", "b"], otherOn: true, other: "x" };
    expect(draftProblem(tables, three)).toBe("Choose at most 2.");
    expect(readyToSend([tables], { tables: three })).toBe(false);
  });
  it("a text answer over max_length is refused", () => {
    const short = q({ id: "s", prompt: "Name", kind: "text", max_length: 3 });
    expect(draftProblem(short, { ...EMPTY_DRAFT, text: "abcd" })).toBe("At most 3 characters.");
  });
  it("says the multi range", () => {
    expect(multiRange(tables)).toBe("choose up to 2");
    expect(multiRange(q({ ...tables, min: 2, max: 3 }))).toBe("choose 2 to 3");
    expect(multiRange(region)).toBeUndefined();
  });
});

describe("words", () => {
  it("answers in labels, never values or ids", () => {
    expect(answerText(region, { choice: "eu" })).toBe("EU");
    expect(answerText(tables, { choices: ["a", "c"], other: "Tax" })).toBe(
      "Orders, Refunds, Other: Tax",
    );
    expect(answerText(confirm, { value: true })).toBe("Overwrite");
    expect(answerText(confirm, { value: false })).toBe("No");
    expect(answerText(note, { skipped: true })).toBe("No answer");
    expect(answerText(region, { choice: "zz" })).not.toContain("zz");
  });
  it("says each finished state for the member and for a reader", () => {
    expect(outcomeText({ kind: "answered", answers: {} }, false, "Ann")).toBe("You answered.");
    expect(outcomeText({ kind: "answered", answers: {} }, true, "Ann")).toBe("Ann answered.");
    expect(outcomeText({ kind: "timed_out", minutes: 30 }, false, "Ann")).toBe(
      "No answer within 30 minutes; the agent went on without it.",
    );
    expect(outcomeText({ kind: "ended" }, false, "Ann")).toBe("The run ended before you answered.");
    expect(outcomeText({ kind: "replied" }, false, "Ann")).toBe("You replied in the conversation.");
    expect(outcomeText({ kind: "skipped" }, false, "Ann")).toMatch(/^You skipped/);
    expect(notShownText("secret_question")).toMatch(/^Kaiju did not show these questions: /);
  });
  it("counts down and announces only at 5 and 1 minutes", () => {
    expect(minutesLeft(60_000 * 28 + 1, 0)).toBe(29);
    expect(minutesLeft(0, 10)).toBe(1);
    expect(countdownAnnouncement(6)).toBeUndefined();
    expect(countdownAnnouncement(5)).toMatch(/5 minutes/);
    expect(countdownAnnouncement(1)).toMatch(/1 minute left/);
    expect(askedAnnouncement(2)).toBe("The agent asked you 2 questions.");
    expect(askedAnnouncement(1)).toBe("The agent asked you a question.");
  });
});

describe("waitingQuestion", () => {
  it("finds the open question of the live run", () => {
    const open = requested(5_000);
    expect(waitingQuestion({ a: {}, b: { question: { requested: open } } }, 0)).toBe(open);
    expect(
      waitingQuestion({ b: { question: { requested: open, resolved: resolved({}) } } }, 0),
    ).toBeUndefined();
    expect(waitingQuestion({ b: { question: { requested: open } } }, 6_000)).toBeUndefined();
  });
});
