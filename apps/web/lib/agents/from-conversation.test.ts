import { describe, expect, it, vi } from "vitest";
import type { ChatApi } from "../chat/api";
import {
  FROM_CONVERSATION_AGENT_PROMPT,
  IN_THREAD_AGENT_PROMPT,
  startAgentConversation,
  startAgentInThread,
} from "./from-conversation";

/** KOBE-1034 (agent builder 5.4, AB-16): the agent-creator requests and the read-only fallback. */
function fakeApi(agents: { id: string; galleryKey?: string }[]) {
  const api = {
    runnableAgents: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: agents.map((a) => ({ ...a, scope: "gallery", name: a.id, model: null })),
    })),
    createThread: vi.fn(async () => ({ ok: true, status: 201, data: { threadId: "w-1" } })),
    sendMessage: vi.fn(async () => ({ ok: true, status: 201, data: {} })),
    getThread: vi.fn(),
  };
  return api as typeof api & ChatApi;
}

describe("agent-creator requests", () => {
  it("name agent-creator; the conversation one asks for setup only and a reviewed proposal", () => {
    expect(IN_THREAD_AGENT_PROMPT).toMatch(/agent-creator/);
    expect(IN_THREAD_AGENT_PROMPT).toMatch(/agent draft/);
    expect(FROM_CONVERSATION_AGENT_PROMPT).toMatch(/agent-creator/);
    expect(FROM_CONVERSATION_AGENT_PROMPT).toMatch(/setup/);
    expect(FROM_CONVERSATION_AGENT_PROMPT).toMatch(/review before anything is saved/);
    expect(FROM_CONVERSATION_AGENT_PROMPT).toMatch(/never file contents or tool results/);
  });

  it("prefills this thread's composer with the request for the kind", () => {
    const prefill = vi.fn();
    startAgentInThread({ prefill }, "t-1", "interview");
    startAgentInThread({ prefill }, "t-1", "conversation");
    expect(prefill.mock.calls).toEqual([
      ["t-1", IN_THREAD_AGENT_PROMPT],
      ["t-1", FROM_CONVERSATION_AGENT_PROMPT],
    ]);
  });
});

describe("startAgentConversation (a conversation the member can only read)", () => {
  it("opens a Kaiju conversation with the interview request, copying nothing and sending nothing", async () => {
    const api = fakeApi([{ id: "a-team" }, { id: "a-kaiju", galleryKey: "kaiju" }]);
    const prefill = vi.fn();
    const res = await startAgentConversation({ api, prefill }, { title: "Monthly close" });
    expect(res).toEqual({ ok: true, status: 201, data: { threadId: "w-1" } });
    expect(api.createThread).toHaveBeenCalledWith("Agent from: Monthly close", null, {
      agentId: "a-kaiju",
      test: false,
    });
    expect(prefill).toHaveBeenCalledWith("w-1", IN_THREAD_AGENT_PROMPT);
    expect(api.getThread).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("refuses when the team has no Kaiju agent", async () => {
    const api = fakeApi([{ id: "a-team" }]);
    const res = await startAgentConversation({ api, prefill: vi.fn() }, { title: "T" });
    expect(res.ok).toBe(false);
    expect(api.createThread).not.toHaveBeenCalled();
  });
});
