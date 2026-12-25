// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { openApp } from "../chat/testing";
import { COPY_CHANGED_AGAIN } from "./copy-note";

/**
 * KOBE-1056 (MN-6 B): Copy to My files, on a note's tab and on its ⋯ menu in the Files panel's
 * Memory section, writes the saved note as an ordinary file of My files named after the note,
 * asks before replacing one, says where the copy went, and leaves the note unchanged.
 */
const NOTE = "0c0ffee0-0000-4000-8000-00000000000a";
let fake: FakeKaiju;
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) =>
  b === undefined ? undefined : new TextDecoder().decode(b);

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  // KOBE-1129: Memory is its own Workspace Rail section, closed on a first visit.
  fake.railLayout = { open: ["projects", "my-files", "memory"], sizes: {} };
  vi.stubGlobal("fetch", fake.fetch);
  fake.memoryNotes.push({
    id: NOTE,
    scope: "user",
    path: "topics/markets.md",
    content: "# Markets\n\nVienna\n",
  });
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

async function openNoteTab(user: ReturnType<typeof userEvent.setup>) {
  const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
  const mine = await within(files).findByRole("group", { name: "My notes" });
  await user.click(within(mine).getByRole("button", { name: "topics" }));
  await user.click(within(mine).getByRole("button", { name: "Open note markets.md" }));
  await screen.findByRole("heading", { level: 2, name: "markets.md" });
  return { files, mine };
}

describe("Copy to My files", () => {
  it("copies the note from its tab, says where it went, opens the copy; the note is unchanged", async () => {
    openApp(fake, thread());
    const user = userEvent.setup();
    await openNoteTab(user);
    await user.click(await screen.findByRole("button", { name: "Copy to My files" }));
    expect(
      await screen.findByText("Copied to My files as markets.md. The note is unchanged."),
    ).toBeTruthy();
    expect(dec(fake.workspaceFiles.get("markets.md"))).toBe("# Markets\n\nVienna\n");
    expect(fake.workspaceSaves.at(-1)).toMatchObject({ path: "markets.md", base: "" });
    expect(fake.memoryNotes[0]?.content).toBe("# Markets\n\nVienna\n");
    expect(fake.requests.some((r) => r.method === "PUT" && r.path === "/v1/memory")).toBe(false);
    // The notice itself (the whole app has its own axe checks).
    const notice = document.querySelector("[data-kaiju-copy-note]") as HTMLElement;
    const found = await axe.run(notice, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() =>
      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toContain("markets.md"),
    );
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  it("asks before replacing a file of that name: Keep it leaves it, Replace copies over it", async () => {
    fake.workspaceFiles.set("markets.md", enc("old\n"));
    openApp(fake, thread());
    const user = userEvent.setup();
    await openNoteTab(user);
    await user.click(await screen.findByRole("button", { name: "Copy to My files" }));
    const ask = await screen.findByRole("alertdialog", {
      name: "My files already has markets.md. Replace it with this note?",
    });
    await user.click(within(ask).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(dec(fake.workspaceFiles.get("markets.md"))).toBe("old\n");

    await user.click(screen.getByRole("button", { name: "Copy to My files" }));
    const again = await screen.findByRole("alertdialog");
    // The file changes while the member decides: Replace is refused, never a silent overwrite.
    fake.workspaceFiles.set("markets.md", enc("newer\n"));
    const realSave = fake.fetch;
    let raced = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!raced && init?.method === "PUT" && url.includes("/v1/workspace/file?")) {
        raced = true;
        fake.workspaceFiles.set("markets.md", enc("newest\n"));
      }
      return realSave(input, init);
    });
    await user.click(within(again).getByRole("button", { name: "Replace" }));
    expect(await screen.findByText(COPY_CHANGED_AGAIN)).toBeTruthy();
    expect(dec(fake.workspaceFiles.get("markets.md"))).toBe("newest\n");
    await user.click(screen.getByRole("button", { name: "Replace" }));
    expect(
      await screen.findByText("Copied to My files as markets.md. The note is unchanged."),
    ).toBeTruthy();
    expect(dec(fake.workspaceFiles.get("markets.md"))).toBe("# Markets\n\nVienna\n");
  });

  it("copies from the note's ⋯ menu in the Memory section", async () => {
    openApp(fake, thread());
    const user = userEvent.setup();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "topics" }));
    await user.click(within(mine).getByRole("button", { name: "Actions for note markets.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy to My files" }));
    expect(
      await within(files).findByText("Copied to My files as markets.md. The note is unchanged."),
    ).toBeTruthy();
    expect(dec(fake.workspaceFiles.get("markets.md"))).toBe("# Markets\n\nVienna\n");
    // The tree lists again and shows the copy under My files.
    expect(await within(files).findByRole("treeitem", { name: /markets\.md/ })).toBeTruthy();
  });

  it("says so when the note is gone, and writes nothing", async () => {
    openApp(fake, thread());
    const user = userEvent.setup();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const mine = await within(files).findByRole("group", { name: "My notes" });
    await user.click(within(mine).getByRole("button", { name: "topics" }));
    fake.memoryNotes.splice(0, 1);
    await user.click(within(mine).getByRole("button", { name: "Actions for note markets.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy to My files" }));
    expect(await within(files).findByText("This memory file no longer exists.")).toBeTruthy();
    expect(fake.workspaceFiles.has("markets.md")).toBe(false);
  });
});
