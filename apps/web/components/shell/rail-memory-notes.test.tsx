// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/artifact-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { noteTabId } from "../../lib/memory/note-tabs";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

/**
 * KOBE-1053 (MN-1): the Files panel's Memory section lists the member's notes from `/v1/memory`
 * with folders from their paths; a note opens read-only as a `note` tab in the artifact column of
 * the conversation on screen, remembered with it; with memory off there is no Memory section.
 */
const NOTE = "0c0ffee0-0000-4000-8000-00000000000a";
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

function thread() {
  const t = fake.addThread("Trip planning");
  const u = fake.addEntry(t, null, { role: "user", content: "hi" });
  fake.addEntry(t, u, { role: "assistant", content: [{ type: "text", text: "hello" }] });
  return t;
}

describe("Memory in the Files panel", () => {
  it("opens a note from My notes as a read-only tab, remembered with the thread", async () => {
    fake.memoryNotes.push(
      { id: NOTE, scope: "user", path: "topics/trips/markets.md", content: "# Markets\n\nVienna" },
      {
        id: "0c0ffee0-0000-4000-8000-00000000000b",
        scope: "user",
        path: "MEMORY.md",
        content: "- [Markets](topics/trips/markets.md)",
      },
    );
    const t = thread();
    openApp(fake, t);
    const user = userEvent.setup();
    const files = await screen.findByRole("region", { name: "Files" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "topics" }));
    await user.click(within(mine).getByRole("button", { name: "trips" }));
    await user.click(within(mine).getByRole("button", { name: "Open note markets.md" }));
    expect(await screen.findByRole("heading", { name: "Markets" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["markets.md"]),
    );
    expect(screen.getByText("My notes · topics/trips/markets.md · version 1")).toBeTruthy();
    expect(
      within(mine)
        .getByRole("button", { name: "Open note markets.md" })
        .getAttribute("aria-current"),
    ).toBe("true");
    const remembered = JSON.parse(must(localStorage.getItem(tabsKey(fake.teamId, t))));
    expect(remembered.open).toEqual([noteTabId(NOTE)]);
  });

  it("shows no Memory section when memory is off", async () => {
    fake.memoryOff.add("user");
    openApp(fake, thread());
    const files = await screen.findByRole("region", { name: "Files" });
    await waitFor(() =>
      expect(
        fake.requests.some((r) => r.method === "GET" && r.path.startsWith("/v1/memory?scope=user")),
      ).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(within(files).queryByRole("heading", { name: "Memory" })).toBeNull();
  });
});
