// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentTabId, requestAgentWithChat, requestOpenAgent } from "../../lib/agents/agent-tabs";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { noteTabId, requestOpenNote } from "../../lib/memory/note-tabs";
import { requestOpenSkill, skillTabId } from "../../lib/skills/skill-tabs";
import { composer, openApp } from "./testing";

/**
 * KOBE-1214: a page over the chat can be used before the chat under it is ready. What it asks to
 * open beside the chat then shows all the same: asked before the Workspace is read (nothing of the
 * chat is mounted), or while the conversation is still opening.
 */
const ID = "8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b";
const KINDS = [
  ["skill", () => requestOpenSkill(ID), skillTabId(ID)],
  ["agent", () => requestOpenAgent(ID), agentTabId(ID)],
  ["note", () => requestOpenNote(ID), noteTabId(ID)],
] as const;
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

/** Holds the answers to `path` until the returned function is called. */
function hold(path: string): () => Promise<void> {
  const answer = fake.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(fake, "fetch").mockImplementation(async (input, init) => {
    if (String(input).includes(path)) await held;
    return answer(input, init);
  });
  return () => act(async () => release());
}

function thread() {
  const t = fake.addThread("Weekly report");
  const u = fake.addEntry(t, null, { role: "user", content: "hi" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hello" }] });
  return t;
}

/** The canvas's open tabs, by their DOM ids. */
const tabs = () =>
  [
    ...document.querySelectorAll(
      "#kaiju-canvas [role='tablist'] > * [role='tab'], #kaiju-canvas [role='tablist'] > [role='tab']",
    ),
  ].length;
const remembered = (t: string) =>
  (
    JSON.parse(localStorage.getItem(tabsKey(fake.teamId, t)) ?? '{"open":[]}') as {
      open: string[];
    }
  ).open;

describe.each(KINDS)("a %s", (_, request, tab) => {
  it("before the Workspace is read, over an existing conversation", async () => {
    const t = thread();
    const release = hold("/v1/me/teams");
    openApp(fake, t);
    act(request);
    await release();
    await screen.findByText("hello");
    await waitFor(() => expect(remembered(t)).toEqual([tab]));
    await waitFor(() => expect(tabs()).toBeGreaterThan(0));
  });

  it("while the conversation is still opening", async () => {
    const t = thread();
    const release = hold(`/v1/threads/${t}?`);
    openApp(fake, t);
    await screen.findByPlaceholderText("Opening the conversation…");
    act(request);
    await release();
    await screen.findByText("hello");
    await waitFor(() => expect(remembered(t)).toEqual([tab]));
    await waitFor(() => expect(tabs()).toBeGreaterThan(0));
  });

  it("before the Workspace is read, over a new conversation", async () => {
    const release = hold("/v1/me/teams");
    openApp(fake);
    act(request);
    await release();
    await composer();
    await waitFor(() => expect(tabs()).toBeGreaterThan(0));
  });

  it("as soon as a new conversation is there", async () => {
    openApp(fake);
    await waitFor(() => expect(document.querySelector("textarea")).not.toBeNull());
    act(request);
    await composer();
    await waitFor(() => expect(tabs()).toBeGreaterThan(0));
  });
});

describe("Edit beside chat", () => {
  it.each(["an existing", "a new"])(
    "before the Workspace is read, over %s conversation",
    async (under) => {
      fake.runnableAgents.push({
        id: "a-kaiju",
        scope: "gallery",
        galleryKey: "kaiju",
        name: "Kaiju",
        model: null,
      });
      const t = under === "a new" ? undefined : thread();
      const release = hold("/v1/me/teams");
      openApp(fake, t);
      act(() => requestAgentWithChat({ agentId: ID, name: "Reporter" }));
      await release();
      await waitFor(() => expect(fake.threads.size).toBe(t === undefined ? 1 : 2));
      const made = [...fake.threads.keys()].find((id) => id !== t) ?? "";
      await waitFor(() => expect(tabs()).toBeGreaterThan(0));
      await waitFor(() => expect(tabs()).toBeGreaterThan(0));
      await waitFor(() => expect(remembered(made)).toEqual([agentTabId(ID)]));
    },
  );
});
