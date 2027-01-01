// @vitest-environment happy-dom
/**
 * The editor where changes are saved directly (KOBE-1203): Save is one version without a checkout
 * (ac-1); a file that moved on offers Compare, Save as a copy or Replace, and the member's text is
 * never lost (ac-2); nothing says checkout, commit or update (ac-3).
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { sha256Hex } from "../../lib/files/editor";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";

let fake: FakeKaiju;
let project: FakeDirectProject;
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
const ROOT = "projects/notes/";
const live = (path: string) => {
  const bytes = fake.workspaceFiles.get(ROOT + path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  Object.defineProperty(window, "confirm", {
    value: () => true,
    configurable: true,
    writable: true,
  });
  project = fake.addDirectProject("Notes");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function view(name: string): Promise<EditorView> {
  const content = await screen.findByLabelText(`Edit ${name}`);
  return must(EditorView.findFromDOM(content as HTMLElement));
}
const type = (v: EditorView, text: string) =>
  act(() => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }));
const button = (name: string) => screen.findByRole("button", { name });

/** A conversation whose canvas has the project's file open. */
async function openFile(path: string, text: string) {
  fake.workspaceFiles.set(ROOT + path, enc(text));
  const thread = fake.addThread("Notes");
  const u = fake.addEntry(thread, null, { role: "user", content: "hi" });
  fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const tab = `file:${ROOT}${path}`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  openApp(fake, thread);
  const user = userEvent.setup();
  await screen.findByRole("region", { name: "Project Notes" });
  return { user };
}

/** The file open in Raw with `mine` typed over `text`. */
async function editing(path: string, text: string, mine: string) {
  const { user } = await openFile(path, text);
  await user.click(await button("Raw"));
  const v = await view(path);
  type(v, mine);
  const save = async () => user.click(await button("Save"));
  return { user, v, save };
}

describe("Save (ac-1, ac-3)", () => {
  it("is one version of the project, over the version it read, without a checkout", async () => {
    const { v, save } = await editing("plan.md", "one\n", "two\n");
    await save();
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(live("plan.md")).toBe("two\n");
    expect(project.versions).toHaveLength(1);
    expect(project.versions[0]).toMatchObject([
      { op: "put", path: "plan.md", base_sha256: await sha("one\n") },
    ]);
    type(v, "three\n");
    await save();
    await waitFor(() => expect(project.versions).toHaveLength(2));
    expect(project.versions[1]).toMatchObject([{ base_sha256: await sha("two\n") }]);
    expect(fake.workspaceSaves).toEqual([]);
    expect(
      fake.requests.some((r) => /checkout$|\/commit$/.test(r.path) && r.method === "POST"),
    ).toBe(false);
  });

  it("the bar names the project and its History, and no checkout, commit or update", async () => {
    await editing("plan.md", "one\n", "two\n");
    const bar = screen.getByRole("region", { name: "Project Notes" });
    expect(within(bar).getByRole("link", { name: "History" }).getAttribute("href")).toBe(
      `/me/projects/${must(fake.projects[0])["id"] as string}#history`,
    );
    const canvas = must(bar.closest("aside, section, [data-kaiju-canvas]") ?? bar.parentElement);
    expect(canvas.textContent).not.toMatch(/check ?out|commit|update/i);
  });

  it("shows the server's reason and keeps the draft when nothing could be saved", async () => {
    const { v, save } = await editing("plan.md", "one\n", "two\n");
    const refuse = (status: number, code: string, message: string) =>
      project.refusals.push(Response.json({ code, message }, { status }));
    for (const [status, code, message] of [
      [409, "marked_folder_full", "Notes goes to Claude Code and would be over 5 MB."],
      [429, "rate_limited", "Too many saves. Wait a minute."],
      [503, "uploads_waiting", "Too many uploads are waiting. Try again in a minute."],
    ] as const) {
      refuse(status, code, message);
      await save();
      expect(await screen.findByText(message, { exact: false })).toBeTruthy();
      expect(v.state.doc.toString()).toBe("two\n");
    }
    await save();
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(live("plan.md")).toBe("two\n");
  });

  it("an upload that is gone by the save is uploaded again, not reported", async () => {
    const { save } = await editing("plan.md", "one\n", "two\n");
    project.refusals.push(
      Response.json({ code: "upload_missing", message: "gone" }, { status: 409 }),
    );
    await save();
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(live("plan.md")).toBe("two\n");
  });
});

describe("the file moved on (ac-2)", () => {
  const conflict = async () => within(await screen.findByRole("alert"));

  it("saves nothing, and Replace saves over the version the member was told of", async () => {
    const { user, v, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await save();
    const notice = await conflict();
    expect(notice.getByText(/Someone else changed plan.md since you opened it/)).toBeTruthy();
    for (const name of ["Compare", "Save as a copy", "Replace"])
      notice.getByRole("button", { name });
    expect(live("plan.md")).toBe("theirs\n");
    expect(v.state.doc.toString()).toBe("mine\n");
    await user.click(notice.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(project.versions).toHaveLength(1);
    expect(project.versions[0]).toMatchObject([{ base_sha256: await sha("theirs\n") }]);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("Replace never takes a version the member was not told of", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await save();
    const notice = await conflict();
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs again\n"));
    await user.click(notice.getByRole("button", { name: "Replace" }));
    expect(await screen.findByText(/It changed once more while you decided/)).toBeTruthy();
    expect(live("plan.md")).toBe("theirs again\n");
    await user.click(await button("Replace"));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
  });

  it("Save as a copy leaves theirs alone and opens the copy", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    fake.workspaceFiles.set(`${ROOT}plan-copy.md`, enc("an older copy\n"));
    await save();
    await user.click((await conflict()).getByRole("button", { name: "Save as a copy" }));
    await waitFor(() => expect(live("plan-copy-2.md")).toBe("mine\n"));
    expect(live("plan.md")).toBe("theirs\n");
    expect(live("plan-copy.md")).toBe("an older copy\n");
    expect(await screen.findByRole("tab", { name: /plan-copy-2\.md/ })).toBeTruthy();
  });

  it("Compare shows both texts; what was edited there is what gets saved", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await save();
    await user.click((await conflict()).getByRole("button", { name: "Compare" }));
    await waitFor(() => expect(document.body.textContent).toContain("theirs"));
    await user.click(await button("Replace"));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
  });

  it("a deleted file can be saved again or as a copy", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.delete(`${ROOT}plan.md`);
    await save();
    const notice = await conflict();
    expect(notice.getByText(/Someone deleted plan.md/)).toBeTruthy();
    expect(notice.queryByRole("button", { name: "Replace" })).toBeNull();
    expect(notice.queryByRole("button", { name: "Compare" })).toBeNull();
    notice.getByRole("button", { name: "Save as a copy" });
    await user.click(notice.getByRole("button", { name: "Save it again" }));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
  });

  it("a renamed file takes the text under its new name", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.delete(`${ROOT}plan.md`);
    fake.workspaceFiles.set(`${ROOT}roadmap.md`, enc("one\n"));
    project.movedTo.set("plan.md", "roadmap.md");
    await save();
    const notice = await conflict();
    expect(notice.getByText(/Someone renamed plan.md to roadmap.md/)).toBeTruthy();
    await user.click(notice.getByRole("button", { name: "Save to roadmap.md" }));
    await waitFor(() => expect(live("roadmap.md")).toBe("mine\n"));
    expect(live("plan.md")).toBeUndefined();
  });

  it("Take theirs asks, then shows their version", async () => {
    const { user, v, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await save();
    const notice = await conflict();
    window.confirm = () => false;
    await user.click(notice.getByRole("button", { name: "Take theirs" }));
    expect(v.state.doc.toString()).toBe("mine\n");
    window.confirm = () => true;
    await user.click(notice.getByRole("button", { name: "Take theirs" }));
    await waitFor(async () =>
      expect((await view("plan.md")).state.doc.toString()).toBe("theirs\n"),
    );
    expect(project.versions).toHaveLength(0);
  });

  it("a notebook offers the same, with every cell's edits kept", async () => {
    const notebook = (source: string) =>
      JSON.stringify({
        nbformat: 4,
        nbformat_minor: 5,
        metadata: {},
        cells: [
          { cell_type: "code", id: "c1", metadata: {}, execution_count: null, source, outputs: [] },
        ],
      });
    const { user } = await openFile("book.ipynb", notebook("x = 1"));
    const cell = await screen.findByLabelText("Code of cell 1");
    type(must(EditorView.findFromDOM(cell as HTMLElement)), "x = 2");
    fake.workspaceFiles.set(`${ROOT}book.ipynb`, enc(notebook("x = 3")));
    await user.click(await button("Save"));
    const notice = await conflict();
    expect(live("book.ipynb")).toContain("x = 3");
    await user.click(notice.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(live("book.ipynb")).toContain("x = 2"));
    expect(project.versions).toHaveLength(1);
  });

  it("what is typed while a save or a Replace runs stays a draft", async () => {
    const { user, v, save } = await editing("plan.md", "one\n", "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await save();
    const notice = await conflict();
    let release = () => {};
    fake.saveGate = new Promise<void>((resolve) => (release = resolve));
    await user.click(notice.getByRole("button", { name: "Replace" }));
    type(v, "mine\nand more\n");
    act(() => release());
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    fake.saveGate = undefined;
    expect(v.state.doc.toString()).toBe("mine\nand more\n");
    expect(await screen.findByText("Unsaved changes.")).toBeTruthy();
    await save();
    await waitFor(() => expect(live("plan.md")).toBe("mine\nand more\n"));
    expect(project.versions).toHaveLength(2);
  });
});
