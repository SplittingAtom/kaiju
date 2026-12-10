// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { IN_THREAD_SKILL_PROMPT } from "../../lib/skills/from-conversation";
import { chatRequests, composer, openApp, openRowMenu } from "./testing";

/**
 * KOBE-962 ac-3 (skill builder SB-11): "Make a skill from this" runs the skill-creator interview
 * in the current conversation: the request lands in this thread's composer, unsent, and no new
 * conversation is made.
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

describe("Make a skill from this, in the current conversation (KOBE-962)", () => {
  it("puts the request in this thread's composer and sends nothing", async () => {
    const t = fake.addThread("Monthly close");
    fake.addEntry(t, null, { role: "user", content: "close March" });
    openApp(fake, t);
    const box = await composer();
    const menu = await openRowMenu("Actions for Monthly close");
    await userEvent
      .setup()
      .click(within(menu).getByRole("menuitem", { name: "Make a skill from this" }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(IN_THREAD_SKILL_PROMPT));
    expect(created()).toEqual([]);
    expect(IN_THREAD_SKILL_PROMPT).toMatch(/skill-creator/);
    expect(IN_THREAD_SKILL_PROMPT).toMatch(/skill draft/);
    expect(screen.getAllByText(/review it and send it/).length).toBeGreaterThan(0);
  });

  it("opens another of the member's threads with the request in its composer", async () => {
    const t = fake.addThread("Monthly close");
    const other = fake.addThread("Other");
    openApp(fake, other);
    await composer();
    const menu = await openRowMenu("Actions for Monthly close");
    await userEvent
      .setup()
      .click(within(menu).getByRole("menuitem", { name: "Make a skill from this" }));
    await waitFor(() => expect(window.location.search).toBe(`?thread=${t}`));
    await waitFor(async () =>
      expect(((await composer()) as HTMLTextAreaElement).value).toBe(IN_THREAD_SKILL_PROMPT),
    );
    expect(created()).toEqual([]);
  });
});
