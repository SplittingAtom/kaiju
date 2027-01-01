// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { noteTabId } from "../../lib/memory/note-tabs";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

/**
 * KOBE-1053 (MN-1): the Files panel's Memory section lists the member's notes from `/v1/memory`
 * with folders from their paths; a note opens read-only as a `note` tab in the canvas of
 * the conversation on screen, remembered with it; with memory off there is no Memory section.
 */
const NOTE = "0c0ffee0-0000-4000-8000-00000000000a";
let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  // KOBE-1129: Memory is its own Workspace Rail section, closed on a first visit.
  fake.railLayout = { open: ["projects", "my-files", "memory"], sizes: {} };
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
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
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
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    await waitFor(() =>
      expect(
        fake.requests.some((r) => r.method === "GET" && r.path.startsWith("/v1/memory?scope=user")),
      ).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(within(files).queryByRole("heading", { name: "Agent Notes" })).toBeNull();
  });

  it("edits a note in the editor and saves it through the memory API, not the file API (KOBE-1055)", async () => {
    fake.memoryNotes.push({ id: NOTE, scope: "user", path: "prefs.md", content: "tea\n" });
    openApp(fake, thread());
    const user = userEvent.setup();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "Open note prefs.md" }));
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    const content = await screen.findByLabelText("Edit prefs.md");
    const view = must(EditorView.findFromDOM(content as HTMLElement));
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "coffee\n" } }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved as version 2.")).toBeTruthy();
    // Nothing goes to the file API: the only write is the memory PUT (the Files panel's wake aside).
    const writes = fake.requests.filter(
      (r) => r.method !== "GET" && r.path !== "/v1/workspace/wake",
    );
    expect(writes.map((r) => [r.method, r.path, r.body])).toEqual([
      [
        "PUT",
        "/v1/memory",
        { scope: "user", path: "prefs.md", content: "coffee\n", expected_version: 1 },
      ],
    ]);
    expect(fake.memoryNotes[0]?.content).toBe("coffee\n");
  });

  it("opens a project note read-only for a member who may not change it (KOBE-1055)", async () => {
    fake.memoryNotes.push({
      id: NOTE,
      scope: "user",
      path: "team.md",
      content: "x",
      canEdit: false,
    });
    openApp(fake, thread());
    const user = userEvent.setup();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "Open note team.md" }));
    expect(
      await screen.findByText(/You can read this project's notes but not change them/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("closing a note tab or leaving the page with unsaved changes asks first, like a file tab (KOBE-1055)", async () => {
    fake.memoryNotes.push({ id: NOTE, scope: "user", path: "prefs.md", content: "tea\n" });
    openApp(fake, thread());
    const user = userEvent.setup();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "Open note prefs.md" }));
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    const content = await screen.findByLabelText("Edit prefs.md");
    const view = must(EditorView.findFromDOM(content as HTMLElement));
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "coffee\n" } }),
    );
    expect(await screen.findByText("Unsaved changes.")).toBeTruthy();

    // Leaving the page asks (the browser's own prompt).
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Cancel keeps the tab and the edits.
    const refuse = vi.fn(() => false);
    Object.defineProperty(window, "confirm", { value: refuse, configurable: true, writable: true });
    await user.click(screen.getByRole("button", { name: /^Close prefs\.md/ }));
    expect(refuse).toHaveBeenCalledWith("Discard your unsaved changes to prefs.md?");
    // KOBE-1132 (CT-4): an unsaved tab is named so.
    expect(screen.getByRole("tab", { name: "prefs.md, unsaved" })).toBeTruthy();
    expect(view.state.doc.toString()).toBe("coffee\n");

    // Confirm discards: the tab closes, nothing is saved, and the page no longer asks.
    Object.defineProperty(window, "confirm", {
      value: vi.fn(() => true),
      configurable: true,
      writable: true,
    });
    await user.click(screen.getByRole("button", { name: /^Close prefs\.md/ }));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /^prefs\.md/ })).toBeNull());
    expect(fake.requests.some((r) => r.method === "PUT")).toBe(false);
    const again = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(false);
    await user.click(within(mine).getByRole("button", { name: "Open note prefs.md" }));
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    const reopened = must(
      EditorView.findFromDOM((await screen.findByLabelText("Edit prefs.md")) as HTMLElement),
    );
    expect(reopened.state.doc.toString()).toBe("tea\n");
  });
});
