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
import { proposalFrameUrl, workspaceFrameUrl } from "../../lib/files/preview";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

/**
 * KOBE-874 (html-iteration HI7, HI8): HTML files open Rendered (the workspace frame) with a Raw
 * code editor that edits and saves; a proposal to an HTML or Markdown file is reviewed in the
 * tabs New version, Diffs and Old version, opening on Diffs (KOBE-920), with Commit all and Discard
 * all on every tab; Commit all commits what Diffs holds; other files keep the Diffs view alone.
 */
let fake: FakeKaiju;
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
const PROPOSAL_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  // The frame routes are the server's: don't let happy-dom fetch them.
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
    const res = fake.addEntry(thread, call, {
      role: "toolResult",
      toolCallId: "pe1",
      toolName: "propose_file_edit",
      content: [{ type: "text", text: '{"ok":true,"status":"awaiting_user"}' }],
      isError: false,
    });
    fake.addEntry(thread, res, { role: "assistant", content: [{ type: "text", text: "Done." }] });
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

const BASE = "<h1>Markets</h1>\n<p>Dresden</p>\n<p>Nuremberg</p>\n";
const PROPOSED = "<h1>Markets</h1>\n<p>Dresden, 10-18</p>\n<p>Nuremberg</p>\n<p>Cologne</p>\n";

async function reviewProposal(path: string, base = BASE, proposed = PROPOSED) {
  const thread = threadWithFile(path, base, true);
  fake.fileEditProposals.set(thread, [
    {
      tool_call_id: "pe1",
      proposal_id: PROPOSAL_ID,
      path,
      base_sha256: await sha(base),
      content: proposed,
      summary: "Adds hours and Cologne",
      run_id: "00000000-0000-4000-8000-000000000001",
      created_at: "2026-12-04T06:20:00.000Z",
    },
  ]);
  openApp(fake, thread);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: `Review the proposed edit to ${path}` }),
  );
  const region = await screen.findByRole("region", { name: `Proposed edit to ${path}` });
  return { user, region, thread };
}

describe("HTML files: Rendered and Raw (874 ac-1)", () => {
  it("opens Rendered in the workspace frame; Raw is the HTML code editor that edits and saves", async () => {
    const page = "<h1>Hi</h1>\n";
    openApp(fake, threadWithFile("site/index.html", page));
    const user = userEvent.setup();
    const frame = await waitFor(() => must(document.querySelector("iframe")));
    expect(frame.getAttribute("src")).toBe(workspaceFrameUrl("site/index.html", fake.teamId));
    expect(frame.getAttribute("sandbox")).toBe(ARTIFACT_FRAME_SANDBOX);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Raw" }));
    const view = await editorView("Edit index.html");
    expect(view.state.doc.toString()).toBe(page);
    expect(document.querySelector("iframe")).toBeNull();
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "<h1>Bye</h1>\n" } }),
    );
    expect(await screen.findByText("Unsaved changes.")).toBeTruthy();
    // Rendered shows the saved file, and says so while there are unsaved changes.
    await user.click(screen.getByRole("button", { name: "Rendered" }));
    expect(await screen.findByText(/Rendered shows the saved file/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(fake.workspaceSaves).toEqual([
      { path: "site/index.html", base: await sha(page), text: "<h1>Bye</h1>\n" },
    ]);
  });
});

describe("tabbed review of HTML and Markdown proposals (874 ac-2, ac-3)", () => {
  it("opens on Diffs (920 ac-1); New version is the proposal frame; Old version is the base frame", async () => {
    const { user, region, thread } = await reviewProposal("itinerary.html");
    const ref = { id: PROPOSAL_ID, threadId: thread };
    const tabs = within(region).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["New version", "Diffs", "Old version"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    const shown = () => must(within(region).getByRole("tabpanel"));
    const view = await editorView("Proposed content of itinerary.html");
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(2));
    expect(within(shown()).getByRole("toolbar", { name: "Review changes" })).toBeTruthy();
    const decisions = () =>
      ["Commit all", "Discard all"].map((n) => within(region).getByRole("button", { name: n }));
    expect(decisions()).toHaveLength(2);

    await user.click(within(region).getByRole("tab", { name: "New version" }));
    const next = must(shown().querySelector("iframe"));
    expect(next.getAttribute("src")).toBe(proposalFrameUrl(ref, fake.teamId));
    expect(next.getAttribute("sandbox")).toBe(ARTIFACT_FRAME_SANDBOX);
    expect(next.hasAttribute("srcdoc")).toBe(false);
    expect(decisions()).toHaveLength(2);

    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    const old = must(shown().querySelector("iframe"));
    expect(old.getAttribute("src")).toBe(
      proposalFrameUrl({ id: PROPOSAL_ID, threadId: thread }, fake.teamId, "base"),
    );
    expect(decisions()).toHaveLength(2);
  });

  it("Accept, Reject and Commit all work straight from the opening Diffs tab (920 ac-1)", async () => {
    const { user, region } = await reviewProposal("itinerary.html");
    const view = await editorView("Proposed content of itinerary.html");
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(2));
    await user.click(must(within(region).getAllByRole("button", { name: "Accept change" })[0]));
    await user.click(must(within(region).getAllByRole("button", { name: "Reject change" })[0]));
    await waitFor(() => expect(getChunks(view.state)?.chunks ?? []).toHaveLength(0));
    await user.click(within(region).getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(fake.workspaceSaves).toHaveLength(1));
    expect(fake.workspaceSaves[0]?.text).toBe(
      "<h1>Markets</h1>\n<p>Dresden, 10-18</p>\n<p>Nuremberg</p>\n",
    );
    expect(await screen.findByText("Committed")).toBeTruthy();
  });

  it("Commit all from New version commits what Diffs holds, rejections included", async () => {
    const { user, region } = await reviewProposal("itinerary.html");
    const view = await editorView("Proposed content of itinerary.html");
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(2));
    // Reject the second change (Cologne), leave the first open.
    await user.click(must(within(region).getAllByRole("button", { name: "Reject change" })[1]));
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(1));
    await user.click(within(region).getByRole("tab", { name: "New version" }));
    await user.click(within(region).getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(fake.workspaceSaves).toHaveLength(1));
    expect(fake.workspaceSaves[0]).toEqual({
      path: "itinerary.html",
      base: await sha(BASE),
      text: "<h1>Markets</h1>\n<p>Dresden, 10-18</p>\n<p>Nuremberg</p>\n",
    });
    expect(await screen.findByText("Committed")).toBeTruthy();
  });

  it("Discard all from Old version writes nothing", async () => {
    const { user, region } = await reviewProposal("itinerary.html");
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    await user.click(within(region).getByRole("button", { name: "Discard all" }));
    expect(await screen.findByText("Discarded")).toBeTruthy();
    expect(fake.workspaceSaves).toEqual([]);
  });

  it("Markdown proposals get the same tabs, rendered", async () => {
    const { user, region } = await reviewProposal("notes.md", "# Old plan\n", "# New plan\n");
    expect(
      within(region)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["New version", "Diffs", "Old version"]);
    await user.click(within(region).getByRole("tab", { name: "New version" }));
    expect(within(region).getByRole("heading", { name: "New plan" })).toBeTruthy();
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    expect(within(region).getByRole("heading", { name: "Old plan" })).toBeTruthy();
    expect(region.querySelector("iframe")).toBeNull();
  });

  it("a file that moved on keeps the tabs to look at, but Commit all is off (874 ac-3)", async () => {
    const thread = threadWithFile("itinerary.html", BASE, true);
    fake.fileEditProposals.set(thread, [
      {
        tool_call_id: "pe1",
        proposal_id: PROPOSAL_ID,
        path: "itinerary.html",
        base_sha256: await sha("something older\n"),
        content: PROPOSED,
        summary: "Adds hours and Cologne",
        run_id: "00000000-0000-4000-8000-000000000001",
        created_at: "2026-12-04T06:20:00.000Z",
      },
    ]);
    openApp(fake, thread);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Review the proposed edit to itinerary.html" }),
    );
    expect(await screen.findByText(/changed since the agent proposed this edit/)).toBeTruthy();
    const region = screen.getByRole("region", { name: "Proposed edit to itinerary.html" });
    expect(
      within(region).getByRole("button", { name: "Commit all" }).hasAttribute("disabled"),
    ).toBe(true);
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    expect(
      must(within(region).getByRole("tabpanel").querySelector("iframe")).getAttribute("src"),
    ).toBe(proposalFrameUrl({ id: PROPOSAL_ID, threadId: thread }, fake.teamId, "base"));
  });
});

describe("other text files (874 ac-4)", () => {
  it("keep the Diffs view alone, with Commit all in the review row", async () => {
    const { region } = await reviewProposal("notes.txt", "a\nb\n", "a\nB\n");
    expect(within(region).queryByRole("tablist")).toBeNull();
    const row = within(region).getByRole("toolbar", { name: "Review changes" });
    expect(within(row).getByRole("button", { name: "Commit all" })).toBeTruthy();
    expect(region.querySelector("iframe")).toBeNull();
  });
});
