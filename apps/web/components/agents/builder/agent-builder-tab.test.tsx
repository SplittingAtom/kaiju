// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import type { TeamAccess } from "../../../lib/admin/nav/types";
import type { EventSourceLike } from "../../../lib/chat/stream";
import { must } from "../../../lib/testing/must";
import {
  AGENT,
  READ,
  assign,
  useAgentBuilderStubs,
} from "../../admin/agent-builder-pages.test-helpers";
import { ME, TEAM, stubApi } from "../../admin/testing";
import { AgentDraftEventsContext } from "../../admin/team/agent-builder/use-agent-draft";
import { AgentBuilderTab } from "./agent-builder-tab";
import type { SheetState } from "./column-frame";

/**
 * KOBE-1035 (agent builder AGB-6, spec 5.3, AB-11, AB-12, AB-22): the builder tab beside the chat.
 * The shared editor at column width on the live draft (Kaiju's edits shown with Undo, held edits
 * during an agent turn), Open full editor, the helpers' requests to the composer, Schedule this
 * agent, icon suggestions, the narrow-screen sheet with Back to chat, and axe.
 */
useAgentBuilderStubs();

const ADA_UUID = "1b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const AGENT_UUID = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const RUN_UUID = "3b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

const ACCESS: TeamAccess = {
  console: "team",
  user: ME,
  team: TEAM,
  role: "contributor",
  permissions: ["team.chat", "team.personal.create"],
};

function fakeEvents() {
  const listeners = new Map<string, (e: MessageEvent<string>) => void>();
  const factory = (): EventSourceLike => ({
    readyState: 1,
    onopen: null,
    onerror: null,
    addEventListener: (type, fn) => listeners.set(type, fn),
    close: vi.fn(),
  });
  const emit = (type: string, data: Record<string, unknown>) =>
    act(() => listeners.get(type)?.(new MessageEvent(type, { data: JSON.stringify(data) })));
  return { factory, emit };
}

const agentRevision = (rev: number) => ({
  agent_id: AGENT_UUID,
  rev,
  revision: {
    rev,
    author: { kind: "agent", user_id: ADA_UUID, name: "Ada", run_id: RUN_UUID },
    summary: "Tightened the prompt",
    fields: ["prompt"],
    at: "2026-12-20T11:00:00.000Z",
    restored_from: null,
  },
  agent_turn: false,
  held_changes: 0,
  pending_widenings: 0,
  gone: false,
});

function renderTab(
  over: {
    ask?: (text: string) => boolean;
    sheet?: SheetState;
    events?: ReturnType<typeof fakeEvents>;
  } = {},
) {
  const events = over.events ?? fakeEvents();
  const onTitle = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <AgentDraftEventsContext.Provider value={events.factory}>
      <div role="region" aria-labelledby="col-title">
        <AgentBuilderTab
          teamId={TEAM.id}
          agentId="a-1"
          titleId="col-title"
          onTitle={onTitle}
          onClose={onClose}
          ask={over.ask}
          sheet={over.sheet}
          loadAccess={async () => ({ ok: true, status: 200, data: ACCESS })}
        />
      </div>
    </AgentDraftEventsContext.Provider>,
  );
  return { ...view, events, onTitle, onClose };
}

const tab = (name: string) => screen.getByRole("tab", { name });

describe("the tab (spec 5.3)", () => {
  it("shows the shared editor at column width, named by the agent, with Open full editor", async () => {
    stubApi(READ);
    const { onTitle, container } = renderTab();
    expect(await screen.findByRole("heading", { name: "Triage", level: 2 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Triage" })).toBeTruthy();
    expect(onTitle).toHaveBeenCalledWith("Triage");
    expect(container.querySelector("[data-agent-editor='column']")).not.toBeNull();
    expect(container.querySelector("[data-agent-builder]")).not.toBeNull();
    const sections = within(screen.getByRole("tablist", { name: "Agent editor" }))
      .getAllByRole("tab")
      .map((t) => t.textContent);
    expect(sections).toEqual(["Overview", "Instructions", "Capabilities", "Test", "History"]);
    // No page header or way back: the chat is beside it.
    expect(screen.queryByRole("link", { name: "All team agents" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open full editor" }));
    expect(assign).toHaveBeenCalledWith("/admin/team/agents/a-1");
  });

  it("opens a personal agent's full editor on the Agents page", async () => {
    stubApi({ ...READ, "GET /v1/agents/a-1": [200, { agent: { ...AGENT, scope: "personal" } }] });
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: "Open full editor" }));
    expect(assign).toHaveBeenCalledWith("/agents/a-1");
  });

  it("says when the agent is gone and closes the tab on request", async () => {
    stubApi({ "GET /v1/team/models": READ["GET /v1/team/models"] });
    const { onClose } = renderTab();
    expect(
      await screen.findByText("This agent was deleted, or you can no longer see it."),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Agent draft" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Close this tab" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("live draft (AB-2, spec 5.2)", () => {
  it("shows Kaiju's edit as it lands, with Undo, and reads the draft again", async () => {
    const calls = stubApi(READ);
    const { events } = renderTab();
    await screen.findByRole("tabpanel", { name: "Overview" });
    const reads = () => calls.filter((c) => c.url === "/v1/agents/a-1" && c.method === "GET");
    const before = reads().length;
    events.emit("agent_draft.changed", agentRevision(4));
    const text = "Kaiju (Ada's) changed Instructions: Tightened the prompt";
    await waitFor(() => expect(screen.getAllByText(text).length).toBe(2));
    expect(screen.getAllByRole("button", { name: /Undo/ }).length).toBeGreaterThan(0);
    await waitFor(() => expect(reads().length).toBe(before + 1));
  });

  it("holds a member's edit during an agent turn and says it applies after", async () => {
    stubApi({
      ...READ,
      "PUT /v1/agents/a-1": [
        202,
        { agent: { ...AGENT, revision: 3 }, held: ["prompt"], agentTurn: true },
      ],
    });
    renderTab();
    const prompt = (await screen.findByLabelText("System prompt")) as HTMLTextAreaElement;
    await userEvent.type(prompt, " More.");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(
      "Kaiju is changing this draft: your changes to Instructions apply when its turn ends.",
    );
    expect(prompt.value).toBe("Be helpful. More.");
  });
});

describe("helpers and extras (spec 5.11, 5.14)", () => {
  it("puts a helper's request in the composer and says so", async () => {
    stubApi(READ);
    const ask = vi.fn(() => true);
    renderTab({ ask });
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Instructions"));
    const group = screen.getByRole("group", { name: "Ask Kaiju about the instructions" });
    await userEvent.click(within(group).getByRole("button", { name: "Review prompt" }));
    const text = must(ask.mock.calls[0] as unknown as [string])[0];
    expect(text).toMatch(/agent-creator/);
    expect(text).toContain("a-1");
    expect(await screen.findByText(/The request is in the chat box/)).toBeTruthy();
    await userEvent.click(tab("Capabilities"));
    expect(screen.getByRole("button", { name: "Tighten tools from tests" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Compare models" })).toBeTruthy();
  });

  it("asks Kaiju to change the text selected in the prompt (KOBE-1039)", async () => {
    stubApi(READ);
    const ask = vi.fn(() => true);
    renderTab({ ask });
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Instructions"));
    const opener = screen.getByRole("button", { name: "Ask Kaiju to change this" });
    expect(opener.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Select text in the system prompt first.")).toBeTruthy();
    const prompt = screen.getByLabelText(/System prompt/) as HTMLTextAreaElement;
    prompt.setSelectionRange(3, 10);
    fireEvent.select(prompt);
    expect(screen.getByText("7 characters of the system prompt selected.")).toBeTruthy();
    await userEvent.click(opener);
    await userEvent.type(screen.getByLabelText("What should change?"), "Say it warmly");
    await userEvent.click(screen.getByRole("button", { name: "Put the request in the chat" }));
    const text = must(ask.mock.calls[0] as unknown as [string])[0];
    expect(text).toContain("helpful");
    expect(text).toContain("Change: Say it warmly");
    expect(text).toContain("a-1");
    expect(await screen.findByText(/The request is in the chat box/)).toBeTruthy();
  });

  it("offers no helpers without a composer", async () => {
    stubApi(READ);
    renderTab();
    await screen.findByRole("tabpanel", { name: "Overview" });
    expect(screen.queryByRole("group", { name: /Ask Kaiju/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask Kaiju to change this" })).toBeNull();
  });

  it("schedules a published agent and suggests icons from its words", async () => {
    stubApi({
      ...READ,
      "GET /v1/agents/a-1": [
        200,
        {
          agent: {
            ...AGENT,
            frontmatter: { ...AGENT.frontmatter, description: "Weekly sales report" },
          },
        },
      ],
    });
    renderTab();
    const suggested = await screen.findByRole("group", { name: "Suggested icons" });
    const names = within(suggested)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBeLessThanOrEqual(6);
    expect(names).toContain("Use icon file-text");
    await userEvent.click(within(suggested).getByRole("button", { name: "Use icon file-text" }));
    expect(screen.getByText("file-text", { selector: "span" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Schedule this agent" }));
    expect(assign).toHaveBeenCalledWith("/me/schedules?agent=a-1");
  });

  it("offers no schedule for a draft never published", async () => {
    stubApi({
      ...READ,
      "GET /v1/agents/a-1": [200, { agent: { ...AGENT, currentVersion: null } }],
    });
    renderTab();
    await screen.findByRole("tabpanel", { name: "Overview" });
    expect(screen.queryByRole("button", { name: "Schedule this agent" })).toBeNull();
  });
});

describe("narrow screens: the sheet (AB-22)", () => {
  it("leads Back to chat, counts Kaiju's changes while hidden and focuses the heading", async () => {
    stubApi(READ);
    const back = vi.fn();
    const events = fakeEvents();
    const view = renderTab({ sheet: { shown: false, back }, events });
    await screen.findByRole("tabpanel", { name: "Overview" });
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
    events.emit("agent_draft.changed", agentRevision(4));
    events.emit("agent_draft.changed", agentRevision(5));
    expect(
      await screen.findByRole("button", { name: "Back to chat (2 changes by Kaiju)" }),
    ).toBeTruthy();
    view.rerender(
      <AgentDraftEventsContext.Provider value={events.factory}>
        <div role="region" aria-labelledby="col-title">
          <AgentBuilderTab
            teamId={TEAM.id}
            agentId="a-1"
            titleId="col-title"
            onTitle={view.onTitle}
            onClose={view.onClose}
            sheet={{ shown: true, back }}
            loadAccess={async () => ({ ok: true, status: 200, data: ACCESS })}
          />
        </div>
      </AgentDraftEventsContext.Provider>,
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Triage", level: 2 }),
      ),
    );
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(back).toHaveBeenCalled();
  });

  it("sections are a keyboard tablist (arrows, Home, End)", async () => {
    stubApi(READ);
    renderTab({ sheet: { shown: true, back: vi.fn() } });
    await screen.findByRole("tabpanel", { name: "Overview" });
    // The sheet's heading takes focus first (AB-22); then Tab reaches the sections.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    tab("Overview").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tab("Instructions"));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(tab("History"));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(tab("Overview"));
  });
});

describe("accessibility", () => {
  it("has no axe violations beside the chat and as the sheet", async () => {
    stubApi(READ);
    const { container } = renderTab({ ask: () => true, sheet: { shown: true, back: vi.fn() } });
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Instructions"));
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
