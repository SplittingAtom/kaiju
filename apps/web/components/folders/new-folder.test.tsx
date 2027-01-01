// @vitest-environment happy-dom
/**
 * KOBE-1205 in the Workspace Rail: Share with workspace… on a My files folder (ac-1), Copy to a new
 * shared folder… on a project, and Share a folder in the empty section; each says who will read and
 * edit before it sends anything, and the new folder shows in its section.
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { createFilesApi } from "../../lib/files/api";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM, wireProject } from "../projects/workspace-testing";
import { IconActionProvider } from "../shell/icon-action";

const AUDIENCE =
  "Everyone in this workspace will be able to read its files. Workspace admins and contributors will be able to edit them.";
const SHARE = "POST /v1/projects/from-folder";
const COPY = "POST /v1/projects/p-budget/copy-to-folder";
const FOLDERS = "GET /v1/projects?kind=folder&include_archived=true";
const dir = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "dir",
  size_bytes: null,
  mtime: "2026-11-01T10:00:00Z",
  source: "synced",
  area: path.startsWith("projects") ? "projects" : path === "uploads" ? "uploads" : "workspace",
});
const listing = (path: string, ...paths: string[]) =>
  [200, { path, entries: paths.map(dir) }] as const;
const made = wireProject("team-notes", {
  kind: "folder",
  save_mode: "direct",
  edit_access: "contributors",
  my_role: "owner",
  name: "Team notes",
});

let routes: Parameters<typeof routedFetch>[0];
const onMoved = vi.fn<(from: string, to: string) => void>();
const onFolderMade = vi.fn<() => void>();

beforeEach(() => {
  onMoved.mockClear();
  onFolderMade.mockClear();
  routes = {
    "POST /v1/workspace/wake": [202, { status: "waking" }],
    "GET /v1/workspace/files": listing("", "notes", "projects", "uploads"),
    "GET /v1/workspace/files?path=projects": listing("projects", "projects/budget"),
    "GET /v1/projects": [
      200,
      {
        projects: [
          wireProject("budget", { save_mode: "review" }),
          wireProject("site", { kind: "repo", save_mode: "review" }),
        ],
      },
    ],
    [FOLDERS]: [200, { projects: [] }],
    "GET /v1/projects/p-team-notes/files": [200, { files: [] }],
    "GET /v1/me/checkouts": [200, { checkouts: [] }],
    [SHARE]: [201, made],
    [COPY]: [201, made],
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({ fetchFn, canCreate }: { fetchFn: typeof fetch; canCreate: boolean }) {
  const [projects, setProjects] = useState<HTMLElement | null>(null);
  const [folders, setFolders] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div ref={setProjects} />
      <div ref={setFolders} data-testid="folders" />
      <FileBrowser
        api={createFilesApi(TEAM, fetchFn)}
        refreshAfterWakeMs={60_000}
        canCreateProjects={canCreate}
        onMoved={onMoved}
        sections={{ projects, folders, myFilesActions: null, onFolderMade }}
      />
    </div>
  );
}

function mount(canCreate = true) {
  const { fetchFn: answer, calls } = routedFetch(routes);
  const fetchFn: typeof fetch = async (input, init) => {
    const res = await answer(input, init);
    // The lists have the new folder from then on, not before.
    if (res.status === 201) routes[FOLDERS] = [200, { projects: [made] }];
    return res;
  };
  const view = render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={TEAM} fetchFn={fetchFn}>
        <Harness fetchFn={fetchFn} canCreate={canCreate} />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  const posted = () =>
    calls.filter((c) => c.method === "POST" && c.url.startsWith("/v1/projects")).map((c) => c.body);
  return { user: userEvent.setup(), view, posted };
}

const tree = (name: string) => screen.getByRole("tree", { name });
async function menuOf(user: ReturnType<typeof userEvent.setup>, name: string, where: string) {
  const row = await within(tree(where)).findByRole("treeitem", { name });
  await user.click(within(row).getByRole("button", { name: `Actions for ${name}` }));
  const menu = within(await screen.findByRole("menu", { name: `Actions for ${name}` }));
  return { menu, items: menu.getAllByRole("menuitem").map((i) => i.textContent) };
}
/** The new folder is in its section, which is open, and its row has the focus. */
async function arrived() {
  const row = await within(tree("Shared folders")).findByRole("treeitem", { name: "Team notes" });
  await waitFor(() => expect(onFolderMade).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(screen.queryByRole("dialog")).toBeNull();
}

describe("Share with workspace… (ac-1)", () => {
  it("says who will read and edit, then moves the folder and shows it", async () => {
    const { user, view, posted } = mount();
    const { menu, items } = await menuOf(user, "notes", "My files");
    const promote = items.indexOf("Promote to project…");
    expect(items[promote + 1]).toBe("Share with workspace…");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    const dialog = await screen.findByRole("dialog", { name: "Share notes with the workspace" });
    expect(dialog.textContent).toContain(AUDIENCE);
    expect(dialog.textContent).toContain("moves out of My files");
    expect(posted()).toEqual([]);
    await expectNoAxeViolations(view.container);
    const name = within(dialog).getByRole("textbox", { name: "Shared folder name" });
    expect(document.activeElement).toBe(name);
    await user.clear(name);
    await user.click(within(dialog).getByRole("button", { name: "Share" }));
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Type a name for the shared folder.",
    );
    await user.type(name, "Team notes");
    await user.click(within(dialog).getByRole("button", { name: "Share" }));
    await arrived();
    expect(posted()).toEqual([{ path: "notes", name: "Team notes", kind: "folder" }]);
    expect(onMoved).toHaveBeenCalledWith("notes", "projects/team-notes");
  });

  it("keeps the dialog open with the server's reason, and nothing moved", async () => {
    const message = "A file is larger than a shared folder's file may be (big.csv).";
    routes[SHARE] = [413, { code: "file_too_large", message }];
    const { user } = mount();
    const { menu } = await menuOf(user, "notes", "My files");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Share" }));
    expect((await dialog.findByRole("alert")).textContent).toBe(message);
    expect(onMoved).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is only on folders of My files, for members who can create one", async () => {
    const { user } = mount();
    expect((await menuOf(user, "uploads", "My files")).items).not.toContain(
      "Share with workspace…",
    );
    cleanup();
    const member = mount(false);
    for (const [name, where] of [
      ["notes", "My files"],
      ["Budget plan", "Projects"],
    ] as const) {
      const { items } = await menuOf(member.user, name, where);
      expect(items.join()).not.toMatch(/Share with|shared folder/);
      await member.user.keyboard("{Escape}");
    }
  });
});

describe("Copy to a new shared folder…", () => {
  it("is on a project, says what is copied and what stays, and shows the folder", async () => {
    const { user, posted } = mount();
    const { menu } = await menuOf(user, "Budget plan", "Projects");
    await user.click(menu.getByRole("menuitem", { name: "Copy to a new shared folder…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Copy Budget plan to a new shared folder",
    });
    for (const text of [AUDIENCE, "as last committed", "stay as they are"])
      expect(dialog.textContent).toContain(text);
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    await arrived();
    expect(posted()).toEqual([{ name: "Budget plan" }]);
    expect(onMoved).not.toHaveBeenCalled();
  });

  it("is not on a Repo", async () => {
    const { user } = mount();
    expect((await menuOf(user, "Site plan", "Projects")).items).not.toContain(
      "Copy to a new shared folder…",
    );
  });
});

describe("Share a folder, in the empty section", () => {
  it("offers the folders of My files, and a new empty one", async () => {
    const { user, posted } = mount();
    await user.click(await screen.findByRole("button", { name: "Share a folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Share a folder with the workspace" });
    expect(dialog.textContent).toContain(AUDIENCE);
    const choice = within(dialog).getByRole("combobox", { name: "Folder in My files" });
    expect([...choice.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["notes"]);
    const empty = within(dialog).getByRole("link", { name: "create an empty shared folder" });
    expect(empty.getAttribute("href")).toBe("/me/folders#new");
    await user.click(within(dialog).getByRole("button", { name: "Share" }));
    await arrived();
    expect(posted()).toEqual([{ path: "notes", name: "notes", kind: "folder" }]);
  });

  it("with no folder in My files only offers the new one", async () => {
    routes["GET /v1/workspace/files"] = listing("", "projects");
    const { user } = mount();
    await user.click(await screen.findByRole("button", { name: "Share a folder" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("My files has no folder to share.")).toBeTruthy();
    expect((dialog.getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

it("unsaved text in an open file of the folder goes along, still unsaved (ac-2)", async () => {
  sessionStorage.clear();
  localStorage.clear();
  const fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
  fake.teamRole = "contributor";
  const text = (path: string) => new TextDecoder().decode(fake.workspaceFiles.get(path));
  fake.workspaceFiles.set("notes/todo.md", new TextEncoder().encode("one\n"));
  fake.workspaceDirs.add("notes");
  const thread = fake.addThread("Plan");
  const u = fake.addEntry(thread, null, { role: "user", content: "hi" });
  fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const tab = "file:notes/todo.md";
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  openApp(fake, thread);
  const user = userEvent.setup();
  const view = async () =>
    must(EditorView.findFromDOM((await screen.findByLabelText("Edit todo.md")) as HTMLElement));
  await user.click(await screen.findByRole("button", { name: "Raw" }));
  const v = await view();
  act(() => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "mine\n" } }));
  const { menu } = await menuOf(user, "notes", "My files");
  await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
  const dialog = within(await screen.findByRole("dialog", { name: /Share notes/ }));
  await user.click(dialog.getByRole("button", { name: "Share" }));
  await screen.findByRole("region", { name: "Shared folder notes" });
  expect((await view()).state.doc.toString()).toBe("mine\n");
  expect(text("projects/notes/todo.md")).toBe("one\n");
  expect(fake.workspaceFiles.has("notes/todo.md")).toBe(false);
  await user.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(text("projects/notes/todo.md")).toBe("mine\n"));
});
