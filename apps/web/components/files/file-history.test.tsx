// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { getChunks } from "@codemirror/merge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/artifact-tabs";
import { ARTIFACT_FRAME_SANDBOX } from "../../lib/chat/artifacts";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { sha256Hex } from "../../lib/files/editor";
import { versionFrameUrl } from "../../lib/files/preview";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

/**
 * KOBE-877 (html-iteration HI4, HI6, HI9): a saved file's History lists its versions newest first
 * with what made each one, when and the size change; two versions compare in the review's tabs
 * (an HTML version renders only in the server's version frame); Restore writes a new version and
 * the editor shows it; a committed proposal's version names the proposal.
 */
let fake: FakeKaiju;
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
const PROPOSAL_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  const settings = (window as unknown as { happyDOM?: { settings: Record<string, boolean> } })
    .happyDOM?.settings;
  if (settings) {
    settings.disableIframePageLoading = true;
    settings.handleDisabledFileLoadingAsSuccess = true;
  }
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function threadWithFile(path: string, content: string, withProposal = false) {
  fake.workspaceFiles.set(path, enc(content));
  const thread = fake.addThread("Page");
  const u = fake.addEntry(thread, null, { role: "user", content: "Tidy" });
  if (withProposal) {
    const call = fake.addEntry(thread, u, {
      role: "assistant",
      content: [{ type: "toolCall", id: "pe1", name: "propose_file_edit", arguments: {} }],
    });
    fake.addEntry(thread, call, {
      role: "toolResult",
      toolCallId: "pe1",
      toolName: "propose_file_edit",
      content: [{ type: "text", text: '{"ok":true,"status":"awaiting_user"}' }],
      isError: false,
    });
  } else {
    fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  }
  const tab = `file:${path}`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  return thread;
}

async function editorView(label: string): Promise<EditorView> {
  const content = await screen.findByLabelText(label);
  return must(EditorView.findFromDOM(content as HTMLElement));
}

/** Raw, replace the text, Save. */
async function saveAs(user: ReturnType<typeof userEvent.setup>, name: string, text: string) {
  const view = await editorView(`Edit ${name}`);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved.")).toBeTruthy();
}

describe("History (877 ac-2, ac-3)", () => {
  it("lists versions newest first, compares two in tabs, and restores one as a new version", async () => {
    openApp(fake, threadWithFile("notes.md", "# Draft\n"));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "Raw" }));
    await saveAs(user, "notes.md", "# Plan\n");
    await saveAs(user, "notes.md", "# Plan\n\nShip it.\n");

    await user.click(screen.getByRole("button", { name: "History" }));
    const history = await screen.findByRole("region", { name: "History of notes.md" });
    const list = await within(history).findByRole("list", { name: "Versions of notes.md" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^You savedVersion 3 · .* · \+10 bytes$/),
      expect.stringMatching(/^You savedVersion 2 · .* · −1 byte$/),
      expect.stringMatching(/^Before reviewVersion 1 · .* · First version$/),
    ]);

    // Compare: two chosen, the newer is the New version; Markdown renders in the tabs.
    await user.click(within(history).getByRole("checkbox", { name: "Version 1" }));
    await user.click(within(history).getByRole("checkbox", { name: "Version 3" }));
    await user.click(within(history).getByRole("button", { name: "Compare" }));
    const compare = await screen.findByRole("region", {
      name: "Version 3 compared with version 1",
    });
    expect(
      within(compare)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["New version", "Diffs", "Old version"]);
    // KOBE-920 ac-2: Compare still opens on New version (only proposals open on Diffs).
    expect(
      within(compare)
        .getAllByRole("tab")
        .map((t) => t.getAttribute("aria-selected")),
    ).toEqual(["true", "false", "false"]);
    expect(within(compare).getByRole("heading", { name: "Plan" })).toBeTruthy();
    await user.click(within(compare).getByRole("tab", { name: "Diffs" }));
    const diff = await editorView("Changes from version 1 to version 3 of notes.md");
    await waitFor(() => expect(getChunks(diff.state)?.chunks.length).toBeGreaterThan(0));
    expect(within(compare).queryByRole("button", { name: "Accept change" })).toBeNull();
    await user.click(within(compare).getByRole("tab", { name: "Old version" }));
    expect(within(compare).getByRole("heading", { name: "Draft" })).toBeTruthy();
    await user.click(within(compare).getByRole("button", { name: "Back to History" }));

    // Restore version 1: a new version, the file shows it, nothing earlier changes.
    const again = await screen.findByRole("region", { name: "History of notes.md" });
    await user.click(within(again).getByRole("checkbox", { name: "Version 3" }));
    expect(
      (within(again).getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await user.click(within(again).getByRole("button", { name: "Restore" }));
    expect(
      await within(again).findByText("Restored version 1 as the newest version."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        within(again)
          .getAllByRole("listitem")
          .map((r) => r.textContent),
      ).toEqual([
        expect.stringMatching(/^You restored an earlier versionVersion 4 /),
        expect.stringMatching(/^You saved/),
        expect.stringMatching(/^You saved/),
        expect.stringMatching(/^Before review/),
      ]),
    );
    expect(fake.workspaceFiles.get("notes.md")).toEqual(enc("# Draft\n"));
  });

  it("renders compared HTML versions only in the version frame, never srcdoc", async () => {
    openApp(fake, threadWithFile("page.html", "<h1>One</h1>\n"));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "Raw" }));
    await saveAs(user, "page.html", "<h1>Two</h1>\n");
    await user.click(screen.getByRole("button", { name: "History" }));
    const history = await screen.findByRole("region", { name: "History of page.html" });
    await user.click(await within(history).findByRole("checkbox", { name: "Version 1" }));
    await user.click(within(history).getByRole("checkbox", { name: "Version 2" }));
    await user.click(within(history).getByRole("button", { name: "Compare" }));
    const compare = await screen.findByRole("region", {
      name: "Version 2 compared with version 1",
    });
    const versions = must(fake.fileVersions.get("page.html"));
    const frame = must(within(compare).getByRole("tabpanel").querySelector("iframe"));
    expect(frame.getAttribute("src")).toBe(versionFrameUrl(must(versions[1]).id, fake.teamId));
    expect(frame.getAttribute("sandbox")).toBe(ARTIFACT_FRAME_SANDBOX);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    await user.click(within(compare).getByRole("tab", { name: "Old version" }));
    const old = must(within(compare).getByRole("tabpanel").querySelector("iframe"));
    expect(old.getAttribute("src")).toBe(versionFrameUrl(must(versions[0]).id, fake.teamId));
  });

  it("a committed proposal's save names the proposal (877 ac-1)", async () => {
    const base = "# Old\n";
    const thread = threadWithFile("plan.md", base, true);
    fake.fileEditProposals.set(thread, [
      {
        tool_call_id: "pe1",
        proposal_id: PROPOSAL_ID,
        path: "plan.md",
        base_sha256: await sha(base),
        content: "# New\n",
        summary: "Renames the plan",
        run_id: "00000000-0000-4000-8000-000000000001",
        created_at: "2026-12-04T06:20:00.000Z",
      },
    ]);
    openApp(fake, thread);
    const user = userEvent.setup();
    const review = await screen.findByRole("button", {
      name: "Review the proposed edit to plan.md",
    });
    await user.click(review);
    const region = await screen.findByRole("region", { name: "Proposed edit to plan.md" });
    await user.click(within(region).getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(fake.workspaceSaves).toHaveLength(1));
    expect(must(fake.fileVersions.get("plan.md")).map((v) => [v.origin, v.thread_id])).toEqual([
      ["before_review", null],
      ["proposal_commit", thread],
    ]);
  });
});
