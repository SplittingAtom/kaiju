// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/artifact-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { requestOpenSkill, skillTabId } from "../../lib/skills/skill-tabs";
import { must } from "../../lib/testing/must";
import { composer, openApp, streaming } from "./testing";

/**
 * KOBE-963 (skill builder SB-2, SB-D1; KOBE-962 ac-3): the builder of a draft the agent creates
 * opens by itself in the artifact column of that conversation, focus staying in the composer; a
 * Skills page's "Open beside chat" opens one in the conversation on screen; both are remembered
 * with the conversation.
 */
const DRAFT = "8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b";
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
  await user.type(input, "make a skill{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  input.focus();
  return { runId, input };
}

describe("the builder opens by itself after the agent's first save", () => {
  it("opens the created draft's builder, keeps focus, and remembers it with the thread", async () => {
    const t = thread();
    openApp(fake, t);
    const { runId, input } = await liveRun(t);
    fake.emit(runId, "skill.draft_saved", {
      tool_call_id: "tc1",
      draft_id: DRAFT,
      name: "weekly-report",
      created: true,
    });
    await waitFor(() => expect(tabNames()).toEqual(["Skill draft*"]));
    expect(document.activeElement).toBe(input);
    const remembered = JSON.parse(must(localStorage.getItem(tabsKey(fake.teamId, t))));
    expect(remembered.open).toEqual([skillTabId(DRAFT)]);
  });

  it("opens nothing for a later save of a draft the run did not create", async () => {
    const t = thread();
    openApp(fake, t);
    const { runId } = await liveRun(t);
    fake.emit(runId, "skill.draft_saved", {
      tool_call_id: "tc1",
      draft_id: DRAFT,
      name: "weekly-report",
      created: false,
    });
    fake.emit(runId, "run.completed", {});
    await new Promise((r) => setTimeout(r, 50));
    expect(tabNames()).toEqual([]);
  });
});

describe("Open beside chat from a Skills page", () => {
  it("opens the builder in the conversation on screen", async () => {
    const t = thread();
    openApp(fake, t);
    await screen.findByText("hello");
    act(() => requestOpenSkill(DRAFT));
    await waitFor(() => expect(tabNames()).toEqual(["Skill draft*"]));
    expect(screen.getByRole("heading", { name: "Skill draft" })).toBeDefined();
  });
});
