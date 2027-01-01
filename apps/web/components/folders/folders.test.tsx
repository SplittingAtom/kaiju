// @vitest-environment happy-dom
/**
 * The shared folders list and a folder's page (KOBE-1204, ac-2, ac-3, ac-4; Shared Folders SF3,
 * SF4, SF9, SF10, UI5, UI6).
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi } from "../admin/testing";
import { ProjectDetailPage } from "../projects/project-detail-page";
import { ProjectsPage } from "../projects/projects-page";
import { FolderPage } from "./folder-page";
import { FoldersPage } from "./folders-page";

const F = "f-1";
const SHA = "a".repeat(64);
const folder = (over: Record<string, unknown> = {}) => ({
  id: F,
  team_id: "t-1",
  slug: "brand",
  name: "Brand",
  description: "Logos and templates",
  instructions: "",
  default_agent_id: null,
  my_role: "owner",
  file_count: 1,
  created_by: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  archived_at: null,
  kind: "folder",
  save_mode: "direct",
  edit_access: "contributors",
  ...over,
});
const file = (path = "logo.md") => ({
  id: `id-${path}`,
  project_id: F,
  path,
  size_bytes: 2048,
  sha256: SHA,
  mime_type: "text/markdown",
  source: "upload",
  added_by: "u-me",
  added_at: "2026-10-02T10:00:00Z",
});
const commit = (seq: number) => ({
  id: `c-${seq}`,
  seq,
  message: `Saved ${seq}`,
  author_user_id: "u-me",
  author_kind: "user",
  file_count: 1,
  bytes: 10,
  created_at: "2026-10-02T10:00:00Z",
});
const person = (user_id: string, name: string, role: string) => ({
  user_id,
  name,
  email: `${user_id}@x.io`,
  role,
  joined_at: "2026-01-01T00:00:00Z",
});
const base = (over: Record<string, unknown> = {}) => ({
  [`GET /v1/projects/${F}`]: [200, folder(over)] as const,
  [`GET /v1/projects/${F}/files`]: [200, { files: [file(), file("empty/.keep")] }] as const,
  [`GET /v1/projects/${F}/members`]: [
    200,
    { members: [{ user_id: "u-me", role: "owner", added_at: "2026-10-02T10:00:00Z" }] },
  ] as const,
  [`GET /v1/projects/${F}/commits`]: [
    200,
    { commits: [commit(2), commit(1)], next_before: null },
  ] as const,
  [`GET /v1/projects/${F}/commits/1`]: [
    200,
    {
      commit: commit(1),
      diff: [],
      tree: [{ path: "logo.md", size_bytes: 10, sha256: SHA }],
    },
  ] as const,
  [`GET /v1/projects/${F}/used-in`]: [
    200,
    {
      projects: [
        { id: "p-1", name: "Launch", archived_at: null },
        { id: "p-2", name: "Old", archived_at: "2026-10-02T10:00:00Z" },
      ],
    },
  ] as const,
  "GET /v1/team/members": [
    200,
    { members: [person("u-me", "Ada", "contributor"), person("u-bob", "Bob", "member")] },
  ] as const,
});
const LIST = "GET /v1/projects?kind=folder";
const openTab = async (name: string) =>
  userEvent.setup().click(await screen.findByRole("tab", { name }));

beforeEach(() => {
  forbidNativeConfirm();
  window.history.replaceState(null, "", "/me/folders");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the list (ac-2)", () => {
  it("creates a shared folder, asking who can edit", async () => {
    const calls = stubApi({
      [LIST]: [200, { projects: [] }],
      "POST /v1/projects": [201, folder()],
    });
    renderTeam(<FoldersPage />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(
      must((await screen.findAllByRole("button", { name: "New shared folder" }))[0]),
    );
    const dialog = await screen.findByRole("dialog", { name: "New shared folder" });
    expect(dialog.textContent).toContain("Everyone in the workspace can read a shared folder.");
    await user.type(within(dialog).getByLabelText("Name"), "Brand");
    await user.selectOptions(within(dialog).getByLabelText("Who can edit"), "chosen");
    await user.click(within(dialog).getByRole("button", { name: "Create shared folder" }));
    expect(await screen.findByText("Created Brand.")).toBeTruthy();
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      kind: "folder",
      name: "Brand",
      description: "",
      edit_access: "chosen",
    });
  });

  it("opens the form when the rail's + asked for it, once", async () => {
    window.history.replaceState(null, "", "/me/folders#new");
    stubApi({ [LIST]: [200, { projects: [] }] });
    renderTeam(<FoldersPage />, { role: "contributor" });
    expect(await screen.findByRole("dialog", { name: "New shared folder" })).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("opens New project the same way", async () => {
    window.history.replaceState(null, "", "/me/projects#new");
    stubApi({ "GET /v1/projects": [200, { projects: [] }] });
    renderTeam(<ProjectsPage />, { role: "contributor" });
    expect(await screen.findByRole("dialog", { name: "New project" })).toBeTruthy();
  });

  it("offers a plain member no way to create one (SF4)", async () => {
    window.history.replaceState(null, "", "/me/folders#new");
    stubApi({ [LIST]: [200, { projects: [folder({ my_role: "reader" })] }] });
    renderTeam(<FoldersPage />, { role: "member" });
    const link = await screen.findByRole("link", { name: "Brand" });
    expect(link.getAttribute("href")).toBe(`/me/folders/${F}`);
    expect(screen.queryByRole("button", { name: "New shared folder" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tells Workspace admins a folder has no owner (SF10)", async () => {
    stubApi({
      [LIST]: [200, { projects: [folder({ my_role: null })] }],
      "GET /v1/projects/no-owner?kind=folder": [200, { projects: [folder({ my_role: null })] }],
    });
    renderTeam(<FoldersPage />);
    const link = await screen.findByRole("link", { name: "No owner: assign one" });
    expect(link.getAttribute("href")).toBe(`/me/folders/${F}#people`);
  });
});

describe("a folder's page (ac-3)", () => {
  it("has Files, History, People, Used in and Settings, and never asks for conversations", async () => {
    const calls = stubApi(base());
    const view = renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Files",
      "History",
      "People",
      "Used in",
      "Settings",
    ]);
    await screen.findByRole("rowheader", { name: "logo.md" });
    // What keeps an empty folder is not listed.
    expect(screen.queryByText("empty/.keep")).toBeNull();
    await expectNoAxeViolations(view.container);
    for (const name of ["History", "People", "Used in", "Settings"]) {
      await openTab(name);
      expect(await screen.findByRole("tabpanel", { name })).toBeTruthy();
      await expectNoAxeViolations(view.container);
      // UI6: a folder has versions; it is never called a project.
      expect(view.container.textContent).not.toMatch(/commit|check ?out|this project|memory/i);
    }
    expect(calls.some((c) => c.url.includes("threads"))).toBe(false);
  });

  it("moves between the tabs with the arrow keys (ac-4)", async () => {
    stubApi(base());
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    (await screen.findByRole("tab", { name: "Files" })).focus();
    await userEvent.setup().keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("History");
    expect(screen.getByRole("tab", { name: "History" }).getAttribute("aria-selected")).toBe("true");
  });

  it("lists the projects it is used in, and says why no conversation is shown", async () => {
    window.history.replaceState(null, "", `/me/folders/${F}#used-in`);
    stubApi(base());
    renderTeam(<FolderPage folderId={F} />, { role: "member" });
    const list = await screen.findByRole("list", { name: "Projects using this folder" });
    expect(within(list).getByRole("link", { name: "Launch" }).getAttribute("href")).toBe(
      "/me/projects/p-1",
    );
    expect(within(list).getAllByRole("listitem")[1]?.textContent).toBe("Old (archived)");
    expect(screen.getByText(/Conversations are private/)).toBeTruthy();
  });

  it("adds files as one save, and explains a name that is taken", async () => {
    const save = `POST /v1/projects/${F}/save`;
    const calls = stubApi({
      ...base(),
      [`POST /v1/projects/${F}/uploads?path=docs%2Fa.md`]: [
        201,
        { upload_id: "up-a", sha256: SHA, size_bytes: 1 },
      ],
      [`POST /v1/projects/${F}/uploads?path=docs%2Fb.md`]: [
        201,
        { upload_id: "up-b", sha256: SHA, size_bytes: 1 },
      ],
      [save]: [
        [
          409,
          {
            code: "save_conflict",
            message: "Changed.",
            head_seq: 2,
            conflicts: [{ path: "docs/a.md", reason: "name_taken" }],
          },
        ],
        [200, { status: "saved", seq: 3 }],
      ],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    await user.upload(within(dialog).getByLabelText("Files"), [
      new File(["a"], "a.md"),
      new File(["b"], "b.md"),
    ]);
    await user.type(within(dialog).getByLabelText("Folder inside (optional)"), "/docs/");
    await user.click(within(dialog).getByRole("button", { name: "Add files" }));
    expect(
      await within(dialog).findByText(
        /docs\/a\.md is already in this folder\. Nothing was saved\./,
      ),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add files" }));
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    const body = JSON.parse(String(must(calls.find((c) => `${c.method} ${c.url}` === save)).body));
    expect(body.changes).toEqual(
      ["a", "b"].map((n) => ({
        op: "put",
        path: `docs/${n}.md`,
        base_sha256: null,
        content: { from: "upload", upload_id: `up-${n}`, sha256: SHA, size_bytes: 1 },
      })),
    );
  });

  it("deletes the version of the file that is on screen", async () => {
    const calls = stubApi({
      ...base(),
      [`POST /v1/projects/${F}/save`]: [200, { status: "saved", seq: 3 }],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Delete logo.md" }));
    const text = await answerConfirm("Delete logo.md for everyone?", "Delete file");
    expect(text).toContain("You can restore it from History.");
    expect(await screen.findByText("Deleted logo.md.")).toBeTruthy();
    const post = must(calls.find((c) => c.url.endsWith("/save")));
    expect(JSON.parse(String(post.body))).toEqual({
      changes: [{ op: "delete", path: "logo.md", base_sha256: SHA }],
    });
  });

  it("lets an editor restore one file, not revert the folder (SF9)", async () => {
    window.history.replaceState(null, "", `/me/folders/${F}#history`);
    const calls = stubApi({
      ...base({ my_role: "editor" }),
      [`POST /v1/projects/${F}/commits/1/restore`]: [200, { status: "saved", seq: 3 }],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "#1 changes" }));
    await user.click(await screen.findByText("All 1 files at this version"));
    expect(screen.queryByRole("button", { name: "Revert to #1" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Restore logo.md from this version", hidden: true }),
    );
    await answerConfirm("Restore logo.md from #1?", "Restore file");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/commits/1/restore"))).toBe(true));
  });

  it("lets an owner revert the folder and say who can edit (SF3, SF9)", async () => {
    const calls = stubApi({
      ...base(),
      [`PATCH /v1/projects/${F}`]: [200, folder({ edit_access: "chosen" })],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    await openTab("History");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "#1 changes" }));
    expect(await screen.findByRole("button", { name: "Revert to #1" })).toBeTruthy();
    await openTab("People");
    await user.selectOptions(screen.getByLabelText("Who can edit"), "Only people I choose");
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect(JSON.parse(String(must(calls.find((c) => c.method === "PATCH")).body))).toEqual({
      edit_access: "chosen",
    });
  });

  it.each([
    ["a reader", { my_role: "reader" }, /You can read this folder, not change it/],
    ["an archived folder", { archived_at: "2026-10-03T10:00:00Z" }, /archived and read-only/],
  ])("shows %s a readable page without edit actions", async (_, over, note) => {
    stubApi(base(over));
    renderTeam(<FolderPage folderId={F} />, { role: "member" });
    expect(await screen.findByText(note)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Download logo.md" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete logo.md" })).toBeNull();
    await openTab("History");
    await userEvent.setup().click(await screen.findByRole("button", { name: "#1 changes" }));
    await screen.findByText("All 1 files at this version");
    expect(screen.queryByText(/^Revert|^Restore/)).toBeNull();
    await openTab("People");
    expect((await screen.findByLabelText("Who can edit")).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Add a member" })).toBeNull();
    await openTab("Settings");
    expect((await screen.findByLabelText("Name")).hasAttribute("readonly")).toBe(true);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("opens from a link that names it as a project", async () => {
    stubApi(base());
    renderTeam(<ProjectDetailPage projectId={F} />, { role: "contributor" });
    expect(await screen.findByRole("tab", { name: "Used in" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Memory" })).toBeNull();
  });
});
