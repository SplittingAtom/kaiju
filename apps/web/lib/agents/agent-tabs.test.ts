// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  agentIdOfTab,
  agentTabId,
  isAgentTab,
  openBesideAgent,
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

  it("keeps a request made before the workspace listens, for the first listener only", () => {
    // A page loaded by its address shows the panel before the workspace (and its listener)
    // mounts: Build with chat clicked then must still start the conversation (KOBE-1037).
    requestAgentWithChat({ agentId: A, name: "Reporter" });
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = onAgentWithChatRequest(first);
    const stopSecond = onAgentWithChatRequest(second);
    stopFirst();
    stopSecond();
    expect(first.mock.calls).toEqual([[{ agentId: a, name: "Reporter" }]]);
    expect(second).not.toHaveBeenCalled();
  });

  it("drops a request nobody took within a minute", () => {
    vi.useFakeTimers();
    try {
      requestAgentWithChat({});
      vi.advanceTimersByTime(61_000);
      const start = vi.fn();
      onAgentWithChatRequest(start)();
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("openBesideAgent (KOBE-1039, AB-9)", () => {
  const A = agentTabId("0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f");
  const B = agentTabId("1b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f");
  const SKILL = "skill:2b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

  it("opens the skill builder right after the active agent tab, and makes it active", () => {
    expect(openBesideAgent({ open: ["x", A, "y"], active: A }, SKILL, 20)).toEqual({
      open: ["x", A, SKILL, "y"],
      active: SKILL,
    });
  });

  it("else after the last agent tab; else at the end", () => {
    expect(openBesideAgent({ open: [A, "x", B, "y"], active: "y" }, SKILL, 20).open).toEqual([
      A,
      "x",
      B,
      SKILL,
      "y",
    ]);
    expect(openBesideAgent({ open: ["x"], active: "x" }, SKILL, 20)).toEqual({
      open: ["x", SKILL],
      active: SKILL,
    });
  });

  it("activates a skill tab already open, and keeps at most max (never dropping the new one)", () => {
    expect(openBesideAgent({ open: [A, SKILL], active: A }, SKILL, 20)).toEqual({
      open: [A, SKILL],
      active: SKILL,
    });
    expect(openBesideAgent({ open: ["x", A], active: A }, SKILL, 2)).toEqual({
      open: [A, SKILL],
      active: SKILL,
    });
  });
});

describe("openBesideAgent trimming (KOBE-1039)", () => {
  const A = agentTabId("0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f");
  const SKILL = "skill:2b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
  it("keeps the agent tab it opens beside, and returns the same tabs when nothing changes", () => {
    expect(openBesideAgent({ open: [A, "x"], active: A }, SKILL, 2)).toEqual({
      open: [A, SKILL],
      active: SKILL,
    });
    const same = { open: [A, SKILL], active: SKILL };
    expect(openBesideAgent(same, SKILL, 20)).toBe(same);
  });
});
