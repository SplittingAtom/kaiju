// @vitest-environment happy-dom
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import type { EventSourceLike } from "../../../../lib/chat/stream";
import { must } from "../../../../lib/testing/must";
import { AGENT, READ, useAgentBuilderStubs } from "../../agent-builder-pages.test-helpers";
import { answerConfirm, renderTeam, stubApi } from "../../testing";
import { AgentBuilderPage } from "./agent-builder-page";
import { AgentDraftEventsContext } from "./use-agent-draft";

/**
 * The shared editor on the live draft (KOBE-1031 over KOBE-1030's routes; spec 5.1, 5.2, 5.5):
 * revisions with text diffs and Undo in History, pending widenings with Confirm / Dismiss in
 * Capabilities, Kaiju's and co-editors' changes shown live and announced, the conflict box after a
 * stale save, and a save held during an agent turn.
 */
useAgentBuilderStubs();

const AGENT_UUID = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const ADA_UUID = "1b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const DANA_UUID = "2b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const RUN_UUID = "3b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

const REVISIONS = {
  agent: AGENT,
  agentTurn: false,
  revisions: [
    {
      rev: 3,
      author: { kind: "agent", userId: "u-me", name: "Ada" },
      runId: "r-1",
      summary: "Tightened the prompt",
      fields: ["prompt", "starters"],
      at: "2026-12-20T10:00:00Z",
      restoredFrom: null,
      squashed: 0,
    },
    {
      rev: 2,
      author: { kind: "member", userId: "u-dana", name: "Dana" },
      runId: null,
      summary: "Changed Name",
      fields: ["name"],
      at: "2026-12-20T09:00:00Z",
      restoredFrom: null,
      squashed: 0,
    },
  ],
  held: [
    {
      field: "connectors",
      kind: "widening",
      value: ["jira"],
      removed: false,
      author: { userId: "u-me", name: "Ada" },
      runId: "r-1",
      classification: { direction: "widened", added: ["jira"], removed: [] },
      at: "2026-12-20T10:00:00Z",
    },
  ],
};

const STATE = (rev: number, prompt: string, starters: string[]) =>
  [200, { rev, frontmatter: { name: "Triage", starters }, prompt, memory: null }] as const;

const DRAFT_READ = {
  ...READ,
  "GET /v1/agents/a-1/draft/revisions": [200, REVISIONS],
  "GET /v1/agents/a-1/draft/revisions/3": STATE(3, "Be helpful.\nBe exact.", ["Hi"]),
  "GET /v1/agents/a-1/draft/revisions/2": STATE(2, "Be helpful.\nBe kind.", []),
} as const;

function fakeEvents() {
  const listeners = new Map<string, (e: MessageEvent<string>) => void>();
  const urls: string[] = [];
  const factory = (url: string): EventSourceLike => {
    urls.push(url);
    return {
      readyState: 1,
      onopen: null,
      onerror: null,
      addEventListener: (type, fn) => listeners.set(type, fn),
      close: vi.fn(),
    };
  };
  const emit = (type: string, data: Record<string, unknown>) =>
    act(() => listeners.get(type)?.(new MessageEvent(type, { data: JSON.stringify(data) })));
  return { factory, emit, urls };
}

function render(events = fakeEvents()) {
  const view = renderTeam(
    <AgentDraftEventsContext.Provider value={events.factory}>
      <AgentBuilderPage agentId="a-1" />
    </AgentDraftEventsContext.Provider>,
  );
  return { ...view, events };
}

const tab = (name: string) => screen.getByRole("tab", { name });
const panel = (name: string) => screen.getByRole("tabpanel", { name });

describe("History: revisions, diffs and Undo", () => {
  it("lists who changed which fields and shows the changes in words", async () => {
    stubApi(DRAFT_READ);
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("History"));
    const list = await within(panel("History")).findByRole("list", {
      name: "Revisions, newest first",
    });
    const items = within(list).getAllByRole("listitem");
    expect(items[0]?.textContent).toMatch(/Revision 3 · Kaiju · .* · Instructions, Starters/);
    expect(items[1]?.textContent).toMatch(/Revision 2 · Dana/);
    await userEvent.click(within(list).getByRole("button", { name: "Show changes: revision 3" }));
    const prompt = await within(list).findByRole("region", { name: "Changes to Instructions" });
    expect(prompt.textContent).toMatch(/removed: - Be kind\./);
    expect(prompt.textContent).toMatch(/added: \+ Be exact\./);
    expect(within(list).getByText(/^added:/, { selector: "li" }).textContent).toContain("Hi");
  });

  it("undoes the last change against the shown revision and shows the result", async () => {
    const calls = stubApi({
      ...DRAFT_READ,
      "POST /v1/agents/a-1/draft/undo": [
        200,
        { restoredFrom: 2, agent: { ...AGENT, revision: 4, prompt: "Be helpful.\nBe kind." } },
      ],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("History"));
    await within(panel("History")).findByRole("list", { name: "Revisions, newest first" });
    await userEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    await screen.findByText("Put back revision 2.");
    const post = must(calls.find((c) => c.url === "/v1/agents/a-1/draft/undo"));
    expect(post.headers.get("if-match")).toBe('"3"');
    expect((screen.getByLabelText("System prompt") as HTMLTextAreaElement).value).toBe(
      "Be helpful.\nBe kind.",
    );
  });

  it("restores an older revision after asking", async () => {
    const calls = stubApi({
      ...DRAFT_READ,
      "POST /v1/agents/a-1/draft/revisions/2/restore": [
        200,
        { restoredFrom: 2, agent: { ...AGENT, revision: 4 } },
      ],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("History"));
    await userEvent.click(await screen.findByRole("button", { name: "Restore revision 2" }));
    await answerConfirm("Restore revision 2?", "Restore");
    await screen.findByText("Put back revision 2.");
    expect(calls.some((c) => c.url === "/v1/agents/a-1/draft/revisions/2/restore")).toBe(true);
  });
});

describe("Capabilities: pending changes (spec 5.5)", () => {
  it("shows what a widening adds and confirms it with If-Match", async () => {
    const calls = stubApi({
      ...DRAFT_READ,
      "POST /v1/agents/a-1/draft/held/connectors/confirm": [
        200,
        {
          agent: {
            ...AGENT,
            revision: 4,
            frontmatter: { ...AGENT.frontmatter, connectors: ["jira"] },
          },
        },
      ],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Capabilities"));
    const pending = await within(panel("Capabilities")).findByRole("region", {
      name: "Pending changes",
    });
    expect(pending.textContent).toContain("Adds jira.");
    await userEvent.click(
      within(pending).getByRole("button", { name: "Confirm the change to Connectors" }),
    );
    await screen.findByText("Confirmed the change to Connectors.");
    const post = must(calls.find((c) => c.url.endsWith("/held/connectors/confirm")));
    expect(post.headers.get("if-match")).toBe('"3"');
  });

  it("dismisses one", async () => {
    const calls = stubApi({
      ...DRAFT_READ,
      "POST /v1/agents/a-1/draft/held/connectors/dismiss": [200, { agent: AGENT }],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Capabilities"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss the change to Connectors" }),
    );
    await screen.findByText("Dismissed the change to Connectors.");
    expect(calls.some((c) => c.url.endsWith("/held/connectors/dismiss"))).toBe(true);
  });
});

describe("live changes (spec 5.2)", () => {
  it("follows the team's stream, shows and announces Kaiju's change and reads the draft", async () => {
    const calls = stubApi(DRAFT_READ);
    const { events } = render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    expect(events.urls).toEqual(["/v1/agents/a-1/draft/changes?team=t-1"]);
    const reads = () => calls.filter((c) => c.url === "/v1/agents/a-1" && c.method === "GET");
    const before = reads().length;
    events.emit("agent_draft.changed", {
      agent_id: AGENT_UUID,
      rev: 5,
      revision: {
        rev: 5,
        author: { kind: "agent", user_id: ADA_UUID, name: "Ada", run_id: RUN_UUID },
        summary: "Added starters",
        fields: ["starters"],
        at: "2026-12-20T11:00:00.000Z",
        restored_from: null,
      },
      agent_turn: false,
      held_changes: 0,
      pending_widenings: 1,
      gone: false,
    });
    const text = "Kaiju (Ada's) changed Starters: Added starters";
    await waitFor(() => expect(screen.getAllByText(text).length).toBe(2));
    // Once visibly, once in the polite live region.
    const region = screen.getAllByText(text).find((n) => n.getAttribute("aria-live") === "polite");
    expect(region).toBeTruthy();
    await waitFor(() => expect(reads().length).toBe(before + 1));
  });

  it("names a co-editor's change", async () => {
    stubApi(DRAFT_READ);
    const { events } = render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    events.emit("agent_draft.state", {
      agent_id: AGENT_UUID,
      rev: 3,
      revision: {
        rev: 3,
        author: { kind: "member", user_id: DANA_UUID, name: "Dana", run_id: null },
        summary: "Changed Name",
        fields: ["name"],
        at: "2026-12-20T11:00:00.000Z",
        restored_from: null,
      },
      agent_turn: false,
      held_changes: 0,
      pending_widenings: 0,
      gone: false,
    });
    expect(await screen.findAllByText("Dana changed Name: Changed Name")).toHaveLength(2);
  });
});

describe("saving against a moved draft (AB-15)", () => {
  it("shows the current draft and keeps the unsaved value to re-apply", async () => {
    stubApi({
      ...DRAFT_READ,
      "PUT /v1/agents/a-1": [
        409,
        {
          code: "stale_revision",
          message: "Someone else changed this agent. Review the current draft and try again.",
          agent: { ...AGENT, revision: 6, prompt: "Their prompt." },
        },
      ],
    });
    render();
    const prompt = (await screen.findByLabelText("System prompt")) as HTMLTextAreaElement;
    await userEvent.clear(prompt);
    await userEvent.type(prompt, "My prompt.");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const mine = await screen.findByRole("list", { name: "Your unsaved changes" });
    expect(mine.textContent).toContain("System prompt");
    expect(mine.textContent).toContain("Yours: My prompt.");
    expect(prompt.value).toBe("Their prompt.");
    await userEvent.click(
      within(mine).getByRole("button", { name: "Re-apply your System prompt" }),
    );
    expect(prompt.value).toBe("My prompt.");
    expect(screen.queryByRole("list", { name: "Your unsaved changes" })).toBeNull();
  });

  it("says when an agent turn holds the edits", async () => {
    stubApi({
      ...DRAFT_READ,
      "PUT /v1/agents/a-1": [
        202,
        { agent: { ...AGENT, revision: 3 }, held: ["prompt"], agentTurn: true },
      ],
    });
    render();
    const prompt = (await screen.findByLabelText("System prompt")) as HTMLTextAreaElement;
    await userEvent.type(prompt, " More.");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(
      "Kaiju is changing this draft: your changes to Instructions apply when its turn ends.",
    );
    // Kept in the form, counted as saved.
    expect(prompt.value).toBe("Be helpful. More.");
    expect(screen.getByRole("button", { name: "Publish…" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("the draft's memory (KOBE-1030 draft_memory)", () => {
  it("saves a memory change with the draft; as-published sends nothing", async () => {
    const calls = stubApi({
      ...DRAFT_READ,
      "PUT /v1/agents/a-1": [200, { agent: { ...AGENT, revision: 4, draftMemory: "off" } }],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Capabilities"));
    const group = within(panel("Capabilities")).getByRole("group", {
      name: "Memory in the draft",
    });
    expect(
      (within(group).getByRole("radio", { name: /As the published version/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    await userEvent.click(within(group).getByRole("radio", { name: /^Off/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Draft saved.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body)).memory).toBe("off");
    // The published version's setting keeps its own control.
    expect(screen.getByRole("button", { name: "Save as a new version" })).toBeTruthy();
  });

  it("shows Kaiju's widening of memory as a pending change", async () => {
    stubApi({
      ...DRAFT_READ,
      "GET /v1/agents/a-1/draft/revisions": [
        200,
        {
          ...REVISIONS,
          held: [
            {
              ...REVISIONS.held[0],
              field: "memory",
              value: "all",
              classification: { direction: "widened", added: ["all"], removed: ["off"] },
            },
          ],
        },
      ],
    });
    render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Capabilities"));
    const pending = await within(panel("Capabilities")).findByRole("region", {
      name: "Pending changes",
    });
    expect(pending.textContent).toContain("From off to all.");
    expect(
      within(pending).getByRole("button", { name: "Confirm the change to Memory" }),
    ).toBeTruthy();
  });
});

describe("accessibility", () => {
  it("has no axe violations with revisions, a diff and a pending change", async () => {
    stubApi(DRAFT_READ);
    const { container } = render();
    await screen.findByRole("tabpanel", { name: "Overview" });
    await userEvent.click(tab("Capabilities"));
    await within(panel("Capabilities")).findByRole("region", { name: "Pending changes" });
    await userEvent.click(tab("History"));
    await userEvent.click(await screen.findByRole("button", { name: "Show changes: revision 3" }));
    await screen.findByRole("region", { name: "Changes to Instructions" });
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
