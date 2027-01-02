// @vitest-environment happy-dom
/**
 * Attached folders in the Workspace Rail (KOBE-1209, ac-2; Shared Folders AT1): links under an open
 * project to the same files, the active mark for the conversation on screen, and attaching from a
 * row's menu.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFilesApi, type FileEntry } from "../../lib/files/api";
import type { ConversationFolder } from "../../lib/folders/conversation-folders";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM, wireProject } from "../projects/workspace-testing";
import { IconActionProvider } from "../shell/icon-action";
import type { FoldersHere } from "./folders-in-tree";

vi.mock("../shell/use-navigate", () => ({ useNavigate: () => vi.fn() }));

const wireFolder = (slug: string, over: Record<string, unknown> = {}) =>
  wireProject(slug, { kind: "folder", save_mode: "direct", edit_access: "contributors", ...over });
const headFile = (path: string) => ({
  id: path,
  path,
  size_bytes: 5,
  sha256: "a".repeat(64),
  added_at: "2026-11-01T10:00:00Z",
});
const attached = (...slugs: string[]) => ({
  limit: 10,
  folders: slugs.map((slug) => ({
    id: `p-${slug}`,
    slug,
    name: `${slug} plan`,
    description: "",
    archived_at: null,
    sources: ["project"],
  })),
});
const here = (slug: string, over: Partial<ConversationFolder> = {}): ConversationFolder => ({
  id: `p-${slug}`,
  slug,
  name: slug,
  archivedAt: null,
  sources: ["conversation"],
  available: true,
  ...over,
});

let routes: Parameters<typeof routedFetch>[0];
beforeEach(() => {
  localStorage.clear();
  routes = {
    "POST /v1/workspace/wake": [202, { status: "waking" }],
    "GET /v1/workspace/files": [200, { path: "", entries: [] }],
    "GET /v1/projects": [200, { projects: [wireProject("budget"), wireProject("travel")] }],
    "GET /v1/projects?kind=folder&include_archived=true": [
      200,
      { projects: [wireFolder("brand"), wireFolder("legal")] },
    ],
    "GET /v1/projects/p-budget/files": [200, { files: [headFile("plan.md")] }],
    "GET /v1/projects/p-travel/files": [200, { files: [] }],
    "GET /v1/projects/p-brand/files": [200, { files: [headFile("logo.md")] }],
    "GET /v1/projects/p-budget/folders": [200, attached("brand")],
    "GET /v1/projects/p-travel/folders": [200, attached("brand")],
    "GET /v1/me/checkouts": [200, { checkouts: [] }],
  };
});
afterEach(cleanup);

const onOpenFile = vi.fn<(entry: FileEntry) => void>();

function Harness({ fetchFn, current }: { fetchFn: typeof fetch; current: FoldersHere | null }) {
  const [projects, setProjects] = useState<HTMLElement | null>(null);
  const [folders, setFolders] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div ref={setProjects} />
      <div ref={setFolders} />
      <FileBrowser
        api={createFilesApi(TEAM, fetchFn)}
        refreshAfterWakeMs={60_000}
        onOpenFile={onOpenFile}
        conversationFolders={current}
        sections={{ projects, folders, myFilesActions: null }}
      />
    </div>
  );
}

function mount(current: FoldersHere | null = null) {
  const { fetchFn, calls } = routedFetch(routes);
  const view = render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={TEAM} fetchFn={fetchFn}>
        <Harness fetchFn={fetchFn} current={current} />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  return { calls, view };
}

const tree = (name: string) => screen.getByRole("tree", { name });
const row = (name: string, inTree = "Projects") =>
  within(tree(inTree)).findByRole("treeitem", { name });
const names = (inTree: string) =>
  within(tree(inTree))
    .queryAllByRole("treeitem")
    .map((r) => `${r.getAttribute("aria-level")} ${r.getAttribute("aria-label")}`);
const open = async (name: string) => {
  (await row(name)).focus();
  await userEvent.setup().keyboard("{ArrowRight}");
};

describe("a project's attached folders", () => {
  it("are links after its own files, to the files of the folder", async () => {
    const { calls, view } = mount();
    await row("Budget plan");
    expect(calls.some((c) => c.url.endsWith("/folders"))).toBe(false); // read once it is open
    await open("Budget plan");
    const link = await row("Brand plan");
    await row("plan.md");
    await waitFor(() => expect(link.getAttribute("aria-setsize")).toBe("2"));
    expect(link.getAttribute("aria-posinset")).toBe("2");
    expect((await row("plan.md")).getAttribute("aria-setsize")).toBe("2");
    expect(within(link).getByText("attached")).toBeTruthy();
    const words = link.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(words)?.textContent).toContain("Shared folder, attached");
    await open("Brand plan");
    await row("logo.md");
    expect(names("Projects")).toEqual([
      "1 Budget plan",
      "2 plan.md",
      "2 Brand plan",
      "3 logo.md",
      "1 Travel plan",
    ]);
    (await row("logo.md")).focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "projects/brand/logo.md" }),
    );
    await expectNoAxeViolations(view.container);
  });

  it("keep the keyboard apart when two projects have the same folder", async () => {
    mount();
    await open("Budget plan");
    await row("Brand plan");
    await open("Travel plan");
    await waitFor(() =>
      expect(names("Projects").filter((n) => n === "2 Brand plan")).toHaveLength(2),
    );
    const rows = within(tree("Projects")).getAllByRole("treeitem");
    rows[0]?.focus();
    const user = userEvent.setup();
    for (const next of rows.slice(1)) {
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(next);
    }
  });

  it("keep the focus where the member was when a file's dialog closes", async () => {
    mount();
    await open("Budget plan");
    await row("Brand plan");
    await open("Brand plan");
    (await row("logo.md")).focus();
    const user = userEvent.setup();
    await user.keyboard("{F2}");
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(async () => expect(document.activeElement).toBe(await row("logo.md")));
  });
});

describe("the conversation on screen", () => {
  const menu = async (name: string) => {
    const user = userEvent.setup();
    const folder = await row(name, "Shared folders");
    await user.click(within(folder).getByRole("button", { name: `Actions for ${name}` }));
    const items = await screen.findByRole("menu", { name: `Actions for ${name}` });
    return { user, items };
  };

  it("marks its folders active, and attaches or detaches from a folder's menu", async () => {
    const set = vi.fn<FoldersHere["set"]>().mockResolvedValue(undefined);
    mount({ folders: [here("brand")], canChange: true, set });
    const active = { name: "Active in this conversation" };
    expect(within(await row("Brand plan", "Shared folders")).getByRole("img", active)).toBeTruthy();
    expect(within(await row("Legal plan", "Shared folders")).queryByRole("img", active)).toBeNull();
    const legal = await menu("Legal plan");
    await legal.user.click(
      within(legal.items).getByRole("menuitem", { name: "Attach to this conversation" }),
    );
    expect(set).toHaveBeenCalledWith("p-legal", true);
    expect(await screen.findByText("Attached Legal plan to this conversation")).toBeTruthy();
    const brand = await menu("Brand plan");
    await brand.user.click(
      within(brand.items).getByRole("menuitem", { name: "Detach from this conversation" }),
    );
    expect(set).toHaveBeenCalledWith("p-brand", false);
  });

  it("says why it was refused", async () => {
    const set = vi.fn<FoldersHere["set"]>().mockResolvedValue("You have attached 20.");
    mount({ folders: [], canChange: true, set });
    const { user, items } = await menu("Legal plan");
    await user.click(within(items).getByRole("menuitem", { name: "Attach to this conversation" }));
    expect(await screen.findByText("You have attached 20.")).toBeTruthy();
  });

  it("offers nothing to who can't attach, nor for a folder of the project", async () => {
    const set = vi.fn<FoldersHere["set"]>();
    mount({ folders: [here("brand", { sources: ["project"] })], canChange: true, set });
    const { items } = await menu("Brand plan");
    expect(within(items).queryByRole("menuitem", { name: /this conversation/ })).toBeNull();
    cleanup();
    mount({ folders: [here("brand", { available: false })], canChange: false, set });
    const brand = await menu("Brand plan");
    expect(within(brand.items).queryByRole("menuitem", { name: /this conversation/ })).toBeNull();
    await brand.user.keyboard("{Escape}");
    expect(within(await row("Brand plan", "Shared folders")).queryByRole("img")).toBeNull();
  });

  it("shows an archived folder while the conversation has it, to read and take off (KOBE-1210)", async () => {
    const archived_at = "2026-11-02T00:00:00Z";
    routes["GET /v1/projects?kind=folder&include_archived=true"] = [
      200,
      { projects: [wireFolder("brand", { archived_at }), wireFolder("old", { archived_at })] },
    ];
    const set = vi.fn<FoldersHere["set"]>().mockResolvedValue(undefined);
    mount({ folders: [here("brand", { archivedAt: archived_at })], canChange: true, set });
    const brand = await row("Brand plan", "Shared folders");
    expect(names("Shared folders")).toEqual(["1 Brand plan"]);
    expect(within(brand).getByText("Archived")).toBeTruthy();
    expect(
      document.getElementById(brand.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toMatch(/Archived/);
    // Not in the sandbox, its files list from the latest version.
    brand.focus();
    await userEvent.setup().keyboard("{ArrowRight}");
    await row("logo.md", "Shared folders");
    const { user, items } = await menu("Brand plan");
    expect(within(items).queryByRole("menuitem", { name: /Rename|Delete|Attach/ })).toBeNull();
    await user.click(
      within(items).getByRole("menuitem", { name: "Detach from this conversation" }),
    );
    expect(set).toHaveBeenCalledWith("p-brand", false);
    cleanup();
    // Another conversation: not listed.
    mount({ folders: [], canChange: true, set });
    expect(await screen.findByText("No shared folders yet.")).toBeTruthy();
  });

  it("says that a project's folder is archived (KOBE-1210)", async () => {
    routes["GET /v1/projects?kind=folder&include_archived=true"] = [
      200,
      { projects: [wireFolder("brand", { archived_at: "2026-11-02T00:00:00Z" })] },
    ];
    mount();
    await open("Budget plan");
    const link = await row("Brand plan");
    expect(within(link).getByText("attached, archived")).toBeTruthy();
    await open("Brand plan");
    await row("logo.md");
  });
});

describe("marks beside the attach marks (KOBE-1207)", () => {
  const counts = { changed_files: { new: 2, updated: 0 } };
  const marked = [
    200,
    {
      files: [
        { path: "logo.md", mark: "new" },
        { path: "in/deep.md", mark: "new" },
      ],
    },
  ] as const;
  const opened = (calls: readonly { method: string; url: string }[]) =>
    calls.filter((c) => c.method === "POST" && c.url.endsWith("/opened")).map((c) => c.url);
  const list = (...folders: unknown[]) => {
    routes["GET /v1/projects?kind=folder&include_archived=true"] = [200, { projects: folders }];
  };
  beforeEach(() => {
    sessionStorage.clear();
    routes["GET /v1/projects/p-brand/files"] = [
      200,
      { files: [headFile("logo.md"), headFile("in/deep.md")] },
    ];
    routes["POST /v1/projects/p-brand/opened"] = [...marked];
    routes["GET /v1/projects/p-brand/changes"] = [...marked];
  });

  it("opening a folder inside a project is a visit, and marks its files in both sections", async () => {
    list(wireFolder("brand", counts), wireFolder("legal"));
    const { calls, view } = mount({ folders: [here("brand")], canChange: true, set: vi.fn() });
    const user = userEvent.setup();
    await user.click(await row("Budget plan"));
    const link = await row("Brand plan");
    expect(opened(calls)).toEqual([]); // opening the project is not
    expect(within(link).getByText("2 new")).toBeTruthy();
    expect(within(link).getByText("attached")).toBeTruthy();
    expect(within(link).getByRole("img", { name: /active/i })).toBeTruthy();
    const words = document.getElementById(link.getAttribute("aria-describedby") ?? "");
    expect(words?.textContent).toMatch(/attached, .*2 new files/);

    await user.click(link);
    for (const section of ["Projects", "Shared folders"]) {
      const file = await row("logo.md", section);
      expect(await within(file).findByText("New")).toBeTruthy();
      expect(within(file).queryByText(/attached/)).toBeNull();
      expect(within(await row("in", section)).getByText("1 new")).toBeTruthy();
    }
    expect(opened(calls)).toEqual(["/v1/projects/p-brand/opened"]);
    await expectNoAxeViolations(view.container);
  });

  it("an archived folder says so, without marks, and opening it uses none up", async () => {
    list(wireFolder("brand", { archived_at: "2026-11-02T00:00:00Z" }), wireFolder("legal"));
    const { calls } = mount({ folders: [here("brand")], canChange: true, set: vi.fn() });
    const user = userEvent.setup();
    const brand = await row("Brand plan", "Shared folders");
    expect(within(brand).getByText("Archived")).toBeTruthy();
    await user.click(brand);
    const file = await row("logo.md", "Shared folders");
    await user.click(file);
    expect(within(file).queryByText("New")).toBeNull();
    expect(opened(calls)).toEqual([]);
  });
});
