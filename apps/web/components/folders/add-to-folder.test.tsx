// @vitest-environment happy-dom
/**
 * KOBE-1206 in the Workspace Rail: rows of My files dropped on a shared folder, a folder inside it or a
 * project that saves directly, and "Add to shared folder…" (Shared Folders UI7).
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drag, startDrag, transfer } from "../files/drag-testing";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { createFilesApi } from "../../lib/files/api";
import { sha256Hex } from "../../lib/files/editor";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import type * as Toasts from "../../lib/ui/toast";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { IconActionProvider } from "../shell/icon-action";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("../../lib/ui/toast", async (original) => {
  const real = await original<typeof Toasts>();
  return { ...real, toast: { ...real.toast, ...toasts } };
});
const onMoved = vi.fn<(from: string, to: string) => void>();
const enc = (s: string) => new TextEncoder().encode(s);
let fake: FakeKaiju;
let brand: { readonly id: string } & FakeDirectProject;
/** The server answers an add once this is done. */
let gate: Promise<void> | undefined;
const held = () => {
  let open = () => {};
  gate = new Promise((resolve) => (open = resolve));
  return () => act(async () => open());
};
const text = (path: string) => {
  const bytes = fake.workspaceFiles.get(path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};
const put = (path: string, content: string) => {
  fake.workspaceFiles.set(path, enc(content));
  const parts = path.split("/").slice(0, -1);
  parts.forEach((_, i) => fake.workspaceDirs.add(parts.slice(0, i + 1).join("/")));
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
  gate = undefined;
  fake = new FakeKaiju();
  brand = fake.addSharedFolder("Brand");
  put("projects/brand/plan.md", "theirs");
  put("projects/brand/old/x.md", "x");
  put("plan.md", "mine");
  put("todo.md", "todo");
  put("docs/a.md", "a");
  put("docs/b.md", "b");
});
afterEach(cleanup);

const fetchFn: typeof fetch = async (input, init) => {
  if (String(input).endsWith("/add-from-my-files")) await gate;
  return fake.fetch(input, init);
};
function Harness() {
  const [projects, setProjects] = useState<HTMLElement | null>(null);
  const [folders, setFolders] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div ref={setProjects} />
      <div ref={setFolders} />
      <FileBrowser
        api={createFilesApi(fake.teamId, fetchFn)}
        refreshAfterWakeMs={60_000}
        sections={{ projects, folders, myFilesActions: null }}
        onOpenFile={() => undefined}
        onMoved={onMoved}
      />
    </div>
  );
}
type Section = "My files" | "Shared folders" | "Projects";
const row = async (name: string, section: Section = "My files") =>
  within(await screen.findByRole("tree", { name: section })).findByRole("treeitem", { name });

async function mount() {
  const view = render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fetchFn}>
        <Harness />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  const user = userEvent.setup();
  await user.click(await row("Brand", "Shared folders"));
  await row("plan.md", "Shared folders");
  await row("plan.md");
  return { user, view };
}

const dialog = async (name: string | RegExp) => within(await screen.findByRole("dialog", { name }));
type Dialog = Awaited<ReturnType<typeof dialog>>;
const press = async (d: Dialog, name: string) => {
  const button = d.getByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  await userEvent.setup().click(button);
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

const choose = async (name: string, item: string) => {
  const user = userEvent.setup();
  (await row(name)).focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  const menu = within(await screen.findByRole("menu", { name: `Actions for ${name}` }));
  await user.click(menu.getByRole("menuitem", { name: item }));
  return user;
};

describe("a drop on a shared folder", () => {
  it("asks Copy or Move and says who can read; Cancel and Escape change nothing (ac-1)", async () => {
    const { user, view } = await mount();
    for (const leave of [(d: Dialog) => press(d, "Cancel"), () => user.keyboard("{Escape}")]) {
      expect(drag(await row("todo.md"), await row("Brand", "Shared folders"))).toBe(true);
      const d = await dialog("Add todo.md to Brand");
      d.getByText("Everyone in this workspace will be able to read this file.");
      await d.findByText("1 file.");
      expect(d.getByRole("button", { name: "Move" })).toBeTruthy();
      await expectNoAxeViolations(view.container);
      await leave(d);
      await closed();
    }
    expect(brand.added).toEqual([]);
    expect(text("todo.md")).toBe("todo");
    expect(document.activeElement).toBe(await row("todo.md"));
  });

  it("copies a folder into a folder inside it, in one call (ac-5)", async () => {
    await mount();
    drag(await row("docs"), await row("old", "Shared folders"));
    const d = await dialog("Add docs to Brand / old");
    await d.findByText("2 files.");
    await press(d, "Copy");
    await closed();
    expect(brand.added).toEqual([
      {
        paths: ["docs"],
        folder: "old",
        mode: "copy",
        files_sha256: expect.any(String) as string,
        choices: [],
      },
    ]);
    expect([text("projects/brand/old/docs/a.md"), text("docs/a.md")]).toEqual(["a", "a"]);
    expect(onMoved).not.toHaveBeenCalled();
    await waitFor(async () =>
      expect(document.activeElement).toBe(await row("docs", "Shared folders")),
    );
  });

  it("a move takes the originals, and open tabs follow under the new name (ac-4)", async () => {
    await mount();
    drag(await row("plan.md"), await row("Brand", "Shared folders"));
    await press(await dialog("Add plan.md to Brand"), "Move");
    await closed();
    expect(text("plan.md")).toBeUndefined();
    expect(text("projects/brand/plan-2.md")).toBe("mine");
    expect(onMoved.mock.calls).toEqual([["plan.md", "projects/brand/plan-2.md"]]);
    await row("plan-2.md", "Shared folders");
    await waitFor(() =>
      expect(
        within(screen.getByRole("tree", { name: "My files" })).queryByRole("treeitem", {
          name: "plan.md",
        }),
      ).toBeNull(),
    );
  });

  it("doesn't offer Move under a legal hold (ac-4)", async () => {
    fake.legalHold = true;
    await mount();
    drag(await row("todo.md"), await row("Brand", "Shared folders"));
    const d = await dialog("Add todo.md to Brand");
    await d.findByText(/a legal hold keeps them there/);
    expect(d.queryByRole("button", { name: "Move" })).toBeNull();
    await press(d, "Copy");
    await closed();
    expect(text("projects/brand/todo.md")).toBe("todo");
  });

  it("a hold placed while the dialog is open takes Move away and says so", async () => {
    await mount();
    drag(await row("todo.md"), await row("Brand", "Shared folders"));
    const d = await dialog("Add todo.md to Brand");
    await d.findByText("1 file.");
    fake.legalHold = true;
    await press(d, "Move");
    await d.findByText("Your files are under a legal hold.");
    expect(d.queryByRole("button", { name: "Move" })).toBeNull();
    expect(text("todo.md")).toBe("todo");
  });

  it("files added after the list was shown are never shared unseen", async () => {
    put("projects/brand/docs/a.md", "their a");
    const { user } = await mount();
    drag(await row("docs"), await row("Brand", "Shared folders"));
    const d = await dialog("Add docs to Brand");
    await d.findByText("2 files.");
    await user.click(d.getByRole("radio", { name: "Overwrite" }));
    put("docs/.env", "secret");
    await press(d, "Move");
    await d.findByText("3 files.");
    d.getByText(/can hold passwords or keys: docs\/\.env\./);
    d.getByText(/Files were added or removed since you looked/);
    // Nothing was shared, and the question about the taken name is asked anew.
    expect([brand.added, text("docs/.env")]).toEqual([[], "secret"]);
    expect(d.getByRole<HTMLInputElement>("radio", { name: "Save under a new name" }).checked).toBe(
      true,
    );
    await press(d, "Move");
    await closed();
    expect(text("projects/brand/docs/.env")).toBe("secret");
  });

  it("names hidden files that go along", async () => {
    put("docs/.env", "secret");
    await mount();
    drag(await row("docs"), await row("Brand", "Shared folders"));
    await (
      await dialog("Add docs to Brand")
    ).findByText(/can hold passwords or keys: docs\/\.env\./);
  });
});

describe("taken names (ac-2)", () => {
  it("an unused name is filled in and can be changed, or the file is overwritten", async () => {
    const { user } = await mount();
    const open = async () => {
      drag(await row("plan.md"), await row("Brand", "Shared folders"));
      const d = await dialog("Add plan.md to Brand");
      await d.findByText(/1 name is taken already\. An overwritten version stays in History\./);
      return d;
    };
    let d = await open();
    const field = d.getByRole<HTMLInputElement>("textbox", { name: "New name for plan.md" });
    expect(field.value).toBe("plan-2.md");
    await user.clear(field);
    await press(d, "Copy");
    d.getByText("Give it a name.");
    await user.type(field, "a/b.md");
    await press(d, "Copy");
    d.getByText("a/b.md can't be used as a file name.");
    await user.clear(field);
    await user.type(field, "mine.md");
    await press(d, "Copy");
    await closed();
    expect(text("projects/brand/mine.md")).toBe("mine");

    d = await open();
    await user.click(d.getByRole("radio", { name: "Overwrite" }));
    expect(d.queryByRole("textbox")).toBeNull();
    await press(d, "Copy");
    await closed();
    expect(brand.added.at(-1)?.choices).toEqual([
      { source: "plan.md", overwrite_sha256: await sha256Hex(enc("theirs")) },
    ]);
    expect(text("projects/brand/plan.md")).toBe("mine");
  });

  it("one choice for all, or one for each file", async () => {
    put("projects/brand/docs/a.md", "their a");
    put("projects/brand/docs/b.md", "their b");
    const { user } = await mount();
    drag(await row("docs"), await row("Brand", "Shared folders"));
    const d = await dialog("Add docs to Brand");
    await d.findByText(/2 names are taken already/);
    await user.click(d.getByRole("radio", { name: "Overwrite all" }));
    expect(d.queryAllByRole("textbox")).toHaveLength(0);
    const forA = within(d.getByRole("radiogroup", { name: "What to do with docs/a.md" }));
    await user.click(forA.getByRole("radio", { name: "Save under a new name" }));
    expect(d.getByRole<HTMLInputElement>("radio", { name: "Overwrite all" }).checked).toBe(false);
    await press(d, "Move");
    await closed();
    expect(
      ["docs/a.md", "docs/a-2.md", "docs/b.md"].map((p) => text(`projects/brand/${p}`)),
    ).toEqual(["their a", "a", "b"]);
    expect(onMoved.mock.calls).toEqual([
      ["docs/a.md", "projects/brand/docs/a-2.md"],
      ["docs/b.md", "projects/brand/docs/b.md"],
    ]);
  });

  it("lists every taken name, however many", async () => {
    for (let n = 0; n < 60; n += 1) {
      put(`docs/f${n}.md`, "mine");
      put(`projects/brand/docs/f${n}.md`, "theirs");
    }
    await mount();
    drag(await row("docs"), await row("Brand", "Shared folders"));
    const d = await dialog("Add docs to Brand");
    await d.findByText(/60 names are taken already/);
    expect(d.getAllByRole("radiogroup", { name: /What to do with docs\/f/ })).toHaveLength(60);
  });

  it("asks again only about the file that changed meanwhile, and keeps the other answers", async () => {
    put("projects/brand/docs/a.md", "their a");
    put("projects/brand/docs/b.md", "their b");
    const { user } = await mount();
    drag(await row("docs"), await row("Brand", "Shared folders"));
    const d = await dialog("Add docs to Brand");
    await d.findByText(/2 names are taken already/);
    await user.click(d.getByRole("radio", { name: "Overwrite all" }));
    put("projects/brand/docs/a.md", "newer a");
    await press(d, "Copy");
    await d.findByText(/Nothing was saved yet: meanwhile 1 name is taken/);
    expect(d.queryByText("docs/b.md")).toBeNull();
    expect(d.getByRole<HTMLInputElement>("textbox", { name: "New name for a.md" }).value).toBe(
      "a-2.md",
    );
    await press(d, "Copy");
    await closed();
    expect(
      ["docs/a.md", "docs/a-2.md", "docs/b.md"].map((p) => text(`projects/brand/${p}`)),
    ).toEqual(["newer a", "a", "b"]);
  });
});

describe("while it runs", () => {
  it("can't seem cancelled; who left the dialog hears how it ended", async () => {
    const release = held();
    const { user, view } = await mount();
    drag(await row("todo.md"), await row("Brand", "Shared folders"));
    const d = await dialog("Add todo.md to Brand");
    await press(d, "Move");
    d.getByText(/Moving the files….*can.t be stopped/);
    expect(d.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeTruthy();
    // Another question takes its place.
    drag(await row("plan.md"), await row("Brand", "Shared folders"));
    await dialog("Add plan.md to Brand");
    await release();
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Moved 1 file to Brand", expect.anything()),
    );
    expect(onMoved).toHaveBeenCalledWith("todo.md", "projects/brand/todo.md");
    await dialog("Add plan.md to Brand");
    view.unmount();
  });
});

describe("what is refused (ac-6)", () => {
  const refusal = () =>
    toasts.error.mock.calls.map(([, o]) => (o as { description: string }).description);

  it("a folder the member can only read, saying why, and not where they only passed it", async () => {
    const readOnly = fake.addSharedFolder("Legal");
    const project = fake.projects.find((p) => p.id === readOnly.id);
    if (project) project["my_role"] = "reader";
    await mount();
    const [todo, legal] = [await row("todo.md"), await row("Legal", "Shared folders")];
    expect(drag(todo, legal)).toBe(false);
    expect(refusal()).toEqual(["You can read this folder, not change it."]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says nothing when the pointer left the folder and let go elsewhere", async () => {
    const readOnly = fake.addSharedFolder("Legal");
    const project = fake.projects.find((p) => p.id === readOnly.id);
    if (project) project["my_role"] = "reader";
    await mount();
    const [todo, legal] = [await row("todo.md"), await row("Legal", "Shared folders")];
    const overLegal = () => {
      const moving = startDrag(todo);
      expect(moving.over(legal)).toBe(false);
      return moving;
    };
    // Outside every tree, on a row of its own tree, and out of the window.
    let moving = overLegal();
    moving.over(document.body);
    expect(moving.letGo()).toBe(false);
    moving = overLegal();
    moving.over(todo);
    expect(moving.letGo()).toBe(false);
    moving = overLegal();
    moving.leaveWindow();
    moving.letGo();
    // Out of the window and back, beside the folder.
    moving = overLegal();
    moving.leaveWindow();
    moving.over(document.body);
    moving.letGo();
    // Into an app's frame: the page hears the dragleave, and nothing more until the dragend.
    moving = overLegal();
    moving.leaveInto(document.createElement("iframe"));
    moving.letGo();
    expect(refusal()).toEqual([]);

    // Back on the folder, it says why again.
    moving = overLegal();
    moving.leaveWindow();
    moving.over(legal);
    moving.letGo();
    expect(refusal()).toEqual(["You can read this folder, not change it."]);
  });

  it("a file of another shared folder; inside one folder it moves as before", async () => {
    fake.addSharedFolder("Legal");
    await mount();
    const plan = await row("plan.md", "Shared folders");
    expect(drag(plan, await row("Legal", "Shared folders"))).toBe(false);
    expect(refusal()).toEqual(["Only files and folders of My files can be added here."]);
    expect(drag(plan, await row("old", "Shared folders"))).toBe(true);
    await waitFor(() => expect(text("projects/brand/old/plan.md")).toBe("theirs"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the server's refusal shows in the dialog and nothing changes", async () => {
    await mount();
    drag(await row("todo.md"), await row("Brand", "Shared folders"));
    const d = await dialog("Add todo.md to Brand");
    await d.findByText("1 file.");
    brand.refusals.push(
      Response.json({ code: "archived", message: "The project is archived." }, { status: 409 }),
    );
    await press(d, "Move");
    await d.findByText("These files are archived, so they can't change.");
    expect(text("todo.md")).toBe("todo");
  });
});

/** KOBE-1209: the folder's rows are also inside each project it is attached to. */
describe("a shared folder shown inside a project", () => {
  const refusal = () =>
    toasts.error.mock.calls.map(([, o]) => (o as { description: string }).description);
  let notes: { readonly id: string } & FakeDirectProject;
  async function withLink() {
    notes = fake.addDirectProject("Notes");
    put("projects/notes/own.md", "own");
    fake.attached.attachToProject(notes.id, brand.id);
    const { user } = await mount();
    await user.click(await row("Notes", "Projects"));
    const link = await row("Brand", "Projects");
    await row("old", "Projects");
    return { user, link };
  }

  it("takes files of My files, and the focus goes to them there", async () => {
    const { link } = await withLink();
    expect(drag(await row("todo.md"), link)).toBe(true);
    await press(await dialog("Add todo.md to Brand"), "Copy");
    await closed();
    expect(text("projects/brand/todo.md")).toBe("todo");
    await waitFor(async () =>
      expect(document.activeElement).toBe(await row("todo.md", "Projects")),
    );
    // Dropped in the other section, the focus goes there, wherever the member was before.
    drag(await row("docs"), await row("Brand", "Shared folders"));
    await press(await dialog("Add docs to Brand"), "Copy");
    await closed();
    await waitFor(async () =>
      expect(document.activeElement).toBe(await row("docs", "Shared folders")),
    );
  });

  it("takes files from the computer", async () => {
    await withLink();
    const files = transfer({ files: [new File(["n"], "new.md")] });
    expect(drag(null, await row("old", "Projects"), files)).toBe(true);
    await waitFor(() => expect(text("projects/brand/old/new.md")).toBe("n"));
  });

  it("its files move inside it, also between the two sections, and not to the project", async () => {
    await withLink();
    expect(drag(await row("plan.md", "Projects"), await row("Notes", "Projects"))).toBe(false);
    expect(drag(await row("own.md", "Projects"), await row("Brand", "Projects"))).toBe(false);
    const why = "Only files and folders of My files can be added here.";
    expect(refusal()).toEqual([why, why]);
    expect(drag(await row("plan.md", "Shared folders"), await row("old", "Projects"))).toBe(true);
    await waitFor(() => expect(text("projects/brand/old/plan.md")).toBe("theirs"));
    expect(text("projects/notes/own.md")).toBe("own");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refuses with the reason when it is archived or can only be read", async () => {
    const project = fake.projects.find((p) => p.id === brand.id);
    for (const [change, why] of [
      [{ archived_at: "2026-12-01T00:00:00Z" }, "This folder is archived, so it can't change."],
      [{ archived_at: null, my_role: "reader" }, "You can read this folder, not change it."],
    ] as const) {
      Object.assign(project ?? {}, change);
      notes = fake.addDirectProject(`Notes ${why.length}`);
      fake.attached.attachToProject(notes.id, brand.id);
      render(
        <IconActionProvider>
          <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fetchFn}>
            <Harness />
          </WorkspaceProjectsProvider>
        </IconActionProvider>,
      );
      await userEvent.setup().click(await row(`Notes ${why.length}`, "Projects"));
      toasts.error.mockClear();
      expect(drag(await row("todo.md"), await row("Brand", "Projects"))).toBe(false);
      expect(refusal()).toEqual([why]);
      cleanup();
      localStorage.clear();
      sessionStorage.clear();
    }
  });
});

describe("an archived folder (KOBE-1210)", () => {
  const why = "This folder is archived, so it can't change.";
  const refusal = () =>
    toasts.error.mock.calls.map(([, o]) => (o as { description: string }).description);

  it("takes nothing and gives nothing away, and is no place to add to", async () => {
    Object.assign(fake.projects.find((p) => p.id === brand.id) ?? {}, {
      archived_at: "2026-12-01T00:00:00Z",
    });
    fake.addSharedFolder("Assets");
    const notes = fake.addDirectProject("Notes");
    fake.attached.attachToProject(notes.id, brand.id);
    render(
      <IconActionProvider>
        <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fetchFn}>
          <Harness />
        </WorkspaceProjectsProvider>
      </IconActionProvider>,
    );
    const user = userEvent.setup();
    await user.click(await row("Notes", "Projects"));
    const link = await row("Brand", "Projects");
    within(link).getByText("attached, archived");
    await user.click(link);
    const [old, plan] = [await row("old", "Projects"), await row("plan.md", "Projects")];
    const before = [...fake.workspaceFiles.keys()].sort();

    for (const [from, to] of [
      [await row("todo.md"), link],
      [await row("docs"), old],
      [plan, old],
    ] as const) {
      toasts.error.mockClear();
      expect(drag(from, to)).toBe(false);
      expect(refusal()).toEqual([why]);
    }
    for (const to of [
      await row("Notes", "Projects"),
      await row("Assets", "Shared folders"),
      await row("docs"),
    ]) {
      expect(drag(plan, to)).toBe(false);
    }
    expect(drag(null, old, transfer({ files: [new File(["n"], "new.md")] }))).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([...fake.workspaceFiles.keys()].sort()).toEqual(before);
    expect(brand.added).toEqual([]);

    await user.click(within(plan).getByRole("button", { name: "Actions for plan.md" }));
    const menu = within(await screen.findByRole("menu", { name: "Actions for plan.md" }));
    for (const item of menu.queryAllByRole("menuitem", { name: /^(Rename|Move to|Delete)/ })) {
      expect(item.getAttribute("aria-disabled")).toBe("true");
    }
    await user.keyboard("{Escape}");

    await choose("todo.md", "Add to shared folder…");
    const d = await dialog("Add todo.md to a shared folder");
    const pick = d.getByRole<HTMLSelectElement>("combobox", { name: "Shared folder" });
    expect([...pick.options].map((o) => o.text)).toEqual(["Assets"]);
  });
});

describe("other ways in", () => {
  it("files from the computer are uploaded there, as one version", async () => {
    await mount();
    const files = transfer({ files: [new File(["n"], "new.md"), new File(["m"], "more.md")] });
    expect(drag(null, await row("old", "Shared folders"), files)).toBe(true);
    await waitFor(() => expect(text("projects/brand/old/new.md")).toBe("n"));
    expect(brand.versions).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a project that saves directly asks the same", async () => {
    const notes = fake.addDirectProject("Notes");
    await mount();
    drag(await row("todo.md"), await row("Notes", "Projects"));
    await press(await dialog("Add todo.md to Notes"), "Copy");
    await closed();
    expect(notes.added).toHaveLength(1);
  });

  it("Add to shared folder… picks a folder, then is the same dialog (ac-7)", async () => {
    fake.addSharedFolder("Assets");
    await mount();
    const user = await choose("plan.md", "Add to shared folder…");
    const d = await dialog("Add plan.md to a shared folder");
    const pick = d.getByRole<HTMLSelectElement>("combobox", { name: "Shared folder" });
    expect([...pick.options].map((o) => o.text)).toEqual(["Assets", "Brand", "Brand / old"]);
    await user.selectOptions(pick, "Brand");
    await d.findByText(/1 name is taken already/);
    await user.selectOptions(pick, "Brand / old");
    await waitFor(() => expect(d.queryByText(/taken already/)).toBeNull());
    await press(d, "Copy");
    await closed();
    expect(brand.added).toMatchObject([{ paths: ["plan.md"], folder: "old" }]);
  });

  it("the item is there only with a shared folder to add to", async () => {
    const project = fake.projects.find((p) => p.id === brand.id);
    if (project) project["my_role"] = "reader";
    await mount();
    await userEvent
      .setup()
      .click(within(await row("todo.md")).getByRole("button", { name: "Actions for todo.md" }));
    const menu = within(await screen.findByRole("menu", { name: "Actions for todo.md" }));
    expect(menu.queryByRole("menuitem", { name: "Add to shared folder…" })).toBeNull();
  });

  it("Move to… into a shared folder asks too: everybody gets to read the file", async () => {
    await mount();
    const user = await choose("todo.md", "Move to…");
    const move = await dialog("Move todo.md to");
    await user.click(move.getByRole("radio", { name: "projects/brand" }));
    await user.click(move.getByRole("button", { name: "Move here" }));
    await press(await dialog("Add todo.md to Brand"), "Move");
    await closed();
    expect([text("todo.md"), text("projects/brand/todo.md")]).toEqual([undefined, "todo"]);
  });
});
