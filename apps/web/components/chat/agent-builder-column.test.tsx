// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentTabId, requestAgentWithChat, requestOpenAgent } from "../../lib/agents/agent-tabs";
import { editAgentPrompt } from "../../lib/agents/from-conversation";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { composer, openApp, openThreads, streaming } from "./testing";

/**
 * KOBE-1035 (agent builder AGB-6, spec 5.4, 5.10, AB-5, AB-16): the builder tab opens by itself on
 * the agent's first save, focus staying in the composer, and is remembered with the conversation;
 * pages over the chat open it (Open beside chat) or start a conversation with it (Edit beside
 * chat); the edit_agent_draft card is built from the server's record: Agent draft saved / updated
 * with its builder, or a Proposed agent the member saves or discards.
 */
const AGENT = "8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b";
const FORGED = "11111111-2222-4333-8444-555555555555";
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tabNames = () =>
  screen
    .queryAllByRole("tab")
    .filter((t) => t.closest("[role='tablist']")?.getAttribute("aria-label") !== "Agent editor")
    .map((t) => `${t.textContent}${t.getAttribute("aria-selected") === "true" ? "*" : ""}`);

function thread() {
  const t = fake.addThread("Weekly report");
  const u = fake.addEntry(t, null, { role: "user", content: "hi" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hello" }] });
  return t;
}

async function liveRun(t: string) {
  const user = userEvent.setup();
  const input = await composer();
  await user.type(input, "build an agent{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  input.focus();
  return { runId, input };
}

/** A recorded thread with one edit_agent_draft call whose (sandbox-relayed) result is `result`. */
function recorded(result: Record<string, unknown>) {
  const t = fake.addThread("Close helper");
  const prompt = fake.addEntry(t, null, { role: "user", content: "Build it" });
  const call = fake.addEntry(t, prompt, {
    role: "assistant",
    content: [{ type: "toolCall", id: "tc1", name: "edit_agent_draft", arguments: {} }],
  });
  const res = fake.addEntry(t, call, {
    role: "toolResult",
    toolCallId: "tc1",
    toolName: "edit_agent_draft",
    content: [{ type: "text", text: JSON.stringify(result) }],
    isError: false,
  });
  fake.addEntry(t, res, { role: "assistant", content: [{ type: "text", text: "Done." }] });
  return t;
}

describe("the tab opens on the first save (AC)", () => {
  it("opens the created draft's tab, keeps focus, and remembers it with the thread", async () => {
    const t = thread();
    openApp(fake, t);
    const { runId, input } = await liveRun(t);
    fake.emit(runId, "agent.draft_saved", {
      tool_call_id: "tc1",
      agent_id: AGENT,
      name: "Reporter",
      status: "created",
    });
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    expect(document.activeElement).toBe(input);
    const remembered = JSON.parse(must(localStorage.getItem(tabsKey(fake.teamId, t))));
    expect(remembered.open).toEqual([agentTabId(AGENT)]);
  });

  it("opens nothing for an update or a proposal", async () => {
    const t = thread();
    openApp(fake, t);
    const { runId } = await liveRun(t);
    fake.emit(runId, "agent.draft_saved", {
      tool_call_id: "tc1",
      agent_id: AGENT,
      name: "Reporter",
      status: "updated",
    });
    fake.emit(runId, "agent.draft_saved", {
      tool_call_id: "tc2",
      name: "Reporter",
      status: "proposal",
      proposal: { frontmatter: { name: "Reporter" }, prompt: "Report.", memory: null },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(tabNames()).toEqual([]);
  });

  it("opens from a page over the chat (Open beside chat)", async () => {
    const t = thread();
    openApp(fake, t);
    await screen.findByText("hello");
    act(() => requestOpenAgent(AGENT));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
  });
});

describe("Edit beside chat / Build with chat (spec 5.4)", () => {
  it("starts a Kaiju conversation with the request in its composer and the agent's tab", async () => {
    fake.runnableAgents.push({
      id: "a-kaiju",
      scope: "gallery",
      galleryKey: "kaiju",
      name: "Kaiju",
      model: null,
    });
    const t = thread();
    openApp(fake, t);
    await screen.findByText("hello");
    act(() => requestAgentWithChat({ agentId: AGENT, name: "Reporter" }));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    const input = await composer();
    await waitFor(() => expect(input.value).toBe(editAgentPrompt({ id: AGENT, name: "Reporter" })));
    expect(screen.queryByText("hello")).toBeNull();
  });

  it("shows the agent's tab also when the chat was on a new conversation (KOBE-1214)", async () => {
    fake.runnableAgents.push({
      id: "a-kaiju",
      scope: "gallery",
      galleryKey: "kaiju",
      name: "Kaiju",
      model: null,
    });
    openApp(fake);
    await composer();
    act(() => requestAgentWithChat({ agentId: AGENT, name: "Reporter" }));
    const input = await composer();
    await waitFor(() => expect(input.value).toBe(editAgentPrompt({ id: AGENT, name: "Reporter" })));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    const t = must([...fake.threads.keys()][0]);
    const remembered = JSON.parse(must(localStorage.getItem(tabsKey(fake.teamId, t))));
    expect(remembered.open).toEqual([agentTabId(AGENT)]);
  });

  it("an existing conversation opened from a new one keeps its own tabs (KOBE-1214)", async () => {
    const t = thread();
    const other = fake.addThread("No tabs");
    localStorage.setItem(
      tabsKey(fake.teamId, t),
      JSON.stringify({ open: [agentTabId(AGENT)], active: agentTabId(AGENT) }),
    );
    openApp(fake);
    await composer();
    act(() => requestOpenAgent(FORGED));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    const user = userEvent.setup();
    const choose = async (title: string) => {
      await openThreads();
      await user.click(await screen.findByRole("button", { name: title }));
    };
    await choose("No tabs");
    await waitFor(() => expect(screen.getByRole("heading", { name: "No tabs" })).toBeTruthy());
    await waitFor(() => expect(tabNames()).toEqual([]));
    await user.click(must(screen.getAllByRole("button", { name: "New conversation" })[0]));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "No tabs" })).toBeNull());
    await choose("Weekly report");
    await screen.findByText("hello");
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    const open = (id: string) =>
      (
        JSON.parse(localStorage.getItem(tabsKey(fake.teamId, id)) ?? '{"open":[]}') as {
          open: string[];
        }
      ).open;
    expect(open(t)).toEqual([agentTabId(AGENT)]);
    expect(open(other)).toEqual([]);
  });

  it("says why when the Workspace has no Kaiju agent", async () => {
    const t = thread();
    openApp(fake, t);
    await screen.findByText("hello");
    act(() => requestAgentWithChat({}));
    expect(
      await screen.findByText(/Couldn't start a conversation to build the agent: .*Kaiju agent/),
    ).toBeTruthy();
  });
});

describe("the edit_agent_draft card (built from the server's record)", () => {
  it("names the saved draft the server recorded and opens it beside the chat", async () => {
    const t = recorded({ agent_id: FORGED, created: true });
    fake.agentDraftSaves.set(t, [
      { tool_call_id: "tc1", agent_id: AGENT, name: "Reporter", status: "created" },
    ]);
    openApp(fake, t);
    expect(await screen.findByText("Agent draft saved: Reporter")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open beside chat: Reporter" }));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    const remembered = JSON.parse(must(localStorage.getItem(tabsKey(fake.teamId, t))));
    expect(remembered.open).toEqual([agentTabId(AGENT)]);
  });

  it("offers Review in builder for an update", async () => {
    const t = recorded({});
    fake.agentDraftSaves.set(t, [
      { tool_call_id: "tc1", agent_id: AGENT, name: "Reporter", status: "updated" },
    ]);
    openApp(fake, t);
    expect(await screen.findByText("Agent draft updated: Reporter")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review in builder: Reporter" })).toBeTruthy();
  });

  it("shows a proposal before anything is saved; Save draft creates it and opens it", async () => {
    const t = recorded({});
    fake.agentDraftSaves.set(t, [
      {
        tool_call_id: "tc1",
        name: "Regional reporter",
        status: "proposal",
        proposal: {
          frontmatter: {
            name: "Regional reporter",
            description: "Writes regional summaries",
            tools: { allow: ["read"] },
            connectors: ["jira"],
          },
          prompt: "Write regional summaries in British English.",
          memory: null,
        },
      },
    ]);
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (url === "/v1/agents" && init.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({ agent: { id: AGENT, name: "Regional reporter", revision: 1 } }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return fake.fetch(url, init);
    });
    const { container } = openApp(fake, t);
    const card = await screen.findByRole("region", { name: "Proposed agent: Regional reporter" });
    expect(card.textContent).toContain("Nothing is saved yet");
    expect(card.textContent).toContain("Writes regional summaries");
    expect(card.textContent).toContain("jira");
    expect(card.textContent).toContain("read");
    await expectNoAxeViolations(container);
    await userEvent.click(within(card).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(tabNames()).toEqual(["Agent draft*"]));
    expect(posts).toEqual([
      {
        scope: "personal",
        frontmatter: expect.objectContaining({ name: "Regional reporter" }),
        prompt: "Write regional summaries in British English.",
      },
    ]);
    expect(card.textContent).toContain("Saved as your personal draft.");
    expect(within(card).queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("discards a proposal without saving, and remembers it", async () => {
    const t = recorded({});
    fake.agentDraftSaves.set(t, [
      {
        tool_call_id: "tc1",
        name: "Reporter",
        status: "proposal",
        proposal: { frontmatter: { name: "Reporter" }, prompt: "Report.", memory: null },
      },
    ]);
    openApp(fake, t);
    const card = await screen.findByRole("region", { name: "Proposed agent: Reporter" });
    await userEvent.click(within(card).getByRole("button", { name: "Discard" }));
    expect(card.textContent).toContain("Discarded. Nothing was saved.");
    cleanup();
    openApp(fake, t);
    const again = await screen.findByRole("region", { name: "Proposed agent: Reporter" });
    expect(within(again).queryByRole("button", { name: "Save draft" })).toBeNull();
  });
});
