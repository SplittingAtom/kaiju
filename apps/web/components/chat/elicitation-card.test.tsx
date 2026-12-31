// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ElicitationAnswer, ElicitationField, KaijuEventPayload } from "@kaiju/protocol";
import type { ChatApi } from "../../lib/chat/api";
import type { ToolElicitation } from "../../lib/chat/live";
import { must } from "../../lib/testing/must";
import { ElicitationCard } from "./elicitation-card";
import { RADIO_OPTIONS_MAX } from "./elicitation-form";

/**
 * The connector input request card (KOBE-986): the form from the connector's fields, the answer
 * it posts, read-only for a reader, how it was answered, and URL mode's link.
 */
afterEach(cleanup);

const ID = "00000000-0000-4000-8000-000000000986";
const TOOL = "mcp__jira__create_issue";

type Requested = KaijuEventPayload<"elicitation.requested">;
type Resolved = KaijuEventPayload<"elicitation.resolved">;

function requested(overrides: Partial<Requested> = {}): Requested {
  return {
    elicitation_id: ID,
    tool_call_id: "tc1",
    tool: TOOL,
    connector: "jira",
    mode: "form",
    message: "Which project should the issue go to?",
    fields: [
      {
        name: "summary",
        kind: "text",
        title: "Summary",
        description: "One line",
        required: true,
      },
      { name: "note", kind: "text", required: false },
      {
        name: "project",
        kind: "select",
        title: "Project",
        required: true,
        options: [
          { value: "OPS", label: "Operations" },
          { value: "DEV", label: "Development" },
        ],
      },
      {
        name: "labels",
        kind: "multiselect",
        title: "Labels",
        required: false,
        options: [
          { value: "bug", label: "Bug" },
          { value: "ui", label: "UI" },
        ],
      },
      { name: "urgent", kind: "boolean", title: "Urgent", required: false },
      { name: "points", kind: "integer", title: "Points", required: false },
    ],
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    ...overrides,
  };
}

function resolved(overrides: Partial<Resolved> = {}): Resolved {
  return {
    elicitation_id: ID,
    tool_call_id: "tc1",
    tool: TOOL,
    connector: "jira",
    action: "accept",
    by: "member",
    ...overrides,
  };
}

function item(req?: Requested, res?: Resolved): ToolElicitation {
  return { elicitationId: ID, requested: req, resolved: res };
}

type Answer = Awaited<ReturnType<ChatApi["answerElicitation"]>>;

const ANSWERED: Answer = {
  ok: true,
  status: 200,
  data: {
    elicitation_id: ID,
    status: "accepted",
    by: "member",
    expires_at: "2026-12-19T10:10:00Z",
  },
};

function fakeApi(result: Answer = ANSWERED) {
  return {
    answerElicitation: vi.fn(async (_id: string, _body: ElicitationAnswer) => result),
  };
}

async function noAxeViolations() {
  const found = await axe.run(document.body, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe("ElicitationCard: form", () => {
  it("renders the connector, its message as plain text and every field", async () => {
    render(
      <ElicitationCard item={item(requested({ message: "<b>Pick</b> one" }))} api={fakeApi()} />,
    );
    const card = screen.getByRole("group", { name: /jira asks for your input/ });
    expect(screen.getByLabelText("Connector's message").textContent).toBe("<b>Pick</b> one");
    expect(card.querySelector("b")).toBeNull();
    const summary = screen.getByLabelText(/Summary \(required\)/);
    expect(summary.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      must(document.getElementById(must(summary.getAttribute("aria-describedby")))).textContent,
    ).toBe("One line");
    expect(screen.getByLabelText(/^note$/)).toBeTruthy();
    const project = screen.getByRole("group", { name: /Project \(required\)/ });
    expect(within(project).getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("group", { name: "Labels" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Bug" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Urgent" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "Points" })).toBeTruthy();
    expect(card.textContent).toMatch(/Expires at/);
    await noAxeViolations();
  });

  it("accept posts the typed answer, without empty optional fields", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<ElicitationCard item={item(requested())} api={api} />);
    await user.type(screen.getByLabelText(/Summary/), "Rotate keys");
    await user.click(screen.getByRole("radio", { name: "Development" }));
    await user.click(screen.getByRole("checkbox", { name: "UI" }));
    await user.click(screen.getByRole("checkbox", { name: "Urgent" }));
    await user.type(screen.getByRole("spinbutton", { name: "Points" }), "3");
    await user.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(api.answerElicitation).toHaveBeenCalled());
    expect(api.answerElicitation).toHaveBeenCalledWith(ID, {
      action: "accept",
      content: { summary: "Rotate keys", project: "DEV", labels: ["ui"], urgent: true, points: 3 },
    });
    expect(await screen.findByText(/Answer sent/)).toBeTruthy();
  });

  it("does not send a form missing a required field", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<ElicitationCard item={item(requested())} api={api} />);
    await user.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByRole("alert").textContent).toBe("Summary: required.");
    expect(api.answerElicitation).not.toHaveBeenCalled();
  });

  it.each(["decline", "cancel"] as const)("%s posts no content", async (action) => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<ElicitationCard item={item(requested())} api={api} />);
    await user.click(
      screen.getByRole("button", { name: action === "decline" ? "Decline" : "Cancel" }),
    );
    await waitFor(() => expect(api.answerElicitation).toHaveBeenCalledWith(ID, { action }));
  });

  it("a confirm-only request shows the message and buttons only", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<ElicitationCard item={item(requested({ fields: [] }))} api={api} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(api.answerElicitation).toHaveBeenCalledWith(ID, { action: "accept" }),
    );
  });

  it("shows the server's message and stops asking once it is answered elsewhere", async () => {
    const api = fakeApi({
      ok: false,
      error: {
        status: 409,
        code: "already_answered",
        message: "This request was already answered.",
      },
    });
    const user = userEvent.setup();
    render(<ElicitationCard item={item(requested({ fields: [] }))} api={api} />);
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This request was already answered.",
    );
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("is read-only for a reader of a shared thread", () => {
    render(<ElicitationCard item={item(requested())} api={fakeApi()} readOnly />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Waiting for the conversation's owner/)).toBeTruthy();
  });

  it("stops asking once it expired or the run ended", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const { unmount } = render(
      <ElicitationCard item={item(requested({ expires_at: past }))} api={fakeApi()} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/expired/)).toBeTruthy();
    unmount();
    render(<ElicitationCard item={item(requested())} api={fakeApi()} runEnded />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/The run ended/)).toBeTruthy();
  });
});

describe("ElicitationCard: single choice (KOBE-1052)", () => {
  function choice(count: number, overrides: Partial<ElicitationField> = {}): ElicitationField {
    const options = Array.from({ length: count }, (_, i) => ({
      value: `v${i + 1}`,
      label: `Option ${i + 1}`,
    }));
    return { name: "size", kind: "select", title: "Size", required: false, options, ...overrides };
  }
  function show(field: ElicitationField) {
    const api = fakeApi();
    render(<ElicitationCard item={item(requested({ fields: [field] }))} api={api} />);
    return api;
  }
  const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });
  const accept = () => userEvent.click(screen.getByRole("button", { name: "Accept" }));

  it("up to the limit is radio buttons, with the help text linked", async () => {
    show(choice(RADIO_OPTIONS_MAX, { required: true, description: "Pick a size" }));
    const group = screen.getByRole("group", { name: "Size (required)" });
    expect(within(group).getAllByRole("radio")).toHaveLength(RADIO_OPTIONS_MAX);
    expect(within(group).queryByRole("radio", { checked: true })).toBeNull();
    expect(
      must(document.getElementById(must(group.getAttribute("aria-describedby")))).textContent,
    ).toBe("Pick a size");
    await noAxeViolations();
  });

  it("a longer list stays a dropdown and sends its value", async () => {
    const api = show(choice(RADIO_OPTIONS_MAX + 1));
    expect(screen.queryByRole("radio")).toBeNull();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Size" }), "v6");
    await accept();
    expect(api.answerElicitation).toHaveBeenCalledWith(ID, {
      action: "accept",
      content: { size: "v6" },
    });
    await noAxeViolations();
  });

  it("a list with an empty option value stays a dropdown", () => {
    show(choice(0, { options: [{ value: "", label: "None" }] }));
    expect(screen.getByRole("combobox", { name: "Size" })).toBeTruthy();
  });

  it("preselects the default and sends it", async () => {
    const api = show(choice(3, { default: "v2" }));
    expect(radio("Option 2").checked).toBe(true);
    await accept();
    expect(api.answerElicitation).toHaveBeenCalledWith(ID, {
      action: "accept",
      content: { size: "v2" },
    });
  });

  it("an optional choice can be cleared and is then left out", async () => {
    const api = show(choice(3));
    expect(radio("No answer").checked).toBe(true);
    await userEvent.click(radio("Option 1"));
    expect(radio("Option 1").checked).toBe(true);
    await userEvent.click(radio("No answer"));
    expect(radio("Option 1").checked).toBe(false);
    await accept();
    expect(api.answerElicitation).toHaveBeenCalledWith(ID, { action: "accept", content: {} });
    await noAxeViolations();
  });

  it("a required choice has no way to skip and refuses an empty Accept", async () => {
    const api = show(choice(3, { required: true }));
    expect(screen.queryByRole("radio", { name: "No answer" })).toBeNull();
    await accept();
    expect(screen.getByRole("alert").textContent).toBe("Size: required.");
    expect(api.answerElicitation).not.toHaveBeenCalled();
  });
});

describe("ElicitationCard: answered", () => {
  it.each([
    [resolved({ action: "accept" }), "You accepted."],
    [resolved({ action: "decline" }), "You declined."],
    [resolved({ action: "cancel" }), "You cancelled."],
    [resolved({ action: "decline", by: "timeout" }), "Declined: no answer within the time limit."],
    [
      resolved({ action: "cancel", by: "run_ended" }),
      "Cancelled: the run or the tool call ended first.",
    ],
    [
      resolved({ action: "accept", by: "rule", reason: "remembered_approval" }),
      "Accepted by your remembered approval.",
    ],
    [
      resolved({ action: "accept", by: "rule", reason: "allow_rule" }),
      "Accepted by a team allow rule.",
    ],
  ])("says how it was answered (%#)", (res, text) => {
    render(<ElicitationCard item={item(requested(), res)} api={fakeApi()} />);
    expect(screen.getByRole("note").textContent).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a refusal without a card is a short notice", async () => {
    render(
      <ElicitationCard
        item={item(
          undefined,
          resolved({ action: "decline", by: "kaiju", reason: "secret_fields" }),
        )}
        api={fakeApi()}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe(
      "jira asked for a password or other secret. Kaiju declined: connectors should use their own sign-in, or ask on a page of their own.",
    );
    await noAxeViolations();
  });
});

describe("ElicitationCard: URL mode", () => {
  const url = requested({
    mode: "url",
    fields: undefined,
    message: "Sign the form on our site.",
    url: "https://forms.example.com/sign?id=7",
    url_domain: "forms.example.com",
  });

  it("shows the full domain and a link that passes nothing on", async () => {
    render(<ElicitationCard item={item(url)} api={fakeApi()} />);
    expect(screen.getByRole("group", { name: /jira asks you to open a page/ })).toBeTruthy();
    expect(screen.getByLabelText("Page domain").textContent).toBe("forms.example.com");
    const link = screen.getByRole("link", { name: "Open in a new tab" });
    expect(link.getAttribute("href")).toBe("https://forms.example.com/sign?id=7");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
    await noAxeViolations();
  });

  it("I finished accepts without content", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<ElicitationCard item={item(url)} api={api} />);
    await user.click(screen.getByRole("button", { name: "I finished" }));
    await waitFor(() =>
      expect(api.answerElicitation).toHaveBeenCalledWith(ID, { action: "accept" }),
    );
  });

  it("never offers a link that is not https", () => {
    render(<ElicitationCard item={item({ ...url, url: "javascript:alert(1)" })} api={fakeApi()} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "I finished" }).hasAttribute("disabled")).toBe(true);
  });
});
