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
import { answerConfirm, forbidNativeConfirm, holdApi, renderTeam, stubApi } from "../admin/testing";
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
  [`POST /v1/projects/${F}/opened`]: [200, { files: [] }] as const,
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

  /** The answers of adding docs/a.md and docs/b.md, where a.md is taken by version `c…`. */
  const THEIRS = "c".repeat(64);
  const THEIR_FILE = {
    file_id: "x",
    sha256: THEIRS,
    size_bytes: 1,
    mime_type: "text/plain",
    changed_by: "u-bob",
    changed_at: "2026-10-02T10:00:00Z",
  };
  const save = `POST /v1/projects/${F}/save`;
  const uploadTwo = async (then: readonly (readonly [number, unknown])[] = []) => {
    const upload = (n: string) =>
      [
        `POST /v1/projects/${F}/uploads?path=docs%2F${n}.md`,
        [201, { upload_id: `up-${n}`, sha256: SHA, size_bytes: 1 }],
      ] as const;
    const conflicts = [{ path: "docs/a.md", reason: "name_taken", current: THEIR_FILE }];
    const calls = stubApi({
      ...base(),
      ...Object.fromEntries([upload("a"), upload("b")]),
      [save]: [
        [409, { code: "save_conflict", message: "Changed.", head_seq: 2, conflicts }],
        ...then,
        [200, { status: "saved", seq: 3, files: [] }],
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
    const asked = await screen.findByRole("alertdialog");
    await waitFor(() => expect(asked.contains(document.activeElement)).toBe(true));
    const question = within(asked);
    expect(question.getByText(/a\.md is there already, so nothing is uploaded yet/)).toBeTruthy();
    await expectNoAxeViolations(asked);
    const saves = () =>
      calls
        .filter((c) => `${c.method} ${c.url}` === save)
        .map((c) => JSON.parse(String(c.body)).changes as Record<string, unknown>[])
        .map((changes) => changes.map((c) => [c["path"], c["base_sha256"]]));
    return { user, question, saves };
  };

  it("adds files as one version; a taken name offers Replace", async () => {
    const { user, question, saves } = await uploadTwo();
    await user.click(question.getByRole("button", { name: "Replace" }));
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    expect(saves()).toEqual([
      [
        ["docs/a.md", null],
        ["docs/b.md", null],
      ],
      [
        ["docs/a.md", THEIRS],
        ["docs/b.md", null],
      ],
    ]);
  });

  it("or Keep both, which saves a copy", async () => {
    const { user, question, saves } = await uploadTwo();
    await user.click(question.getByRole("button", { name: "Keep both" }));
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    expect(saves()[1]).toEqual([
      ["docs/a-copy.md", null],
      ["docs/b.md", null],
    ]);
  });

  it("a Replace that failed can be tried again, and one that moved on is asked again", async () => {
    const { user, question, saves } = await uploadTwo([
      [507, { code: "quota_exceeded", message: "Try later." }],
      [
        409,
        {
          code: "save_conflict",
          message: "Changed.",
          head_seq: 3,
          conflicts: [{ path: "docs/b.md", reason: "name_taken", current: THEIR_FILE }],
        },
      ],
    ]);
    await user.click(question.getByRole("button", { name: "Replace" }));
    expect(await screen.findByText(/Try later\./)).toBeTruthy();
    await user.click(question.getByRole("button", { name: "Replace" }));
    expect(await question.findByText(/b\.md changed once more while you decided/)).toBeTruthy();
    await user.click(question.getByRole("button", { name: "Replace" }));
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The version of a.md agreed to before is still named.
    expect(saves().at(-1)).toEqual([
      ["docs/a.md", THEIRS],
      ["docs/b.md", THEIRS],
    ]);
  });

  it("Escape saves nothing and goes back to Add files", async () => {
    const { user, saves } = await uploadTwo();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add files" })),
    );
    expect(saves()).toHaveLength(1);
  });

  it("deletes the version of the file that is on screen", async () => {
    const calls = stubApi({
      ...base(),
      [`POST /v1/projects/${F}/save`]: [200, { status: "saved", seq: 3 }],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Delete logo.md" });
    await user.click(button);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(document.activeElement).toBe(button);
    await user.click(button);
    const ask = within(await screen.findByRole("alertdialog"));
    ask.getByText("Delete logo.md from Brand for everyone? Earlier versions stay in its History.");
    await user.click(ask.getByRole("button", { name: "Delete" }));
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
      // The file as the newest version has it: what the restore starts from.
      [`GET /v1/projects/${F}/commits/2`]: [
        200,
        {
          commit: commit(2),
          diff: [],
          tree: [{ path: "logo.md", size_bytes: 10, sha256: "b".repeat(64) }],
        },
      ],
      [`POST /v1/projects/${F}/commits/1/restore`]: [
        200,
        { status: "committed", seq: 3, commit_id: "c-3" },
      ],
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
    const post = must(calls.find((c) => c.url.endsWith("/commits/1/restore")));
    expect(JSON.parse(String(post.body))).toEqual({
      path: "logo.md",
      base_sha256: "b".repeat(64),
    });
  });

  it.each(["Files", "History"])(
    "a restore that ends after the member left History shows in %s (KOBE-1214)",
    async (shown) => {
      window.history.replaceState(null, "", `/me/folders/${F}#history`);
      const files = `GET /v1/projects/${F}/files`;
      const versions = `GET /v1/projects/${F}/commits`;
      const restore = `POST /v1/projects/${F}/commits/1/restore`;
      let restored = false;
      const routes = {
        ...base(),
        [`GET /v1/projects/${F}/commits/2`]: [
          200,
          { commit: commit(2), diff: [], tree: [] },
        ] as const,
        get [files]() {
          return [200, { files: [file("kept.md"), ...(restored ? [file()] : [])] }] as const;
        },
        get [versions]() {
          const all = [...(restored ? [commit(3)] : []), commit(2), commit(1)];
          return [200, { commits: all, next_before: null }] as const;
        },
        get [restore]() {
          restored = true;
          return [200, { status: "committed", seq: 3, commit_id: "c-3" }] as const;
        },
      };
      const calls = stubApi(routes);
      const answerRestore = holdApi(restore);
      renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "#1 changes" }));
      await user.click(await screen.findByText("All 1 files at this version"));
      await user.click(
        screen.getByRole("button", { name: "Restore logo.md from this version", hidden: true }),
      );
      await answerConfirm("Restore logo.md from #1?", "Restore file");
      await openTab("Files");
      await screen.findByRole("rowheader", { name: /kept\.md/ });
      if (shown === "History") {
        await openTab("History");
        await screen.findByRole("button", { name: "#2 changes" });
      }
      const marked = () => calls.filter((c) => c.url.endsWith("/opened")).length;
      const marksBefore = marked();
      answerRestore();
      if (shown === "History") await screen.findByRole("button", { name: "#3 changes" });
      else {
        await screen.findByRole("rowheader", { name: /logo\.md/ });
        expect(marked()).toBeGreaterThan(marksBefore);
      }
    },
  );

  it.each([
    ["Files", false],
    ["People", false],
    ["History", true],
  ])(
    "a restore that fails after the member left History says so on %s, until dismissed (KOBE-1214)",
    async (shown, thrown) => {
      window.history.replaceState(null, "", `/me/folders/${F}#history`);
      const restore = `POST /v1/projects/${F}/commits/1/restore`;
      const message = "Brand would be over 5 MB.";
      const calls = stubApi({
        ...base(),
        [`GET /v1/projects/${F}/commits/2`]: [200, { commit: commit(2), diff: [], tree: [] }],
        [restore]: [409, { code: "marked_folder_full", message }],
      });
      const answerRestore = holdApi(restore, thrown);
      renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
      const user = userEvent.setup();
      const ask = async () => {
        await user.click(await screen.findByRole("button", { name: "#1 changes" }));
        await user.click(await screen.findByText("All 1 files at this version"));
        await user.click(
          screen.getByRole("button", { name: "Restore logo.md from this version", hidden: true }),
        );
        await answerConfirm("Restore logo.md from #1?", "Restore file");
      };
      await ask();
      if (shown === "History") await openTab("Files");
      await openTab(shown);
      expect(screen.queryByRole("alert")).toBeNull();
      answerRestore();
      const said = (await screen.findByRole("alert")).textContent;
      if (!thrown) expect(said).toContain(message);
      // It stays over a change of tabs, and goes when dismissed.
      await openTab("Used in");
      expect(screen.getByRole("alert").textContent).toBe(said);
      await user.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByRole("alert")).toBeNull();
      // With History still open, it is said there, once.
      await openTab("History");
      const before = calls.length;
      await ask();
      await waitFor(() => expect(calls.length).toBeGreaterThan(before));
      await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
      expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    },
  );

  it("lets an owner revert the folder and say who can edit (SF3, SF9)", async () => {
    const calls = stubApi({
      ...base(),
      [`PATCH /v1/projects/${F}`]: [200, folder({ edit_access: "chosen" })],
      [`POST /v1/projects/${F}/commits/1/revert`]: [
        200,
        { status: "committed", seq: 3, commit_id: "c-3" },
      ],
    });
    renderTeam(<FolderPage folderId={F} />, { role: "contributor" });
    await openTab("History");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "#1 changes" }));
    await user.click(await screen.findByRole("button", { name: "Revert to #1" }));
    await answerConfirm("Revert Brand to #1?", "Revert");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/revert"))).toBe(true));
    const revert = must(calls.find((c) => c.url.endsWith("/revert")));
    expect(JSON.parse(String(revert.body))).toEqual({ head_seq: 2 });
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

  it("opens from a link that names it as a project, on the tab the link asks for", async () => {
    stubApi(base());
    window.history.replaceState(null, "", `/me/projects/${F}#history`);
    renderTeam(<ProjectDetailPage projectId={F} />, { role: "contributor" });
    const history = await screen.findByRole("tab", { name: "History" });
    await waitFor(() => expect(history.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByRole("tab", { name: "Used in" })).toBeTruthy();
    const back = screen.getByRole("link", { name: "All shared folders" });
    expect(back.getAttribute("href")).toBe("/me/folders");
    expect(screen.queryByRole("tab", { name: "Memory" })).toBeNull();
  });
});

describe("New and Updated marks on the page (KOBE-1207)", () => {
  const OPENED = `POST /v1/projects/${F}/opened`;

  it("opening the page records it and marks the files in words", async () => {
    const calls = stubApi({
      ...base(),
      [`GET /v1/projects/${F}/files`]: [200, { files: [file(), file("b.md"), file("c.md")] }],
      [OPENED]: [
        200,
        {
          files: [
            { path: "logo.md", mark: "updated" },
            { path: "b.md", mark: "new" },
          ],
        },
      ],
    });
    renderTeam(<FolderPage folderId={F} />);
    expect(await screen.findByRole("rowheader", { name: "logo.md Updated" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "b.md New" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "c.md" })).toBeTruthy();
    expect(calls.filter((c) => `${c.method} ${c.url}` === OPENED)).toHaveLength(1);
  });

  it("the files stay when the marks can't be read", async () => {
    stubApi({ ...base(), [OPENED]: [500, { code: "internal", message: "no" }] });
    renderTeam(<FolderPage folderId={F} />);
    expect(await screen.findByRole("rowheader", { name: "logo.md" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("History names the agent and the schedule, with hidden characters shown (ac-3)", async () => {
    const agent = { author_kind: "agent", author_user_id: "u-bob" };
    stubApi({
      ...base(),
      [`GET /v1/projects/${F}/commits`]: [
        200,
        {
          commits: [
            { ...commit(4), ...agent, agent_name: "Re\u202esearcher", by_schedule: true },
            { ...commit(3), ...agent, agent_name: null, by_schedule: false },
            { ...commit(2), ...agent },
            commit(1),
          ],
          next_before: null,
        },
      ],
    });
    renderTeam(<FolderPage folderId={F} />);
    await openTab("History");
    expect(
      await screen.findByRole("cell", {
        name: "Agent “Re⟨U+202E⟩searcher” for Bob, on a schedule",
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("cell", { name: "Agent for Bob" })).toHaveLength(2);
    expect(screen.getByRole("cell", { name: "Ada" })).toBeTruthy();
  });

  it("shows what hides in a name, a description and a message, and saves only what changed (KOBE-1214)", async () => {
    const raw = { name: "Re\u202esearch", description: "Notes\u2066x" };
    const calls = stubApi({
      ...base(raw),
      [`GET /v1/projects/${F}/commits`]: [
        200,
        { commits: [{ ...commit(1), message: "Sa\u202eved" }], next_before: null },
      ],
      [`PATCH /v1/projects/${F}`]: [200, folder(raw)],
    });
    const { container } = renderTeam(<FolderPage folderId={F} />);
    expect(await screen.findByRole("heading", { name: "Re\\u202esearch" })).toBeTruthy();
    expect(screen.getByText("Notes\\u2066x")).toBeTruthy();
    await openTab("History");
    expect(await screen.findByRole("cell", { name: "Sa\\u202eved" })).toBeTruthy();
    expect(container.textContent).not.toMatch(/[\u202e\u2066]/u);
    await openTab("Settings");
    const description = await screen.findByLabelText("Description");
    await userEvent.clear(description);
    await userEvent.type(description, "Notes");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toBe('{"description":"Notes"}'),
    );
  });
});
