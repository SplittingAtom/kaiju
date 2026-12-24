// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { composer, openApp, streaming } from "./testing";

/** The "Note saved" chip and its Undo (KOBE-158, ac-1) in the chat over the fake server. */
let fake: FakeKaiju;
const DOC = "00000000-0000-4000-8000-0000000d0c01";

beforeEach(() => {
  sessionStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function remembered(extra: Record<string, unknown>, path = "prefs.md") {
  const t = fake.addThread("Notes");
  openApp(fake, t);
  const user = userEvent.setup();
  await user.type(await composer(), "remember this{Enter}");
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const runId = must(fake.activeRun(t)).run_id;
  await streaming(fake, runId);
  fake.emit(runId, "memory.updated", {
    scope: "user",
    memory_doc_id: DOC,
    path,
    version: 2,
    ...extra,
  });
  await screen.findByText(/Note saved/);
  return user;
}

/** The chip's own calls: the Files panel's Memory section also reads (GET, KOBE-1053). */
const memoryCalls = () =>
  fake.requests.filter((r) => r.path.startsWith("/v1/memory") && r.method !== "GET");

/** The chip's Open (the Files panel's Memory section has its own "Open note" rows). */
const chipButton = () =>
  within(screen.getByText(/Note saved/)).getByRole<HTMLButtonElement>("button", {
    name: "Open note prefs.md",
  });

describe("Note saved chip", () => {
  it("Undo restores the prior version of an edited doc", async () => {
    const user = await remembered({ previous_version: 1 });
    await user.click(screen.getByRole("button", { name: /Undo memory update prefs\.md/ }));
    await screen.findByText("Undone.");
    expect(memoryCalls()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: `/v1/memory/${DOC}/restore`,
        team: fake.teamId,
        body: { version: 1 },
      }),
    ]);
    expect(screen.queryByRole("button", { name: /Undo memory update/ })).toBeNull();
  });

  it("Undo of a write that created the doc deletes it", async () => {
    const user = await remembered({});
    await user.click(screen.getByRole("button", { name: /Undo memory update/ }));
    await screen.findByText("Undone.");
    expect(memoryCalls().map((r) => `${r.method} ${r.path}`)).toEqual([`DELETE /v1/memory/${DOC}`]);
  });

  it("a failed Undo says so and can be tried again", async () => {
    const user = await remembered({ previous_version: 1 });
    fake.failNext.set(
      `POST /v1/memory/${DOC}/restore`,
      new Response(JSON.stringify({ code: "memory_disabled", message: "off" }), { status: 403 }),
    );
    await user.click(screen.getByRole("button", { name: /Undo memory update/ }));
    await screen.findByText(/Memory is turned off for this workspace/);
    await user.click(screen.getByRole("button", { name: /Undo memory update/ }));
    await screen.findByText("Undone.");
  });

  it("shows the agent's path as plain text with invisible characters escaped", async () => {
    await remembered({ previous_version: 1 }, "a‮b<img src=x>.md");
    const chip = screen.getByText(/Note saved/);
    expect(chip.textContent).toContain("a\\u202eb<img src=x>.md");
    expect(chip.querySelector("img")).toBeNull();
  });

  it("Open opens the saved note's tab beside the conversation (KOBE-1054)", async () => {
    fake.memoryNotes.push({ id: DOC, scope: "user", path: "prefs.md", content: "# Prefs\n\nTea" });
    const user = await remembered({ previous_version: 1 });
    const open = chipButton();
    await waitFor(() => expect(open.disabled).toBe(false));
    await user.click(open);
    expect(await screen.findByRole("heading", { name: "Prefs" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toContain("prefs.md"),
    );
  });

  it("Open is disabled with the reason once Undo deleted the note (KOBE-1054)", async () => {
    fake.memoryNotes.push({ id: DOC, scope: "user", path: "prefs.md", content: "x" });
    const user = await remembered({});
    const open = chipButton;
    await waitFor(() => expect(open().disabled).toBe(false));
    await user.click(screen.getByRole("button", { name: /Undo memory update/ }));
    await screen.findByText("Undone.");
    await waitFor(() => expect(open().disabled).toBe(true));
    expect(screen.getByText("Not in your notes: deleted, or not saved yet.")).toBeTruthy();
  });

  it("Open is disabled when notes are turned off (KOBE-1054)", async () => {
    fake.memoryOff.add("user");
    await remembered({ previous_version: 1 });
    expect(await screen.findByText("Notes are turned off here.")).toBeTruthy();
    expect(chipButton().disabled).toBe(true);
  });

  it("a project note in a conversation outside any project cannot be opened (KOBE-1054)", async () => {
    await remembered({ previous_version: 1, scope: "project" });
    expect(
      await screen.findByText("This conversation is not in that note's project."),
    ).toBeTruthy();
  });
});
