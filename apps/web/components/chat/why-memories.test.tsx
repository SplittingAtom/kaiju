// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { takePrompt } from "../../lib/memory/workbench-api";
import { openApp } from "./testing";

/**
 * KOBE-958 (MW-9, §5.2): "Why these memories?" on an answer opens My memory › Workbench started
 * from the message it answered; only on your own conversation.
 */
let fake: FakeKaiju;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

const say = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const ask = (content: string) => ({ role: "user", content });

function answeredThread() {
  const thread = fake.addThread("Numbers");
  const u1 = fake.addEntry(thread, null, ask("What is 2+2?"));
  const a1 = fake.addEntry(thread, u1, say("Four."));
  const u2 = fake.addEntry(thread, a1, ask("And 3+3?"));
  fake.addEntry(thread, u2, say("Six."));
  const r1 = fake.addEndedRun(thread, u1);
  const r2 = fake.addEndedRun(thread, u2);
  return { thread, r1, r2 };
}

const links = () => screen.getAllByRole("link", { name: "Why these memories?" });

describe("Why these memories? (KOBE-958)", () => {
  it("links each answer to the Workbench with its run, handing over the message", async () => {
    const x = answeredThread();
    openApp(fake, x.thread);
    await waitFor(() => expect(links()).toHaveLength(2), { timeout: 4_000 });
    const [first, second] = links();
    expect(first?.getAttribute("href")).toBe(`/me/memory?tab=workbench&run=${x.r1}`);
    expect(second?.getAttribute("href")).toBe(`/me/memory?tab=workbench&run=${x.r2}`);
    // The click stashes the prompt for the Workbench (kept out of the address).
    second?.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(second as HTMLElement);
    expect(takePrompt(x.r2)).toBe("And 3+3?");
  });

  it("is not offered on a conversation shared with you", async () => {
    const x = answeredThread();
    const thread = fake.threads.get(x.thread);
    if (thread) Object.assign(thread, { read_only: true, visibility: "team", owner_name: "Ann" });
    openApp(fake, x.thread);
    await waitFor(
      () => expect(screen.getAllByRole("button", { name: "Good answer" })).toHaveLength(2),
      { timeout: 4_000 },
    );
    expect(screen.queryByRole("link", { name: "Why these memories?" })).toBeNull();
  });
});
