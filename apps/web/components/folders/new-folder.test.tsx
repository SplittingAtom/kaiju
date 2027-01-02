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
import type * as Toasts from "../../lib/ui/toast";
import { must } from "../../lib/testing/must";
import { openApp } from "../chat/testing";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM, wireProject } from "../projects/workspace-testing";
import { IconActionProvider } from "../shell/icon-action";

const AUDIENCE =
  "Everyone in this workspace will be able to read its files. Workspace admins and contributors will be able to edit them.";
const HASH = "f".repeat(64);
const SHARE = "POST /v1/projects/from-folder";
const COPY = "POST /v1/projects/p-budget/copy-to-folder";
const PREVIEW = "GET /v1/projects/from-folder/preview?path=notes&kind=folder";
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
/** The server answers a share or a copy once this is done. */
let gate: Promise<void> | undefined;
const held = () => {
  let open = () => {};
  gate = new Promise((resolve) => (open = resolve));
  return () => act(async () => open());
};
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("../../lib/ui/toast", async (original) => {
  const real = await original<typeof Toasts>();
  return { ...real, toast: { ...real.toast, ...toasts } };
});
const onMoved = vi.fn<(from: string, to: string) => void>();
const onFolderMade = vi.fn<() => void>();

beforeEach(() => {
  onMoved.mockClear();
  onFolderMade.mockClear();
  toasts.success.mockClear();
  toasts.error.mockClear();
  gate = undefined;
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
    [PREVIEW]: [200, { files: 2, files_sha256: HASH, hidden: [], hidden_count: 0 }],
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
    if (/from-folder$|copy-to-folder$/.test(String(input))) await gate;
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

/** The dialog has said what moves. */
const counted = () => screen.findByText(/files? moves?\.$/);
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
  it("shows the new list and shares nothing when files were added since (KOBE-1206)", async () => {
    const other = "e".repeat(64);
    routes[PREVIEW] = [
      [200, { files: 2, files_sha256: HASH, hidden: [], hidden_count: 0 }],
      [200, { files: 3, files_sha256: other, hidden: [".env"], hidden_count: 1 }],
    ];
    const message = "Files were added or removed since you looked, so nothing was shared.";
    routes[SHARE] = [
      [409, { code: "files_changed", message }],
      [201, made],
    ];
    const { user, posted } = mount();
    const { menu } = await menuOf(user, "notes", "My files");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    await screen.findByText("2 files move.");
    await user.click(screen.getByRole("button", { name: "Share" }));
    await screen.findByText("3 files move.");
    expect(screen.getByText(/can hold passwords or keys: \.env\./)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Share" }));
    await arrived();
    expect(posted()).toMatchObject([{ files_sha256: HASH }, { files_sha256: other }]);
  });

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
    await counted();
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
    expect(posted()).toEqual([
      { path: "notes", name: "Team notes", kind: "folder", files_sha256: HASH },
    ]);
    expect(onMoved).toHaveBeenCalledWith("notes", "projects/team-notes");
  });

  it("keeps the dialog open with the server's reason, and nothing moved", async () => {
    const message = "A file is larger than a shared folder's file may be (big.csv).";
    routes[SHARE] = [413, { code: "file_too_large", message }];
    const { user } = mount();
    const { menu } = await menuOf(user, "notes", "My files");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    const dialog = within(await screen.findByRole("dialog"));
    await counted();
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

describe("what goes along", () => {
  const openShare = async () => {
    const { user, posted } = mount();
    const { menu } = await menuOf(user, "notes", "My files");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    return { user, posted, dialog: within(await screen.findByRole("dialog")) };
  };
  const shareButton = (d: Awaited<ReturnType<typeof openShare>>["dialog"]) =>
    d.getByRole("button", { name: "Share" }) as HTMLButtonElement;

  it("counts the files, names hidden ones and leaves earlier versions out", async () => {
    routes[PREVIEW] = [
      200,
      { files: 1200, files_sha256: HASH, hidden: [".env", ".git/"], hidden_count: 7 },
    ];
    const { dialog } = await openShare();
    expect(await dialog.findByText("1,200 files move.")).toBeTruthy();
    expect(dialog.getByText(/go along too.*: \.env, \.git\/ and 5 more\.$/)).toBeTruthy();
    expect(dialog.getByText(/Earlier versions of its files don't go along/)).toBeTruthy();
  });

  it("can't share before it knows, and asks again", async () => {
    const good = routes[PREVIEW] as readonly [number, unknown];
    routes[PREVIEW] = [[503, { code: "busy", message: "Not now." }], good];
    const { user, dialog, posted } = await openShare();
    expect((await dialog.findByRole("alert")).textContent).toContain("Not now.");
    expect(shareButton(dialog).disabled).toBe(true);
    await user.type(dialog.getByRole("textbox"), "{Enter}");
    expect(posted()).toEqual([]);
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    expect(await dialog.findByText("2 files move.")).toBeTruthy();
    expect(shareButton(dialog).disabled).toBe(false);
  });
});

describe("while it runs it can't be called back", () => {
  const refusal = "The shared folder would pass your workspace's storage quota.";
  const start = async (what: "share" | "promote" | "copy") => {
    const answer = held();
    const made = mount();
    const [row, where, item, button] = {
      share: ["notes", "My files", "Share with workspace…", "Share"],
      promote: ["notes", "My files", "Promote to project…", "Promote"],
      copy: ["Budget plan", "Projects", "Copy to a new shared folder…", "Copy"],
    }[what] as [string, string, string, string];
    const { menu } = await menuOf(made.user, row, where);
    await made.user.click(menu.getByRole("menuitem", { name: item }));
    const dialog = within(await screen.findByRole("dialog"));
    await waitFor(() =>
      expect((dialog.getByRole("button", { name: button }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    await made.user.click(dialog.getByRole("button", { name: button }));
    await dialog.findByText(/can take a moment and can't be stopped/);
    return { ...made, dialog, answer };
  };

  it.each(["share", "promote", "copy"] as const)(
    "%s: Cancel and Escape do nothing, and a refusal shows in the dialog",
    async (what) => {
      routes[SHARE] = routes[COPY] = [507, { code: "quota_exceeded", message: refusal }];
      routes["GET /v1/projects/from-folder/preview?path=notes"] = routes[PREVIEW] as [
        number,
        unknown,
      ];
      const { user, dialog, answer } = await start(what);
      const cancel = dialog.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
      expect(cancel.disabled).toBe(true);
      await user.click(cancel);
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
      await user.keyboard("{Escape}");
      expect(screen.getByRole("dialog")).toBeTruthy();
      await answer();
      expect((await dialog.findByRole("alert")).textContent).toBe(refusal);
      expect(toasts.error).not.toHaveBeenCalled();
      expect(cancel.disabled).toBe(false);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each(["hidden", "gone"] as const)("a dialog that is %s ends in a toast", async (how) => {
    for (const ok of [true, false]) {
      if (!ok) routes[SHARE] = [507, { code: "quota_exceeded", message: refusal }];
      routes[FOLDERS] = [200, { projects: [] }];
      const { view, answer } = await start("share");
      if (how === "gone") view.unmount();
      else view.container.hidden = true;
      await answer();
      if (ok) {
        await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
        expect(toasts.success.mock.calls[0]?.[0]).toBe(
          "Shared notes with the workspace as Team notes",
        );
        expect(toasts.error).not.toHaveBeenCalled();
      } else {
        await waitFor(() =>
          expect(toasts.error).toHaveBeenCalledWith("notes was not shared", {
            description: refusal,
          }),
        );
      }
      cleanup();
    }
  });

  it("another row's dialog in its place stays open, and the lists follow", async () => {
    const { user, answer } = await start("share");
    const { menu } = await menuOf(user, "Budget plan", "Projects");
    await user.keyboard("{Escape}");
    expect(menu).toBeTruthy();
    const mine = await menuOf(user, "notes", "My files");
    await user.click(mine.menu.getByRole("menuitem", { name: "Delete" }));
    await answer();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(
      await within(tree("Shared folders")).findByRole("treeitem", { name: "Team notes" }),
    ).toBeTruthy();
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith("notes", "projects/team-notes"));
    expect(onFolderMade).not.toHaveBeenCalled();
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
    await counted();
    await user.click(within(dialog).getByRole("button", { name: "Share" }));
    await arrived();
    expect(posted()).toEqual([
      { path: "notes", name: "notes", kind: "folder", files_sha256: HASH },
    ]);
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

it.each(["collapsing the rail", "switching conversation"])(
  "a refusal is told after %s while the share runs",
  async (how) => {
    sessionStorage.clear();
    localStorage.clear();
    const message = "The shared folder would pass your workspace's storage quota.";
    const fake = new FakeKaiju();
    fake.teamRole = "contributor";
    fake.workspaceFiles.set("notes/todo.md", new TextEncoder().encode("one\n"));
    fake.workspaceDirs.add("notes");
    const answer = held();
    const fetchFn: typeof fetch = async (input, init) => {
      if (!String(input).endsWith("/from-folder")) return fake.fetch(input, init);
      await gate;
      return Response.json({ code: "quota_exceeded", message }, { status: 507 });
    };
    vi.stubGlobal("fetch", fetchFn);
    const thread = fake.addThread("Plan");
    const other = fake.addThread("Other");
    fake.addEntry(other, null, { role: "user", content: "elsewhere" });
    openApp({ fetch: fetchFn, eventSource: fake.eventSource } as unknown as FakeKaiju, thread);
    const user = userEvent.setup();
    await screen.findByRole("tree", { name: "My files" });
    const { menu } = await menuOf(user, "notes", "My files");
    await user.click(menu.getByRole("menuitem", { name: "Share with workspace…" }));
    await counted();
    const dialog = within(screen.getByRole("dialog", { name: /Share notes/ }));
    await user.click(dialog.getByRole("button", { name: "Share" }));
    await screen.findByText(/can't be stopped/);
    if (how === "collapsing the rail") {
      await user.click(screen.getByRole("button", { name: /Collapse the Workspace Rail/ }));
      await answer();
      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledWith("notes was not shared", { description: message }),
      );
    } else {
      act(() => {
        window.history.pushState(null, "", `/?thread=${other}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(await screen.findByText("elsewhere")).toBeTruthy();
      await answer();
      // The rail stays, and so does the dialog, in sight.
      expect((await screen.findByText(message)).closest("[role=dialog]")).toBeTruthy();
      expect(toasts.error).not.toHaveBeenCalled();
    }
  },
);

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
  await counted();
  await user.click(dialog.getByRole("button", { name: "Share" }));
  await screen.findByRole("region", { name: "Shared folder notes" });
  expect((await view()).state.doc.toString()).toBe("mine\n");
  expect(text("projects/notes/todo.md")).toBe("one\n");
  expect(fake.workspaceFiles.has("notes/todo.md")).toBe(false);
  await user.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(text("projects/notes/todo.md")).toBe("mine\n"));
});
