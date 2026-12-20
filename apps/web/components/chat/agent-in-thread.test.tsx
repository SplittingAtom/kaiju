// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import {
  FROM_CONVERSATION_AGENT_PROMPT,
  IN_THREAD_AGENT_PROMPT,
} from "../../lib/agents/from-conversation";
import { chatRequests, composer, openApp, openRowMenu } from "./testing";

/**
 * KOBE-1034 (agent builder 5.4): "Build an agent" (`/agent`) and "Make an agent from this
 * conversation" run the agent-creator interview in the current conversation: the request lands in
 * this thread's composer, unsent, and no new conversation is made.
 */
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

const created = () =>
  chatRequests(fake, "POST").filter(
    (r) => r.path === "/v1/threads" || r.path.endsWith("/messages"),
  );

describe("agent-creator in the current conversation (KOBE-1034)", () => {
  it.each([
    ["Build an agent", IN_THREAD_AGENT_PROMPT],
    ["Make an agent from this conversation", FROM_CONVERSATION_AGENT_PROMPT],
  ])("%s puts the request in this thread's composer and sends nothing", async (item, prompt) => {
    const t = fake.addThread("Monthly close");
    fake.addEntry(t, null, { role: "user", content: "close March" });
    openApp(fake, t);
    const box = await composer();
    const menu = await openRowMenu("Actions for Monthly close");
    await userEvent.setup().click(within(menu).getByRole("menuitem", { name: item }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(prompt));
    expect(created()).toEqual([]);
    expect(screen.getAllByText(/review it and send it/).length).toBeGreaterThan(0);
  });
});
