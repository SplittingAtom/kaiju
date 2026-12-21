// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  agentIdOfTab,
  agentTabId,
  isAgentTab,
  onAgentWithChatRequest,
  onOpenAgentRequest,
  requestAgentWithChat,
  requestOpenAgent,
} from "./agent-tabs";
import { readTabs, retainTabs, tabsKey, writeTabs } from "../chat/artifact-tabs";

const A = "0B6F1C9E-2D4A-4E7B-9C3F-1A2B3C4D5E6F";
const a = A.toLowerCase();

describe("agent builder tabs (KOBE-1035)", () => {
  it("names an agent's tab and reads it back, lowercased", () => {
    expect(agentTabId(A)).toBe(`agent:${a}`);
    expect(agentIdOfTab(agentTabId(A))).toBe(a);
    expect(isAgentTab(agentTabId(A))).toBe(true);
  });

  it("is no other tab's id", () => {
    expect(agentIdOfTab("agent:../x")).toBeNull();
    expect(agentIdOfTab(A)).toBeNull();
    expect(agentIdOfTab(`skill:${a}`)).toBeNull();
    expect(isAgentTab(`file:agent:${a}`)).toBe(false);
  });

  it("is remembered with its thread and kept when the artifact list doesn't name it", () => {
    const key = tabsKey("team", "thread");
    writeTabs(key, { open: [agentTabId(A)], active: agentTabId(A) });
    expect(readTabs(key)).toEqual({ open: [`agent:${a}`], active: `agent:${a}` });
    const tabs = { open: [agentTabId(A)], active: agentTabId(A) };
    expect(retainTabs(tabs, new Set())).toBe(tabs);
  });

  it("carries open requests from anywhere to the column, ignoring bad ones", () => {
    const open = vi.fn();
    const stop = onOpenAgentRequest(open);
    requestOpenAgent(A);
    window.dispatchEvent(new CustomEvent("kaiju:open-agent", { detail: { agentId: "x" } }));
    window.dispatchEvent(new CustomEvent("kaiju:open-agent"));
    stop();
    requestOpenAgent(A);
    expect(open.mock.calls).toEqual([[a]]);
  });

  it("carries Build with chat and Edit beside chat to the workspace", () => {
    const start = vi.fn();
    const stop = onAgentWithChatRequest(start);
    requestAgentWithChat({});
    requestAgentWithChat({ agentId: A, name: "Reporter" });
    window.dispatchEvent(
      new CustomEvent("kaiju:agent-with-chat", { detail: { agentId: "nope", name: "x" } }),
    );
    stop();
    expect(start.mock.calls).toEqual([[{}], [{ agentId: a, name: "Reporter" }]]);
  });
});
