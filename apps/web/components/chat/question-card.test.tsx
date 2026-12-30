// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  askUserInputSchema,
  type AgentQuestionAnswerBody,
  type AskRequestedPayload,
  type AskResolvedPayload,
} from "@kaiju/protocol";
import type { ChatApi } from "../../lib/chat/api";
import type { ToolQuestion } from "../../lib/chat/agent-question";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { lateAnswersMessage, parseLateAnswers } from "../../lib/chat/late-answers";
import { SentLateAnswers } from "./messages";
import { QuestionCard } from "./question-card";

/**
 * The agent's question card (KOBE-1171, AU-D): every §3 state live and after a reload, Send only
 * once the required questions are answered, Other's box, Skip, a reader without controls, the
 * accessibility of §10, and never an id or an option value on the page.
 */
afterEach(cleanup);

const QID = "00000000-0000-4000-8000-000000001171";
const MEMBER = "00000000-0000-4000-8000-000000000001";

const INPUT = askUserInputSchema.parse({
  title: "Set up the report",
  questions: [
    {
      id: "region_code",
      prompt: "Which region?",
      hint: "Data is copied there",
      kind: "single",
      allow_other: true,
      options: [
        { value: "val_eu", label: "EU", description: "Frankfurt" },
        { value: "val_us", label: "US" },
      ],
    },
    {
      id: "table_ids",
      prompt: "Which tables?",
      kind: "multi",
      max: 2,
      options: [
        { value: "val_a", label: "Orders" },
        { value: "val_b", label: "Customers" },
        { value: "val_c", label: "Refunds" },
      ],
    },
    { id: "confirm_it", prompt: "Overwrite the old one?", kind: "yes_no" },
    { id: "note_text", prompt: "Anything else?", kind: "text", required: false },
  ],
});

function requested(overrides: Partial<AskRequestedPayload> = {}): AskRequestedPayload {
  return {
    question_id: QID,
    tool_call_id: "tc1",
    title: INPUT.title,
    questions: INPUT.questions,
    expires_at: new Date(Date.now() + 28 * 60_000).toISOString(),
    ...overrides,
  };
}

function resolved(p: Partial<AskResolvedPayload>): AskResolvedPayload {
  return {
    question_id: QID,
    tool_call_id: "tc1",
    status: "skipped",
    by: "member",
    ...p,
  } as AskResolvedPayload;
}

function fakeApi(result: Awaited<ReturnType<ChatApi["answerAgentQuestion"]>> = okView()) {
  const calls: { id: string; body: AgentQuestionAnswerBody }[] = [];
  const api = {
    answerAgentQuestion: vi.fn((id: string, body: AgentQuestionAnswerBody) => {
      calls.push({ id, body });
      return Promise.resolve(result);
    }),
  };
  return { api, calls };
}

function okView() {
  return {
    ok: true as const,
    status: 200,
    data: { question_id: QID, status: "answered" as const, expires_at: new Date().toISOString() },
  };
}

function renderCard(
  live: ToolQuestion | undefined,
  extra: Partial<Parameters<typeof QuestionCard>[0]> = {},
) {
  const { api, calls } = fakeApi();
  const view = render(
    <QuestionCard
      args={INPUT}
      result={undefined}
      live={live}
      api={api}
      agentName="Report builder"
      ownerName="Ann"
      {...extra}
    />,
  );
  return { ...view, api, calls };
}

/** No question id and no option value is ever on the page (text or accessible names). */
function expectNoIdsOrValues(container: HTMLElement) {
  const text = container.textContent ?? "";
  const labels = [...container.querySelectorAll("[aria-label]")]
    .map((el) => el.getAttribute("aria-label"))
    .join(" ");
  for (const secret of ["region_code", "table_ids", "confirm_it", "note_text", "val_"]) {
    expect(text).not.toContain(secret);
    expect(labels).not.toContain(secret);
  }
}

describe("QuestionCard: waiting", () => {
  it("shows each question as a fieldset with its prompt as legend, and the time left", () => {
    const { container } = renderCard({ requested: requested() });
    expect(screen.getByText("Report builder")).toBeTruthy();
    expect(container.textContent).toMatch(/waits 28 min/);
    expect(screen.getByText("Set up the report")).toBeTruthy();
    const groups = screen.getAllByRole("group").filter((g) => g.tagName === "FIELDSET");
    expect(groups).toHaveLength(4);
    expect(container.querySelectorAll("legend")).toHaveLength(4);
    expect(screen.getByRole("radio", { name: /EU/ })).toBeTruthy();
    expect(screen.getByText("Frankfurt")).toBeTruthy();
    expect(screen.getByText(/Data is copied there/)).toBeTruthy();
    expect(screen.getByText(/choose up to 2/)).toBeTruthy();
    expect(screen.getAllByText(/\(required\)/)).toHaveLength(3);
    expect(screen.getByText(/\(optional\)/)).toBeTruthy();
    expect(container.querySelector('[data-kaiju-question="waiting"]')).not.toBeNull();
    expectNoIdsOrValues(container);
  });

  it("enables Send only once every required question is answered, and posts the answers", async () => {
    const user = userEvent.setup();
    const { calls } = renderCard({ requested: requested() });
    const sendButton = () => screen.getByRole("button", { name: "Send answers" });
    expect(sendButton()).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("radio", { name: /EU/ }));
    await user.click(screen.getByRole("checkbox", { name: "Orders" }));
    expect(sendButton()).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("radio", { name: "Yes" }));
    expect(sendButton()).toHaveProperty("disabled", false);
    await user.click(sendButton());
    expect(calls).toEqual([
      {
        id: QID,
        body: {
          action: "answer",
          answers: {
            region_code: { choice: "val_eu" },
            table_ids: { choices: ["val_a"] },
            confirm_it: { value: true },
            note_text: { skipped: true },
          },
        },
      },
    ]);
    await waitFor(() => expect(screen.getByText("You answered.")).toBeTruthy());
    expect(screen.getByText("EU")).toBeTruthy();
  });

  it("Other enables and focuses its box; its text is the answer", async () => {
    const user = userEvent.setup();
    const { calls } = renderCard({
      requested: requested({ questions: [must(INPUT.questions[0])] }),
    });
    const box = screen.getByRole("textbox", { name: "Other answer for Which region?" });
    expect(box).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("radio", { name: "Other" }));
    expect(box).toHaveProperty("disabled", false);
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole("button", { name: "Send answers" })).toHaveProperty("disabled", true);
    await user.type(box, "APAC{Enter}");
    // Enter in a one-line box never sends the card.
    expect(calls).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Send answers" }));
    expect(calls[0]?.body).toEqual({
      action: "answer",
      answers: { region_code: { other: "APAC" } },
    });
  });

  it("says when too many are chosen, linked to the group", async () => {
    const user = userEvent.setup();
    renderCard({ requested: requested({ questions: [must(INPUT.questions[1])] }) });
    for (const name of ["Orders", "Customers", "Refunds"]) {
      await user.click(screen.getByRole("checkbox", { name }));
    }
    const error = screen.getByText("Choose at most 2.");
    const group = must(error.closest("fieldset"));
    expect(group.getAttribute("aria-describedby")).toContain(error.id);
    expect(screen.getByRole("button", { name: "Send answers" })).toHaveProperty("disabled", true);
  });

  it("Skip lets the agent decide", async () => {
    const user = userEvent.setup();
    const { calls } = renderCard({ requested: requested() });
    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(calls[0]?.body).toEqual({ action: "skip" });
    await waitFor(() => expect(screen.getByText(/^You skipped these questions/)).toBeTruthy());
  });

  it("a second tab's answer closes the card (409), and the stream's answered card follows", async () => {
    const user = userEvent.setup();
    const { api } = fakeApi();
    api.answerAgentQuestion.mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: "already_answered", message: "These questions were already answered." },
    } as never);
    const { rerender } = render(
      <QuestionCard args={INPUT} result={undefined} live={{ requested: requested() }} api={api} />,
    );
    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "These questions were already answered.",
    );
    expect(screen.queryByRole("button", { name: "Send answers" })).toBeNull();
    rerender(
      <QuestionCard
        args={INPUT}
        result={undefined}
        live={{
          requested: requested(),
          resolved: resolved({
            status: "answered",
            decided_by: MEMBER,
            answers: {
              region_code: { choice: "val_us" },
              table_ids: { choices: ["val_b", "val_c"] },
              confirm_it: { value: false },
              note_text: { text: "Thanks" },
            },
          }),
        }}
        api={api}
      />,
    );
    expect(screen.getByText("You answered.")).toBeTruthy();
    expect(screen.getByText("Customers, Refunds")).toBeTruthy();
    expect(screen.getByText("Thanks")).toBeTruthy();
  });

  it("passes axe, never moves focus, and announces the countdown only at 5 and 1 minutes", async () => {
    const before = document.activeElement;
    const { container, rerender, api } = renderCard({ requested: requested() });
    expect(document.activeElement).toBe(before);
    await expectNoAxeViolations(container);
    const status = () =>
      [...container.querySelectorAll('[role="status"]')].map((s) => s.textContent).join("");
    expect(status()).toBe("");
    rerender(
      <QuestionCard
        args={INPUT}
        result={undefined}
        live={{
          requested: requested({ expires_at: new Date(Date.now() + 4.5 * 60_000).toISOString() }),
        }}
        api={api}
      />,
    );
    expect(status()).toMatch(/5 minutes left/);
  });
});

describe("QuestionCard: finished states, live and after a reload", () => {
  const ANSWERS = {
    region_code: { other: "APAC" },
    table_ids: { choices: ["val_a"] },
    confirm_it: { value: true },
    note_text: { skipped: true as const },
  };

  it.each([
    [
      "skipped",
      resolved({ status: "skipped", decided_by: MEMBER }),
      /^You skipped these questions; the agent decided itself\.$/,
    ],
    [
      "timed out",
      resolved({ status: "timed_out", by: "timeout", waited_s: 1800 }),
      /^No answer within 30 minutes/,
    ],
    [
      "ended",
      resolved({ status: "cancelled", by: "run_ended" }),
      /^The run ended before you answered\.$/,
    ],
    [
      "replied",
      resolved({ status: "replied", decided_by: MEMBER }),
      /^You replied in the conversation\.$/,
    ],
    [
      "not shown",
      resolved({ status: "declined", by: "kaiju", reason: "secret_question" }),
      /^Kaiju did not show these questions: /,
    ],
  ])("%s, with no controls", (_name, res, text) => {
    const { container } = renderCard({ requested: requested(), resolved: res });
    expect(screen.getByRole("note").textContent).toMatch(text);
    expect(container.querySelector("input, textarea, button")).toBeNull();
    expectNoIdsOrValues(container);
  });

  it("answered from the stream: each question and its answer", () => {
    const { container } = renderCard({
      requested: requested(),
      resolved: resolved({ status: "answered", decided_by: MEMBER, answers: ANSWERS }),
    });
    expect(screen.getByText("You answered.")).toBeTruthy();
    expect(screen.getByText("Other: APAC")).toBeTruthy();
    expect(screen.getByText("Orders")).toBeTruthy();
    expect(screen.getByText("No answer")).toBeTruthy();
    expectNoIdsOrValues(container);
  });

  it("after a reload: from the call and its result text", () => {
    const text = `${JSON.stringify({ status: "answered", answers: ANSWERS })}\nUse these answers.`;
    const { container } = renderCard(undefined, { result: text, runEnded: true });
    expect(screen.getByText("You answered.")).toBeTruthy();
    expect(screen.getByText("Other: APAC")).toBeTruthy();
    expect(screen.getByText("Set up the report")).toBeTruthy();
    expectNoIdsOrValues(container);
  });

  it.each([
    ['{"status":"skipped"} Decide yourself.', /^You skipped/],
    ['{"status":"timed_out","waited_s":600}', /^No answer within 10 minutes/],
    ['{"status":"declined","reason":"unattended"}', /nobody was there to answer/],
    ['{"status":"replied","text":"EU please"}', /^You replied in the conversation/],
  ])("after a reload: %s", (text, expected) => {
    renderCard(undefined, { result: text, runEnded: true });
    expect(screen.getByRole("note").textContent).toMatch(expected);
  });

  it("a call without a result in an ended run (a fork, a copy) is never answerable", () => {
    const { container } = renderCard(undefined, { runEnded: true });
    expect(screen.getByRole("note").textContent).toBe("The run ended before you answered.");
    expect(container.querySelector("button")).toBeNull();
  });

  it("a card past its time says it timed out, without controls", () => {
    const { container } = renderCard({
      requested: requested({ expires_at: new Date(Date.now() - 1000).toISOString() }),
    });
    expect(screen.getByRole("note").textContent).toMatch(/^No answer within the time limit/);
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("QuestionCard: a reader of a shared thread", () => {
  it("sees the questions waiting for the member, without controls", async () => {
    const { container } = renderCard({ requested: requested() }, { readOnly: true });
    expect(container.querySelector("input, textarea, button")).toBeNull();
    expect(screen.getByText("Waiting for Ann to answer.")).toBeTruthy();
    expect(screen.getByText("Which region?")).toBeTruthy();
    expect(container.textContent).toContain("EU · US · Other");
    expect(container.textContent).not.toContain("asks you");
    expectNoIdsOrValues(container);
    await expectNoAxeViolations(container);
  });

  it("sees the answers once given", () => {
    renderCard(
      {
        requested: requested(),
        resolved: resolved({
          status: "answered",
          decided_by: MEMBER,
          answers: {
            region_code: { choice: "val_eu" },
            table_ids: { choices: ["val_a"] },
            confirm_it: { value: false },
            note_text: { skipped: true },
          },
        }),
      },
      { readOnly: true },
    );
    expect(screen.getByText("Ann answered.")).toBeTruthy();
    expect(screen.getByText("EU")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("QuestionCard: Answer anyway (KOBE-1172, AU-E)", () => {
  const TIMED_OUT = resolved({ status: "timed_out", by: "timeout", waited_s: 1800 });

  function renderLate(
    extra: Partial<Parameters<typeof QuestionCard>[0]> = {},
    ok = true,
  ) {
    const sent: unknown[] = [];
    const answerAnyway = vi.fn((answers: unknown) => {
      sent.push(answers);
      return Promise.resolve(ok);
    });
    const view = renderCard({ requested: requested(), resolved: TIMED_OUT }, { answerAnyway, ...extra });
    return { ...view, sent, answerAnyway };
  }

  async function answerAll(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("radio", { name: /EU/ }));
    await user.click(screen.getByRole("checkbox", { name: "Orders" }));
    await user.click(screen.getByRole("radio", { name: "Yes" }));
  }

  it("a timed-out card offers Answer anyway, which opens the questions again", async () => {
    const user = userEvent.setup();
    const { container } = renderLate();
    expect(screen.getByRole("note").textContent).toMatch(/^No answer within 30 minutes/);
    expect(container.querySelector("input")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Answer anyway" }));
    expect(screen.getAllByRole("group").filter((g) => g.tagName === "FIELDSET")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Send as a message" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(container.querySelector("input")).toBeNull();
    expectNoIdsOrValues(container);
  });

  it("sends the answers once, then the card shows them by label", async () => {
    const user = userEvent.setup();
    const { container, sent, calls } = renderLate();
    await user.click(screen.getByRole("button", { name: "Answer anyway" }));
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send as a message" }));
    expect(sent).toEqual([
      {
        region_code: { choice: "val_eu" },
        table_ids: { choices: ["val_a"] },
        confirm_it: { value: true },
        note_text: { skipped: true },
      },
    ]);
    expect(calls).toEqual([]); // never the question's own answer route: it timed out
    await waitFor(() =>
      expect(screen.getByRole("note").textContent).toBe(
        "You answered after the time limit; your answers went to the agent as a message.",
      ),
    );
    expect(screen.getByText("EU")).toBeTruthy();
    expect(screen.getByText("Orders")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expectNoIdsOrValues(container);
    await expectNoAxeViolations(container);
  });

  it("keeps what the member picked before the time ran out", async () => {
    const user = userEvent.setup();
    const answerAnyway = vi.fn(() => Promise.resolve(true));
    const view = renderCard({ requested: requested() }, { answerAnyway });
    await user.click(screen.getByRole("radio", { name: /EU/ }));
    view.rerender(
      <QuestionCard
        args={INPUT}
        result={undefined}
        live={{ requested: requested(), resolved: TIMED_OUT }}
        api={view.api}
        answerAnyway={answerAnyway}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Answer anyway" }));
    expect(screen.getByRole("radio", { name: /EU/ })).toHaveProperty("checked", true);
  });

  it("says so when the message was not sent, and keeps the answers", async () => {
    const user = userEvent.setup();
    renderLate({}, false);
    await user.click(screen.getByRole("button", { name: "Answer anyway" }));
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send as a message" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Your answers were not sent. Try again.",
      ),
    );
    expect(screen.getByRole("radio", { name: /EU/ })).toHaveProperty("checked", true);
  });

  it("after a reload: answers found in a later message show on the card, no button", () => {
    const { container } = renderLate({
      lateAnswers: {
        region_code: { other: "APAC" },
        table_ids: { choices: ["val_b"] },
        confirm_it: { value: false },
      },
    });
    expect(screen.getByRole("note").textContent).toMatch(/^You answered after the time limit/);
    expect(screen.getByText("Other: APAC")).toBeTruthy();
    expect(screen.getByText("Customers")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expectNoIdsOrValues(container);
  });

  it("a reader never gets Answer anyway, but sees answers sent anyway", () => {
    const { rerender, api } = renderLate({ readOnly: true });
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <QuestionCard
        args={INPUT}
        result={undefined}
        live={{ requested: requested(), resolved: TIMED_OUT }}
        api={api}
        readOnly
        ownerName="Ann"
        lateAnswers={{ region_code: { choice: "val_us" } }}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe(
      "Ann answered after the time limit, in a message to the agent.",
    );
    expect(screen.getByText("US")).toBeTruthy();
  });
});

describe("the message Answer anyway sends (KOBE-1172)", () => {
  it("shows as a note, never its ids or option values", () => {
    const { container } = render(<SentLateAnswers />);
    expect(container.textContent).toMatch(/^Answers to the agent's questions, sent after/);
    expect(parseLateAnswers(lateAnswersMessage("tc1", { region_code: { choice: "val_eu" } })))
      .toBeDefined();
    expectNoIdsOrValues(container);
  });
});
