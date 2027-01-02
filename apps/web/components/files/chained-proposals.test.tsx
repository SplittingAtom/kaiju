// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { getChunks } from "@codemirror/merge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { sha256Hex } from "../../lib/files/editor";
import { proposalFrameUrl } from "../../lib/files/preview";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

/**
 * KOBE-878 (html-iteration HI10): a proposal the server based on the conversation's pending one
 * is reviewed against the file as it is, earlier changes included (KOBE-1213), and the older one is marked "Replaced by a newer proposal"; a
 * proposal whose file moved on offers "Apply to the current file" (a three-way merge in the web)
 * when the changes do not overlap, and only Discard when they do. Commit all still goes through
 * the save with the proposal named.
 */
let fake: FakeKaiju;
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const RUN = "00000000-0000-4000-8000-000000000001";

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

/** A thread whose agent called `propose_file_edit` once per id in `calls`. */
function threadWithCalls(path: string, content: string, calls: readonly string[]) {
  fake.workspaceFiles.set(path, enc(content));
  const thread = fake.addThread("Page");
  let parent = fake.addEntry(thread, null, { role: "user", content: "Tidy" });
  for (const id of calls) {
    const call = fake.addEntry(thread, parent, {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "propose_file_edit", arguments: {} }],
    });
    parent = fake.addEntry(thread, call, {
      role: "toolResult",
      toolCallId: id,
      toolName: "propose_file_edit",
      content: [{ type: "text", text: '{"ok":true,"status":"awaiting_user"}' }],
      isError: false,
    });
  }
  fake.addEntry(thread, parent, { role: "assistant", content: [{ type: "text", text: "Done." }] });
  const tab = `file:${path}`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  return thread;
}

const proposal = (fields: Record<string, unknown>) => ({
  run_id: RUN,
  created_at: "2026-12-04T06:20:00.000Z",
  ...fields,
});

async function editorView(label: string): Promise<EditorView> {
  const content = await screen.findByLabelText(label);
  return must(EditorView.findFromDOM(content as HTMLElement));
}

const FILE = "<h1>Markets</h1>\n<p>Dresden</p>\n<p>Nuremberg</p>\n";
const V1 = "<h1>Markets</h1>\n<p>Dresden, 10-18</p>\n<p>Nuremberg</p>\n";
const V2 = "<h1>Markets</h1>\n<p>Dresden, 10-18</p>\n<p>Nuremberg</p>\n<p>Cologne</p>\n";

describe("chained proposals (878 ac-2)", () => {
  it("reviews the newer proposal with the pending one's changes; the older is marked replaced", async () => {
    const path = "itinerary.html";
    const thread = threadWithCalls(path, FILE, ["pe1", "pe2"]);
    const base = await sha(FILE);
    fake.fileEditProposals.set(thread, [
      proposal({
        tool_call_id: "pe1",
        proposal_id: FIRST,
        path,
        base_sha256: base,
        content: V1,
        summary: "Adds hours",
      }),
      proposal({
        tool_call_id: "pe2",
        proposal_id: SECOND,
        based_on_proposal_id: FIRST,
        path,
        base_sha256: base,
        content: V2,
        summary: "Adds Cologne",
      }),
    ]);
    openApp(fake, thread);
    const user = userEvent.setup();
    expect(await screen.findByText("Replaced by a newer proposal.")).toBeTruthy();
    // Only the newer proposal can be reviewed.
    const reviews = await screen.findAllByRole("button", {
      name: `Review the proposed edit to ${path}`,
    });
    expect(reviews).toHaveLength(1);
    await user.click(must(reviews[0]));
    const region = await screen.findByRole("region", { name: `Proposed edit to ${path}` });
    await user.click(within(region).getByRole("tab", { name: "Diffs" }));
    const view = await editorView(`Proposed content of ${path}`);
    // Commit all saves the first proposal's hours too, so they are a change as well as Cologne.
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(2));
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    expect(
      must(within(region).getByRole("tabpanel").querySelector("iframe")).getAttribute("src"),
    ).toBe(proposalFrameUrl({ id: SECOND, threadId: thread }, fake.teamId, "base"));
    await user.click(within(region).getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(fake.workspaceSaves).toHaveLength(1));
    expect(fake.workspaceSaves[0]).toEqual({ path, base, text: V2 });
  });

  it("a Markdown chain shows the file as it is as the Old version", async () => {
    const path = "plan.md";
    const thread = threadWithCalls(path, "# Plan\n", ["pe1", "pe2"]);
    const base = await sha("# Plan\n");
    fake.fileEditProposals.set(thread, [
      proposal({
        tool_call_id: "pe1",
        proposal_id: FIRST,
        path,
        base_sha256: base,
        content: "# Draft one\n",
        summary: "1",
      }),
      proposal({
        tool_call_id: "pe2",
        proposal_id: SECOND,
        based_on_proposal_id: FIRST,
        path,
        base_sha256: base,
        content: "# Draft two\n",
        summary: "2",
      }),
    ]);
    openApp(fake, thread);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: `Review the proposed edit to ${path}` }),
    );
    const region = await screen.findByRole("region", { name: `Proposed edit to ${path}` });
    await user.click(within(region).getByRole("tab", { name: "Old version" }));
    expect(within(region).getByRole("heading", { name: "Plan" })).toBeTruthy();
  });
});

describe("a proposal whose file moved on (878 ac-3)", () => {
  const BASE = "a\nb\nc\nd\ne\nf\n";

  async function stale(path: string, now: string, proposed: string) {
    const thread = threadWithCalls(path, now, ["pe1"]);
    fake.fileEditProposals.set(thread, [
      proposal({
        tool_call_id: "pe1",
        proposal_id: FIRST,
        path,
        base_sha256: await sha(BASE),
        content: proposed,
        summary: "Edits e",
      }),
    ]);
    fake.proposalBases.set(FIRST, BASE);
    openApp(fake, thread);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: `Review the proposed edit to ${path}` }),
    );
    return {
      user,
      region: await screen.findByRole("region", { name: `Proposed edit to ${path}` }),
    };
  }

  it("offers Apply to the current file when the changes do not overlap; Commit all saves the merge", async () => {
    const now = "A\nb\nc\nd\ne\nf\n";
    const { user, region } = await stale("notes.txt", now, "a\nb\nc\nd\nE\nf\n");
    await user.click(
      await within(region).findByRole("button", { name: "Apply to the current file" }),
    );
    const view = await editorView("Proposed content of notes.txt");
    await waitFor(() => expect(getChunks(view.state)?.chunks).toHaveLength(1));
    expect(view.state.doc.toString()).toBe("A\nb\nc\nd\nE\nf\n");
    await user.click(within(region).getByRole("button", { name: "Commit all" }));
    await waitFor(() => expect(fake.workspaceSaves).toHaveLength(1));
    expect(fake.workspaceSaves[0]).toEqual({
      path: "notes.txt",
      base: await sha(now),
      text: "A\nb\nc\nd\nE\nf\n",
    });
  });

  it("keeps only Discard when the changes overlap", async () => {
    const { user, region } = await stale("notes.txt", "a\nb\nc\nd\nX\nf\n", "a\nb\nc\nd\nE\nf\n");
    expect(await within(region).findByText(/the changes overlap/)).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Apply to the current file" })).toBeNull();
    await user.click(within(region).getByRole("button", { name: "Discard the proposal" }));
    expect(await screen.findByText("Discarded")).toBeTruthy();
    expect(fake.workspaceSaves).toEqual([]);
  });
});
