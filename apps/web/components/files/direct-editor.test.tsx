// @vitest-environment happy-dom
/**
 * The editor where changes are saved directly (KOBE-1203): Save is one version without a checkout
 * (ac-1); a file that moved on offers Compare, Save as a copy or Replace, and the member's text is
 * never lost (ac-2); nothing says checkout, commit or update (ac-3).
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { sha256Hex } from "../../lib/files/editor";
import { must } from "../../lib/testing/must";
import { openApp, openThreads } from "../chat/testing";
import { wireCheckout } from "../projects/workspace-testing";

let fake: FakeKaiju;
let project: { readonly id: string } & FakeDirectProject;
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
const ROOT = "projects/notes/";
/** The member's own files have no copy of the project's (no conversation of theirs is in it). */
let notMounted = false;
const fetchFn: typeof fetch = async (input, init) =>
  notMounted && /^\/v1\/workspace\/files?\?path=projects/.test(String(input))
    ? Response.json({ code: "not_found", message: "not there" }, { status: 404 })
    : fake.fetch(input, init);
const live = (path: string) => {
  const bytes = fake.workspaceFiles.get(ROOT + path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  notMounted = false;
  vi.stubGlobal("fetch", fetchFn);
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
const button = (name: string | RegExp) => screen.findByRole("button", { name });

/** A conversation whose canvas has the file at this workspace path open. */
async function openPath(path: string, text: string) {
  fake.workspaceFiles.set(path, enc(text));
  fake.addThread("Other");
  const thread = fake.addThread("Notes talk");
  const u = fake.addEntry(thread, null, { role: "user", content: "hi" });
  fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const tab = `file:${path}`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  openApp({ fetch: fetchFn, eventSource: fake.eventSource } as unknown as FakeKaiju, thread);
  return { user: userEvent.setup() };
}

/** The same for a file of the project. */
async function openFile(path: string, text: string) {
  const { user } = await openPath(ROOT + path, text);
  await screen.findByRole("region", { name: "Project Notes" });
  return { user };
}

/** To the other conversation and back, with `meanwhile` in between. */
async function awayAndBack(user: ReturnType<typeof userEvent.setup>, meanwhile: () => void) {
  const go = async (name: string) =>
    user.click(await within(await openThreads()).findByRole("button", { name }));
  await go("Other");
  await waitFor(() =>
    expect(document.querySelector("[data-kaiju-file-editor], [data-kaiju-notebook]")).toBeNull(),
  );
  meanwhile();
  await go("Notes talk");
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

  it("a later conflict starts afresh after a save that went through", async () => {
    const { user, save } = await editing("plan.md", "one\n", "mine\n");
    const others = (text: string) => fake.workspaceFiles.set(`${ROOT}plan.md`, enc(text));
    others("theirs\n");
    await save();
    others("theirs again\n");
    await user.click(await button("Replace"));
    await screen.findByText(/It changed once more while you decided/);
    await user.click(await button("Compare"));
    await waitFor(() => expect(document.body.textContent).toContain("theirs again"));
    others("one\n"); // put back: Save goes through
    await save();
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    type(await view("plan.md"), "mine 2\n");
    others("theirs, later\n");
    await save();
    await screen.findByText(/Someone else changed plan.md since you opened it/);
    expect(screen.queryByText(/It changed once more/)).toBeNull();
    expect((await button("Compare")).getAttribute("aria-pressed")).toBe("false");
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

  it.each([
    ["Save it again", () => fake.workspaceFiles.delete(`${ROOT}plan.md`)],
    ["Replace", () => fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"))],
  ])("%s that fails says so, keeps the text and can be tried again", async (choice, moveOn) => {
    const { user, v, save } = await editing("plan.md", "one\n", "mine\n");
    moveOn();
    await save();
    const reason = "Too many uploads are waiting. Try again in a minute.";
    await user.click((await conflict()).getByRole("button", { name: choice }));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    type(v, "mine 2\n");
    moveOn();
    await save();
    const again = await conflict();
    project.refusals.push(
      Response.json({ code: "uploads_waiting", message: reason }, { status: 503 }),
    );
    await user.click(again.getByRole("button", { name: choice }));
    expect(await screen.findByText(reason, { exact: false })).toBeTruthy();
    expect(v.state.doc.toString()).toBe("mine 2\n");
    expect(live("plan.md")).not.toBe("mine 2\n");
    await save();
    await user.click(await button(choice));
    await waitFor(() => expect(live("plan.md")).toBe("mine 2\n"));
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

describe("the file is gone and there is unsaved text", () => {
  const GONE = /plan\.md is no longer in your files/;
  const kept = async (name = "plan.md", text = "mine\n") =>
    expect((await view(name)).state.doc.toString()).toBe(text);
  const gone = () => fake.workspaceFiles.delete(`${ROOT}plan.md`);

  it("deleted while another conversation was open: the text stays, and is saved again", async () => {
    const { user } = await editing("plan.md", "one\n", "mine\n");
    await awayAndBack(user, gone);
    expect(await screen.findByText(GONE)).toBeTruthy();
    await kept();
    await user.click(await button("Save it again"));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(project.versions).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText(GONE)).toBeNull());
    await kept();
  });

  it("or is saved as a copy, which opens", async () => {
    const { user } = await editing("plan.md", "one\n", "mine\n");
    await awayAndBack(user, gone);
    await screen.findByText(GONE);
    await user.click(await button("Save as a copy"));
    await waitFor(() => expect(live("plan-copy.md")).toBe("mine\n"));
    expect(live("plan.md")).toBeUndefined();
    expect(await screen.findByRole("tab", { name: /plan-copy\.md/ })).toBeTruthy();
  });

  it("renamed: Save it again names the new name instead of bringing the old one back", async () => {
    const { user } = await editing("plan.md", "one\n", "mine\n");
    await awayAndBack(user, () => {
      gone();
      fake.workspaceFiles.set(`${ROOT}roadmap.md`, enc("one\n"));
      project.movedTo.set("plan.md", "roadmap.md");
    });
    await user.click(await button("Save it again"));
    await user.click(await button("Save to roadmap.md"));
    await waitFor(() => expect(live("roadmap.md")).toBe("mine\n"));
    expect(live("plan.md")).toBeUndefined();
  });

  it("the project is no longer in the member's files: the text can still be saved there", async () => {
    const { user } = await editing("plan.md", "one\n", "mine\n");
    await awayAndBack(user, () => {
      notMounted = true;
    });
    await screen.findByText(GONE);
    await kept();
    await user.click(await button("Save as a copy"));
    expect(await screen.findByText(/Saved a copy as projects\/notes\/plan-copy\.md/)).toBeTruthy();
    await kept();
    await user.click(await button("Save"));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(project.versions.at(-1)).toMatchObject([{ base_sha256: await sha("one\n") }]);
  });

  it("a click on its row, still listed here, keeps the text too", async () => {
    fake.workspaceDirs.add("projects").add("projects/notes");
    const { user } = await editing("plan.md", "one\n", "mine\n");
    const tree = within(await screen.findByRole("tree", { name: "Projects" }));
    await user.click(await tree.findByRole("treeitem", { name: "Notes" }));
    const row = await tree.findByRole("treeitem", { name: "plan.md" });
    gone();
    await user.click(row);
    expect(await screen.findByText(GONE)).toBeTruthy();
    await kept();
  });

  it("a file of My files the same, and it closes when there is nothing unsaved", async () => {
    const { user } = await openPath("todo.md", "one\n");
    await user.click(await button("Raw"));
    type(await view("todo.md"), "mine\n");
    await awayAndBack(user, () => fake.workspaceFiles.delete("todo.md"));
    await screen.findByText(/todo\.md is no longer in your files/);
    await kept("todo.md");
    await user.click(await button("Save it again"));
    await waitFor(() =>
      expect(new TextDecoder().decode(fake.workspaceFiles.get("todo.md"))).toBe("mine\n"),
    );
    await screen.findByText("Saved.");
    await awayAndBack(user, () => fake.workspaceFiles.delete("todo.md"));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /todo\.md/ })).toBeNull());
  });

  it("a notebook keeps its cells", async () => {
    const book = (source: string) =>
      JSON.stringify({
        nbformat: 4,
        nbformat_minor: 5,
        metadata: {},
        cells: [
          { cell_type: "code", id: "c1", metadata: {}, execution_count: null, source, outputs: [] },
        ],
      });
    const { user } = await openFile("book.ipynb", book("x = 1"));
    const cell = async () =>
      must(EditorView.findFromDOM((await screen.findByLabelText("Code of cell 1")) as HTMLElement));
    type(await cell(), "x = 2");
    await awayAndBack(user, () => fake.workspaceFiles.delete(`${ROOT}book.ipynb`));
    await screen.findByText(/book\.ipynb is no longer in your files/);
    expect((await cell()).state.doc.toString()).toBe("x = 2");
    await user.click(await button("Save it again"));
    await waitFor(() => expect(live("book.ipynb")).toContain("x = 2"));
  });
});

/** KOBE-1205: what the re-review of KOBE-1203 found in tabs whose file is gone, and in Save As. */
describe("Save in a tab whose file is gone", () => {
  const BOOK = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      {
        cell_type: "code",
        id: "c1",
        metadata: {},
        execution_count: null,
        source: "x = 1",
        outputs: [],
      },
    ],
  });
  const cell = async () =>
    must(EditorView.findFromDOM((await screen.findByLabelText("Code of cell 1")) as HTMLElement));
  const text = (path: string) => new TextDecoder().decode(fake.workspaceFiles.get(path));

  it("makes the file again: the button and Ctrl+S, in My files", async () => {
    const { user } = await openPath("todo.md", "one\n");
    await user.click(await button("Raw"));
    type(await view("todo.md"), "mine\n");
    await awayAndBack(user, () => fake.workspaceFiles.delete("todo.md"));
    await screen.findByText(/todo\.md is no longer in your files/);
    await user.click(await button("Save"));
    await screen.findByText("Saved.");
    expect(text("todo.md")).toBe("mine\n");
    expect(screen.queryByText(/no longer in your files|changed since/)).toBeNull();

    type(await view("todo.md"), "again\n");
    await awayAndBack(user, () => fake.workspaceFiles.delete("todo.md"));
    await screen.findByText(/todo\.md is no longer in your files/);
    (await view("todo.md")).focus();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(text("todo.md")).toBe("again\n"));
  });

  it("and in a notebook", async () => {
    const { user } = await openPath("book.ipynb", BOOK);
    type(await cell(), "x = 2");
    await awayAndBack(user, () => fake.workspaceFiles.delete("book.ipynb"));
    await screen.findByText(/book\.ipynb is no longer in your files/);
    await user.click(await button("Save"));
    await waitFor(() => expect(text("book.ipynb")).toContain("x = 2"));
    await waitFor(() => expect(screen.queryByText(/no longer in your files/)).toBeNull());
  });

  it.each([
    ["the editor", "todo.md", "one\n", async () => type(await view("todo.md"), "mine\n")],
    ["a notebook", "book.ipynb", BOOK, async () => type(await cell(), "mine")],
  ] as const)(
    "a new file of that name is never replaced, and the choices stay: %s",
    async (_, path, start, change) => {
      const { user } = await openPath(path, start);
      if (path === "todo.md") await user.click(await button("Raw"));
      await change();
      await awayAndBack(user, () => fake.workspaceFiles.delete(path));
      await screen.findByText(new RegExp(`${path} is no longer in your files`));
      fake.workspaceFiles.set(path, enc("someone else's"));
      await user.click(await button("Save"));
      await screen.findByText(/a new file has its name now, so nothing was saved/i);
      expect(text(path)).toBe("someone else's");
      for (const dead of ["Keep mine", "Reload the file"])
        expect(screen.queryByRole("button", { name: dead })).toBeNull();
      await user.click(await button("Save as a copy"));
      const copies = () => [...fake.workspaceFiles.keys()].filter((p) => p !== path);
      await waitFor(() => expect(copies()).toHaveLength(1));
      expect(text(must(copies()[0]))).toContain("mine");
    },
  );

  it("what is typed while Save As runs goes along to the copy, in the editor and a notebook", async () => {
    for (const [path, to, start, first, later, current] of [
      ["todo.md", "copy.md", "one\n", "mine\n", "mine and more\n", view],
      ["book.ipynb", "copy.ipynb", BOOK, "x = 2", "x = 3", cell],
    ] as const) {
      const { user } = await openPath(path, start);
      if (path === "todo.md") await user.click(await button("Raw"));
      type(await current(path), first);
      await user.click(await button("Save As"));
      const form = within(await screen.findByRole("dialog", { name: "Save as" }));
      await user.clear(form.getByRole("textbox"));
      await user.type(form.getByRole("textbox"), to);
      let release = () => {};
      const waiting = new Promise<void>((done) => (release = done));
      const real = fake.fetch.bind(fake);
      const held = vi.spyOn(fake, "fetch").mockImplementation(async (input, init) => {
        if (init?.method === "PUT") await waiting;
        return real(input, init);
      });
      await user.click(form.getByRole("button", { name: "Save copy" }));
      type(await current(path), later);
      release();
      await waitFor(() => expect(text(to)).toContain(first.trim()));
      held.mockRestore();
      await screen.findByText("Unsaved changes.");
      expect((await current(to)).state.doc.toString()).toBe(later);
      await user.click(await button("Save"));
      await waitFor(() => expect(text(to)).toContain(later.trim()));
      expect(text(path)).toBe(start);
      cleanup();
    }
  });
});

describe("Save As into a project that is not in the member's files", () => {
  async function saveAs(to: string) {
    notMounted = true;
    const { user } = await openPath("todo.md", "mine\n");
    await user.click(await button("Save As"));
    const form = within(await screen.findByRole("dialog", { name: "Save as" }));
    await user.clear(form.getByRole("textbox"));
    await user.type(form.getByRole("textbox"), to);
    await user.click(form.getByRole("button", { name: "Save copy" }));
    return { user, form };
  }

  it("keeps the tab and says where the copy is", async () => {
    await saveAs(`${ROOT}todo.md`);
    expect(await screen.findByText("Saved a copy as projects/notes/todo.md.")).toBeTruthy();
    expect(live("todo.md")).toBe("mine\n");
    expect(screen.getByRole("tab", { name: /todo\.md/ })).toBeTruthy();
    expect(screen.queryByText(/its tab was closed/)).toBeNull();
  });

  it("Replace saves over the version the answer named, never a later one", async () => {
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    const { user, form } = await saveAs(`${ROOT}plan.md`);
    const replace = () => form.findByRole("button", { name: "Replace" });
    const first = await replace();
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs again\n"));
    await user.click(first);
    await form.findByText(/changed again while you decided/);
    expect(live("plan.md")).toBe("theirs again\n");
    await user.click(await replace());
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(await screen.findByText("Saved a copy as projects/notes/plan.md.")).toBeTruthy();
  });
});

describe("the project now reviews changes", () => {
  it("a refused save reads the project again and keeps the text", async () => {
    const { v, save } = await editing("plan.md", "one\n", "mine\n");
    must(fake.projects[0])["save_mode"] = "review";
    project.refusals.push(
      Response.json(
        { code: "checkout_required", message: "This project reviews changes." },
        { status: 409 },
      ),
    );
    await save();
    const bar = await screen.findByRole("region", { name: "Project Notes" });
    expect(await within(bar).findByRole("button", { name: /Check out/ })).toBeTruthy();
    expect(v.state.doc.toString()).toBe("mine\n");
  });

  it("a save into a working copy that ended with the switch reads it again and keeps the text", async () => {
    must(fake.projects[0])["save_mode"] = "review";
    fake.checkouts.push({ ...wireCheckout("notes"), project_id: project.id });
    const { user } = await openFile("plan.md", "one\n");
    await user.click(await button("Raw"));
    await button("Save");
    type(await view("plan.md"), "mine\n");
    must(fake.projects[0])["save_mode"] = "direct";
    fake.checkouts.length = 0;
    fake.failNext.set(
      "PUT /v1/workspace/file",
      Response.json({ code: "read_only", message: "Read-only." }, { status: 403 }),
    );
    await user.click(await button("Save"));
    const bar = await screen.findByRole("region", { name: "Project Notes" });
    await waitFor(() => expect(bar.textContent).not.toMatch(/check ?out|commit/i));
    await user.click(await button("Save"));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(project.versions).toHaveLength(1);
  });

  it("a checkout refused because changes are saved directly now reads it again too", async () => {
    must(fake.projects[0])["save_mode"] = "review";
    const { user } = await openFile("plan.md", "one\n");
    const checkOut = await button(/^Check out/);
    must(fake.projects[0])["save_mode"] = "direct";
    fake.failNext.set(
      `POST /v1/projects/${project.id}/checkout`,
      Response.json({ code: "saves_directly", message: "Saved directly." }, { status: 409 }),
    );
    await user.click(checkOut);
    const bar = await screen.findByRole("region", { name: "Project Notes" });
    await within(bar).findByRole("link", { name: "History" });
    expect(within(bar).queryByRole("button", { name: /^Check out/ })).toBeNull();
    await user.click(await button("Raw"));
    expect((await view("plan.md")).state.readOnly).toBe(false);
  });
});

/** KOBE-1206: a Move over a file that has unsaved text in a tab of its own. */
describe("a file moved onto one that is open with unsaved text", () => {
  async function drop(from: HTMLElement, to: HTMLElement) {
    const data = new Map<string, string>();
    const dataTransfer = {
      files: [],
      items: [],
      get types() {
        return [...data.keys()];
      },
      setData: (k: string, v: string) => void data.set(k, v),
      getData: (k: string) => data.get(k) ?? "",
      effectAllowed: "all",
      dropEffect: "none",
    };
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(to, { dataTransfer });
    fireEvent.drop(to, { dataTransfer });
    fireEvent.dragEnd(from, { dataTransfer });
  }

  /** The editor of the tab on screen; the other tab's stays mounted. */
  const shown = () =>
    waitFor(() => {
      const seen = screen
        .queryAllByLabelText("Edit plan.md")
        .filter((el) => el.closest("[hidden]") === null);
      expect(seen).toHaveLength(1);
      return must(EditorView.findFromDOM(seen[0] as HTMLElement));
    });

  it.each([
    ["overwrites it", "theirs\n"],
    ["has the same contents", "one\n"],
  ])("keeps both texts when it %s", async (how, theirs) => {
    fake.workspaceDirs.add("projects").add("projects/notes");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc(theirs));
    const { user } = await openPath("plan.md", "one\n");
    await user.click(await button("Raw"));
    type(await shown(), "my text\n");
    const projects = within(await screen.findByRole("tree", { name: "Projects" }));
    const notes = await projects.findByRole("treeitem", { name: "Notes" });
    await user.click(notes);
    await user.click(await projects.findByRole("treeitem", { name: "plan.md" }));
    await screen.findByRole("region", { name: "Project Notes" });
    await user.click(await button("Raw"));
    type(await shown(), "project text\n");

    const mine = within(screen.getByRole("tree", { name: "My files" }));
    await drop(mine.getByRole("treeitem", { name: "plan.md" }), notes);
    const dialog = within(await screen.findByRole("dialog", { name: "Add plan.md to Notes" }));
    await dialog.findByText("1 file.");
    if (how === "overwrites it") {
      await user.click(dialog.getByRole("radio", { name: "Overwrite" }));
    }
    await user.click(dialog.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(fake.workspaceFiles.has("plan.md")).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const tabs = await screen.findAllByRole("tab", { name: /plan\.md/ });
    expect(tabs).toHaveLength(2);
    const texts: string[] = [];
    for (const tab of tabs) {
      await user.click(tab);
      texts.push((await shown()).state.doc.toString());
    }
    expect(texts.sort()).toEqual(["my text\n", "project text\n"]);
    await user.click(must(tabs[0]));
    expect(await screen.findByText(/plan\.md is no longer in your files/)).toBeTruthy();
    expect(live("plan.md")).toBe("one\n");
    await user.click(await button("Save it again"));
    await waitFor(() =>
      expect(new TextDecoder().decode(fake.workspaceFiles.get("plan.md"))).toBe("my text\n"),
    );
  });
});
