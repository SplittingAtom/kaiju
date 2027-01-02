// @vitest-environment happy-dom
/**
 * The Workspace Rail's Shared Folders section (KOBE-1204, ac-1, ac-2, ac-4; Shared Folders UI1,
 * UI4): every live folder with its files, apart from the projects, whether or not it is in the
 * member's sandbox; one line when there is none. Changing files: `folder-tree-actions.test.tsx`.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFilesApi, type FileEntry } from "../../lib/files/api";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM, wireProject } from "../projects/workspace-testing";
import { IconActionProvider } from "../shell/icon-action";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("../shell/use-navigate", () => ({ useNavigate: () => navigate }));

const FOLDERS = "GET /v1/projects?kind=folder&include_archived=true";
const entry = (path: string, type: "file" | "dir" = "dir") => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type,
  size_bytes: type === "dir" ? null : 10,
  mtime: "2026-11-01T10:00:00Z",
  source: "synced",
  area: path.startsWith("projects") ? "projects" : "workspace",
});
const wireFolder = (slug: string, over: Record<string, unknown> = {}) =>
  wireProject(slug, { kind: "folder", save_mode: "direct", edit_access: "contributors", ...over });
const headFile = (path: string) => ({
  id: path,
  path,
  size_bytes: 5,
  sha256: "a".repeat(64),
  added_at: "2026-11-01T10:00:00Z",
});

let routes: Parameters<typeof routedFetch>[0];
beforeEach(() => {
  navigate.mockClear();
  routes = {
    "POST /v1/workspace/wake": [202, { status: "waking" }],
    "GET /v1/workspace/files": [200, { path: "", entries: [entry("notes"), entry("projects")] }],
    // Brand is in the member's sandbox, and so is Old, which is archived; Legal is not.
    "GET /v1/workspace/files?path=projects": [
      200,
      {
        path: "projects",
        entries: [entry("projects/brand"), entry("projects/budget"), entry("projects/old")],
      },
    ],
    "GET /v1/workspace/files?path=projects%2Fbrand": [
      200,
      { path: "projects/brand", entries: [entry("projects/brand/logo.md", "file")] },
    ],
    "GET /v1/projects": [200, { projects: [wireProject("budget")] }],
    [FOLDERS]: [
      200,
      {
        projects: [
          wireFolder("brand", { my_role: "editor" }),
          wireFolder("legal", { my_role: "reader", description: "Contracts" }),
          wireFolder("old", { archived_at: "2026-11-02T00:00:00Z" }),
        ],
      },
    ],
    "GET /v1/projects/p-legal/files": [
      200,
      { files: [headFile("terms.md"), headFile("drafts/.keep")] },
    ],
    "GET /v1/me/checkouts": [200, { checkouts: [] }],
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const onOpenFile = vi.fn<(entry: FileEntry) => void>();

function Harness({
  fetchFn,
  canCreate,
  onCount,
}: {
  readonly fetchFn: typeof fetch;
  readonly canCreate: boolean;
  readonly onCount: (n: number | null) => void;
}) {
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
        onOpenFile={onOpenFile}
        onMention={() => undefined}
        sections={{ projects, folders, myFilesActions: null, onFolderCount: onCount }}
      />
    </div>
  );
}

function mount(canCreate = true) {
  const { fetchFn, calls } = routedFetch(routes);
  const onCount = vi.fn<(n: number | null) => void>();
  const view = render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={TEAM} fetchFn={fetchFn}>
        <Harness fetchFn={fetchFn} canCreate={canCreate} onCount={onCount} />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  return { calls, onCount, view };
}

const tree = () => screen.getByRole("tree", { name: "Shared folders" });
const row = (name: string) => within(tree()).findByRole("treeitem", { name });
const names = (within_: HTMLElement) =>
  within(within_)
    .queryAllByRole("treeitem")
    .map((r) => r.getAttribute("aria-label"));
const menuItems = async (name: string) => {
  const user = userEvent.setup();
  await user.click(within(await row(name)).getByRole("button", { name: `Actions for ${name}` }));
  const menu = await screen.findByRole("menu", { name: `Actions for ${name}` });
  return {
    user,
    menu,
    items: within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent),
  };
};

describe("the Shared Folders section (ac-1)", () => {
  it("lists every live folder with the member's role, and keeps them out of Projects", async () => {
    const { onCount, view } = mount();
    const brand = await row("Brand plan");
    expect(within(brand).getByText("editor")).toBeTruthy();
    expect(within(await row("Legal plan")).getByText("reader")).toBeTruthy();
    expect(names(tree())).toEqual(["Brand plan", "Legal plan"]);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(2));
    // A folder in the sandbox sits beside the projects there, archived ones too.
    await waitFor(() =>
      expect(names(screen.getByRole("tree", { name: "Projects" }))).toEqual(["Budget plan"]),
    );
    await expectNoAxeViolations(view.container);
  });

  it("opens the files of a folder that is in no conversation, without its placeholder", async () => {
    mount();
    const user = userEvent.setup();
    const legal = await row("Legal plan");
    legal.focus();
    await user.keyboard("{ArrowRight}");
    await row("terms.md");
    expect(legal.getAttribute("aria-expanded")).toBe("true");
    const drafts = await row("drafts");
    drafts.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(drafts.getAttribute("aria-expanded")).toBe("true"));
    expect(names(tree())).not.toContain(".keep");
    (await row("terms.md")).focus();
    await user.keyboard("{Enter}");
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "projects/legal/terms.md" }),
    );
  });

  it("offers the folder's page, and no action of a project or on the folder itself", async () => {
    mount();
    const folder = await menuItems("Brand plan");
    expect(folder.items).toContain("Open folder page");
    for (const gone of ["Rename", "Delete", "Delete folder", "Move to…", "Open project page"]) {
      expect(folder.items).not.toContain(gone);
    }
    await folder.user.click(
      within(folder.menu).getByRole("menuitem", { name: "Open folder page" }),
    );
    expect(navigate).toHaveBeenCalledWith("/me/folders/p-brand");
  });

  it("refuses files dropped from the computer with a reason", async () => {
    const { calls } = mount();
    const csv = new File(["a"], "a.csv");
    const dataTransfer = {
      files: [csv],
      types: ["Files"],
      items: [{ kind: "file", getAsFile: () => csv, webkitGetAsEntry: () => null }],
      dropEffect: "none",
      getData: () => "",
      setData: () => undefined,
    };
    fireEvent.drop(await row("Legal plan"), { dataTransfer });
    expect(screen.getByText("You can read this folder, not change it.")).toBeTruthy();
    fireEvent.drop(await row("Brand plan"), { dataTransfer });
    expect(
      screen.getByText("Files can't be dropped on Brand plan yet: select it, then use Upload."),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.url === "/v1/workspace/files")).toBe(false);
  });

  it("shows one line, Share a folder, when there is none", async () => {
    routes[FOLDERS] = [200, { projects: [] }];
    mount();
    const link = await screen.findByRole("link", { name: "Share a folder" });
    expect(link.getAttribute("href")).toBe("/me/folders#new");
    expect(screen.getByTestId("folders").textContent).toBe("Share a folder");
  });

  it("does not offer that to a member who can't create one (ac-2)", async () => {
    routes[FOLDERS] = [200, { projects: [] }];
    mount(false);
    expect(await screen.findByText("No shared folders yet.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Share a folder" })).toBeNull();
  });

  it("keeps the projects when the folders can't be read, and reads them again on request", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const good = routes[FOLDERS] as readonly [number, unknown];
    routes[FOLDERS] = [500, { code: "internal", message: "down" }];
    mount();
    expect(await screen.findByText(/The shared folders could not be read/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Share a folder" })).toBeNull();
    expect(
      await within(screen.getByRole("tree", { name: "Projects" })).findByRole("treeitem", {
        name: "Budget plan",
      }),
    ).toBeTruthy();
    routes[FOLDERS] = good;
    await userEvent
      .setup()
      .click(within(screen.getByTestId("folders")).getByRole("button", { name: "Try again" }));
    expect(await row("Brand plan")).toBeTruthy();
  });
});

describe("New and Updated marks (KOBE-1207)", () => {
  const LEGAL = "projects/p-legal";
  const opened = (calls: { method: string; url: string }[]) =>
    calls.filter((c) => c.method === "POST" && c.url.endsWith("/opened"));
  const read = (calls: { method: string; url: string }[]) =>
    calls.filter((c) => c.url.endsWith("/changes"));
  const described = (el: HTMLElement) =>
    document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;
  const marked = {
    files: [
      { path: "terms.md", mark: "updated" },
      { path: "drafts/one.md", mark: "new" },
    ],
  };
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    routes = {
      ...routes,
      [FOLDERS]: [
        200,
        {
          projects: [
            wireFolder("brand", { my_role: "editor" }),
            wireFolder("legal", { my_role: "reader", changed_files: { new: 1, updated: 1 } }),
          ],
        },
      ],
      [`GET /v1/${LEGAL}/files`]: [
        200,
        { files: [headFile("terms.md"), headFile("old.md"), headFile("drafts/one.md")] },
      ],
      [`GET /v1/${LEGAL}/changes`]: [200, marked],
      [`POST /v1/${LEGAL}/opened`]: [200, marked],
      "POST /v1/projects/p-brand/opened": [200, { files: [] }],
    };
  });

  it("opening a folder records it once and marks its files, in words", async () => {
    const { calls, view } = mount();
    const user = userEvent.setup();
    const legal = await row("Legal plan");
    expect(within(legal).getByText("2 changed")).toBeTruthy();
    expect(described(legal)).toContain("1 new file, 1 updated file");
    expect(described(await row("Brand plan"))).not.toContain("file");
    expect(opened(calls)).toEqual([]);

    await user.click(legal);
    const terms = await row("terms.md");
    expect(await within(terms).findByText("Updated")).toBeTruthy();
    expect(described(terms)).toMatch(/Updated, read-only/);
    expect(within(await row("old.md")).queryByText(/New|Updated/)).toBeNull();
    expect(within(await row("drafts")).getByText("1 new")).toBeTruthy();
    await user.click(await row("drafts"));
    expect(within(await row("one.md")).getByText("New")).toBeTruthy();
    expect(opened(calls)).toHaveLength(1);
    expect(read(calls)).toEqual([]);

    // Closing it is not opening it.
    await user.click(await row("Legal plan"));
    expect(opened(calls)).toHaveLength(1);
    await expectNoAxeViolations(view.container);
  });

  it("a folder that is open from before shows its marks without a visit; opening a file is one", async () => {
    const first = mount();
    const user = userEvent.setup();
    await user.click(await row("Legal plan"));
    await row("terms.md");
    first.view.unmount();
    onOpenFile.mockClear();

    const { calls } = mount();
    const terms = await row("terms.md");
    expect(await within(terms).findByText("Updated")).toBeTruthy();
    expect(opened(calls)).toEqual([]);
    expect(read(calls)).toHaveLength(1);
    await user.click(terms);
    expect(opened(calls)).toHaveLength(1);
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });

  it("asks nothing for an open folder without changes, and works when marks can't be read", async () => {
    routes["POST /v1/projects/p-brand/opened"] = [500, { code: "internal", message: "no" }];
    const first = mount();
    const user = userEvent.setup();
    await user.click(await row("Brand plan"));
    expect(await row("logo.md")).toBeTruthy();
    first.view.unmount();
    const { calls } = mount();
    await row("logo.md");
    expect([...read(calls), ...opened(calls)]).toEqual([]);
  });
});
