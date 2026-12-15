// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { forbidNativeConfirm, answerConfirm, renderTeam, stubApi } from "../admin/testing";
import { ProjectDetailPage } from "./project-detail-page";
import { ProjectsPage } from "./projects-page";

const P = "p-1";
const project = (over: Record<string, unknown> = {}) => ({
  id: P,
  team_id: "t-1",
  slug: "launch",
  name: "Launch",
  description: "The Q4 launch",
  instructions: "Answer in French.",
  default_agent_id: null,
  my_role: "owner",
  file_count: 1,
  created_by: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  archived_at: null,
  ...over,
});
const member = (user_id: string, role = "editor") => ({
  user_id,
  role,
  added_at: "2026-10-02T10:00:00Z",
});
const file = (over: Record<string, unknown> = {}) => ({
  id: "f-1",
  project_id: P,
  path: "brief.md",
  size_bytes: 2048,
  sha256: "a".repeat(64),
  mime_type: "text/markdown",
  source: "upload",
  added_by: "u-me",
  added_at: "2026-10-02T10:00:00Z",
  ...over,
});
const ROSTER = {
  members: [
    {
      user_id: "u-me",
      name: "Ada",
      email: "ada@x.io",
      role: "contributor",
      joined_at: "2026-01-01T00:00:00Z",
    },
    {
      user_id: "u-bob",
      name: "Bob",
      email: "bob@x.io",
      role: "member",
      joined_at: "2026-01-01T00:00:00Z",
    },
    {
      user_id: "u-cy",
      name: "Cy",
      email: "cy@x.io",
      role: "member",
      joined_at: "2026-01-01T00:00:00Z",
    },
  ],
};
const AGENTS = {
  agents: [
    { id: "a-team", scope: "team", name: "Analyst" },
    { id: "a-me", scope: "personal", name: "Mine" },
  ],
  next_cursor: null,
};
const base = (over: Record<string, unknown> = {}) => ({
  [`GET /v1/projects/${P}`]: [200, project(over)] as const,
  [`GET /v1/projects/${P}/members`]: [
    200,
    { members: [member("u-me", "owner"), member("u-bob")] },
  ] as const,
  [`GET /v1/projects/${P}/files`]: [200, { files: [file()] }] as const,
  [`GET /v1/threads?project_id=${P}`]: [200, { threads: [], next_cursor: null }] as const,
  "GET /v1/team/members": [200, ROSTER] as const,
  "GET /v1/agents/runnable?limit=200": [200, AGENTS] as const,
});

/** The + beside "Projects (N)" (KOBE-999): the empty state has a labelled button of the same name. */
const newProject = async () =>
  must(
    (await screen.findAllByRole("button", { name: "New project" })).find((b) =>
      b.hasAttribute("data-list-add"),
    ),
  );

const memberRow = async (name: string) =>
  (await screen.findByRole("rowheader", { name })).closest("tr") as HTMLElement;

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("projects list and create (KOBE-164, ac-1)", () => {
  it("lists visible projects and links to each", async () => {
    stubApi({
      "GET /v1/projects": [
        200,
        { projects: [project(), project({ id: "p-2", name: "Ops", my_role: null })] },
      ],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
    });
    renderTeam(<ProjectsPage />, { role: "member" });
    const link = await screen.findByRole("link", { name: "Launch" });
    expect(link.getAttribute("href")).toBe(`/me/projects/${P}`);
    expect(screen.getByText("Team admin")).toBeTruthy();
    // A plain member cannot create projects.
    expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
  });

  it("creates a project with instructions and a team agent, saying every member reads it", async () => {
    const calls = stubApi({
      "GET /v1/projects": [200, { projects: [] }],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
      "POST /v1/projects": [201, project()],
    });
    renderTeam(<ProjectsPage />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(await newProject());
    // RV4: no visibility choice; the help text says where confidential work goes.
    expect(screen.queryByLabelText("Visibility")).toBeNull();
    expect(
      screen.getByText(/Confidential work belongs in a separate workspace or in My files/),
    ).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "Launch");
    await user.type(screen.getByLabelText("Instructions"), "Answer in French.");
    // Personal agents are not offered: the server only accepts team and gallery agents.
    const agent = screen.getByLabelText("Default agent");
    expect(within(agent).queryByText("Mine")).toBeNull();
    await user.selectOptions(agent, "Analyst");
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await screen.findByText("Created Launch.");
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({
      name: "Launch",
      description: "",
      instructions: "Answer in French.",
      default_agent_id: "a-team",
    });
    expect(post.headers.get("x-kaiju-team")).toBe("t-1");
  });

  it("explains a taken web name", async () => {
    stubApi({
      "GET /v1/projects": [200, { projects: [] }],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
      "POST /v1/projects": [409, { code: "slug_taken", message: "taken" }],
    });
    renderTeam(<ProjectsPage />, { role: "team_admin" });
    const user = userEvent.setup();
    await user.click(await newProject());
    // RV4: no visibility choice; the help text says where confidential work goes.
    expect(screen.queryByLabelText("Visibility")).toBeNull();
    expect(
      screen.getByText(/Confidential work belongs in a separate workspace or in My files/),
    ).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "Launch");
    await user.click(screen.getByRole("button", { name: "Create project" }));
    expect(await screen.findByText("Another project already uses that web name.")).toBeTruthy();
  });

  it("refuses instructions over 8 KiB before sending", async () => {
    const calls = stubApi({
      "GET /v1/projects": [200, { projects: [] }],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
    });
    renderTeam(<ProjectsPage />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(await newProject());
    await user.type(screen.getByLabelText("Name"), "Big");
    await user.click(screen.getByLabelText("Instructions"));
    await user.paste("x".repeat(8 * 1024 + 1));
    expect(screen.getByRole("alert").textContent).toMatch(/Too long/);
    expect(
      (screen.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("lists first with the count; New project opens in a side panel and Escape returns focus (KOBE-999)", async () => {
    stubApi({
      "GET /v1/projects": [200, { projects: [project()] }],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
    });
    const { container } = renderTeam(<ProjectsPage />, { role: "contributor" });
    expect(await screen.findByRole("heading", { name: "Projects (1)" })).toBeTruthy();
    await expectNoAxeViolations(container);
    const user = userEvent.setup();
    const plus = await newProject();
    await user.click(plus);
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(plus);
  });

  it("offers a labelled New project button on an empty list (LP-3)", async () => {
    stubApi({
      "GET /v1/projects": [200, { projects: [] }],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
    });
    renderTeam(<ProjectsPage />, { role: "contributor" });
    await screen.findByText("No projects yet.");
    const buttons = screen.getAllByRole("button", { name: "New project" });
    expect(buttons).toHaveLength(2);
    await userEvent.setup().click(must(buttons.find((b) => !b.hasAttribute("data-list-add"))));
    expect(await screen.findByRole("dialog", { name: "New project" })).toBeTruthy();
  });

  it("shows archived projects only when asked", async () => {
    const calls = stubApi({
      "GET /v1/projects": [200, { projects: [] }],
      "GET /v1/projects?include_archived=true": [
        200,
        { projects: [project({ archived_at: "2026-10-03T10:00:00Z" })] },
      ],
      "GET /v1/agents/runnable?limit=200": [200, AGENTS],
    });
    renderTeam(<ProjectsPage />, { role: "member" });
    await screen.findByText("No projects yet.");
    await userEvent.setup().click(screen.getByLabelText("Show archived projects"));
    expect(await screen.findByText(/\(archived\)/)).toBeTruthy();
    expect(calls.map((c) => c.url)).toContain("/v1/projects?include_archived=true");
  });
});

describe("project detail (KOBE-164, ac-1)", () => {
  it("edits settings with only the changed form values", async () => {
    const calls = stubApi({
      ...base(),
      [`PATCH /v1/projects/${P}`]: [200, project({ name: "Launch 2" })],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Launch 2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const patch = must(calls.find((c) => c.method === "PATCH"));
    expect(JSON.parse(String(patch.body))).toMatchObject({ name: "Launch 2" });
  });

  it("archives with confirmation and shows an archived project read-only", async () => {
    const calls = stubApi({
      ...base(),
      [`PATCH /v1/projects/${P}`]: [200, project({ archived_at: "2026-10-03T10:00:00Z" })],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Archive project" }));
    await answerConfirm("Archive Launch?", "Cancel");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    await userEvent.setup().click(screen.getByRole("button", { name: "Archive project" }));
    expect(await answerConfirm("Archive Launch?", "Archive project")).toMatch(/read-only/);
    await waitFor(() =>
      expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.body))).toEqual({
        archived: true,
      }),
    );
  });

  it("asks before deleting a project and sends nothing on Cancel", async () => {
    const calls = stubApi(base());
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Delete project" }));
    expect(await answerConfirm("Delete Launch for good?", "Cancel")).toMatch(/Archive it instead/);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("names uncommitted working copies before a delete (KOBE-780)", async () => {
    const copy = (user: string, changed: number) => ({
      project_id: P,
      slug: "launch",
      base_commit_id: null,
      base_commit_seq: null,
      created_at: "2026-10-03T10:00:00Z",
      updated_at: "2026-10-03T10:00:00Z",
      user_id: user,
      changed_files: changed,
    });
    stubApi({
      ...base(),
      [`GET /v1/projects/${P}/checkouts`]: [
        200,
        { checkouts: [copy("u-bob", 2), copy("u-carol", 1), copy("u-dan", 0)] },
      ],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Delete project" }));
    expect(await answerConfirm("Delete Launch for good?", "Cancel")).toMatch(
      /2 members have uncommitted changes in their working copies; deleting the project discards them/,
    );
  });

  it("sends the confirmed count and asks again when more work appeared (KOBE-780)", async () => {
    const calls = stubApi({
      ...base(),
      [`GET /v1/projects/${P}/checkouts`]: [200, { checkouts: [] }],
      [`DELETE /v1/projects/${P}?confirmed_uncommitted=0`]: [
        409,
        { code: "uncommitted_work", message: "Confirm again.", uncommitted_working_copies: 1 },
      ],
      [`DELETE /v1/projects/${P}?confirmed_uncommitted=1`]: [204],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Delete project" }));
    expect(await answerConfirm("Delete Launch for good?", "Delete project")).not.toMatch(
      /uncommitted/,
    );
    expect(await answerConfirm("Delete Launch for good?", "Delete project")).toMatch(
      /1 member has uncommitted changes in a working copy/,
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([
        `/v1/projects/${P}?confirmed_uncommitted=0`,
        `/v1/projects/${P}?confirmed_uncommitted=1`,
      ]),
    );
  });

  it("makes an archived project read-only for everyone", async () => {
    stubApi(base({ archived_at: "2026-10-03T10:00:00Z" }));
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "team_admin" });
    expect(await screen.findByText(/This project is archived and read-only/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect((screen.getByLabelText("Name") as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByRole("form", { name: "Add a member" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Add a file" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete brief/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
    // Restoring stays possible for an admin.
    expect(screen.getByRole("button", { name: "Restore project" })).toBeTruthy();
  });

  it("hides management from a plain member but keeps reading", async () => {
    stubApi(base({ my_role: "reader" }));
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "member" });
    expect(await screen.findByText(/Only the project's owners and team admins/)).toBeTruthy();
    await screen.findByText("brief.md");
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive project" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Add a member" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Add a file" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete brief/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Open to mount" }).getAttribute("href")).toBe(
      `/?project=${P}`,
    );
    expect(screen.getByRole("link", { name: "Project memory" }).getAttribute("href")).toBe(
      `/me/memory?project=${P}`,
    );
  });

  it("lets a team admin who is not listed manage it and open its memory (acts as owner, PR3)", async () => {
    stubApi(base({ my_role: null }));
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "team_admin" });
    await screen.findByRole("button", { name: "Save changes" }).catch(() => undefined);
    expect(await screen.findByRole("button", { name: "Archive project" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Project memory" })).toBeTruthy();
  });

  it("shows the server's 404 for a project you cannot see", async () => {
    stubApi({
      [`GET /v1/projects/${P}`]: [404, { code: "not_found", message: "No such project." }],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "member" });
    expect(await screen.findByText("No such project.")).toBeTruthy();
  });
});

describe("project members (KOBE-164, ac-1)", () => {
  it("adds a person who is not yet a member, with a role", async () => {
    const calls = stubApi({
      ...base(),
      [`POST /v1/projects/${P}/members`]: [201, member("u-cy", "owner")],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    expect(await screen.findByRole("heading", { name: "Members (2)" })).toBeTruthy();
    const user = userEvent.setup();
    const plus = screen.getByRole("button", { name: "Add a member" });
    await user.click(plus);
    const dialog = await screen.findByRole("dialog", { name: "Add a member" });
    const form = within(within(dialog).getByRole("form", { name: "Add a member" }));
    // Bob is already in: only Cy is offered (and Ada, who owns it, is listed already).
    expect(form.queryByRole("option", { name: /Bob/ })).toBeNull();
    await user.selectOptions(form.getByLabelText("Person"), "Cy (cy@x.io)");
    await user.selectOptions(form.getByLabelText("Role"), "owner");
    await user.click(form.getByRole("button", { name: "Add member" }));
    await screen.findByText("Added Cy.");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(plus));
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(String(post.body))).toEqual({ user_id: "u-cy", role: "owner" });
  });

  it("changes a role and removes a member after confirming", async () => {
    const calls = stubApi({
      ...base(),
      [`PATCH /v1/projects/${P}/members/u-bob`]: [200, member("u-bob", "owner")],
      [`DELETE /v1/projects/${P}/members/u-bob`]: [204],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    const user = userEvent.setup();
    const row = within(await memberRow("Bob"));
    await user.click(row.getByRole("button", { name: "Change the role of Bob" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Change the role of Bob" }));
    await user.selectOptions(dialog.getByLabelText("Project role"), "owner");
    await user.click(dialog.getByRole("button", { name: "Save role" }));
    await screen.findByText("Bob is now owner.");
    expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.body))).toEqual({
      role: "owner",
    });
    const remove = within(await memberRow("Bob")).getByRole("button", { name: "Remove Bob" });
    expect(remove.getAttribute("data-variant")).toBe("danger");
    await user.click(remove);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await answerConfirm("Remove Bob from this project?", "Remove");
    await screen.findByText("Removed Bob.");
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/members/u-bob"))).toBe(true);
  });

  it("moves focus to the next Remove after a member is removed, and sends nothing on Cancel", async () => {
    const calls = stubApi({
      ...base(),
      [`GET /v1/projects/${P}/members`]: [
        [200, { members: [member("u-me", "owner"), member("u-bob"), member("u-cy")] }],
        [200, { members: [member("u-me", "owner"), member("u-cy")] }],
      ],
      [`DELETE /v1/projects/${P}/members/u-bob`]: [204],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    const user = userEvent.setup();
    await user.click(within(await memberRow("Bob")).getByRole("button", { name: /Remove/ }));
    await answerConfirm("Remove Bob from this project?", "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(within(await memberRow("Bob")).getByRole("button", { name: /Remove/ }));
    await answerConfirm("Remove Bob from this project?", "Remove");
    await screen.findByText("Removed Bob.");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Remove Cy/ })),
    );
  });

  it("explains the last-owner refusal", async () => {
    stubApi({
      ...base(),
      [`DELETE /v1/projects/${P}/members/u-me`]: [409, { code: "last_owner", message: "x" }],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent
      .setup()
      .click(within(await memberRow("Ada (you)")).getByRole("button", { name: /Remove/ }));
    await answerConfirm(/from this project\?$/, "Remove");
    expect(await screen.findByText(/A project keeps at least one owner/)).toBeTruthy();
  });

  it("says that everyone else in the workspace reads the project, with no visibility control", async () => {
    stubApi({
      ...base(),
      [`GET /v1/projects/${P}/members`]: [200, { members: [member("u-me", "owner")] }],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    expect(await screen.findByText(/Everyone else in the workspace is a reader/)).toBeTruthy();
    expect(screen.queryByLabelText("Visibility")).toBeNull();
    expect(screen.queryByText(/Restricted/)).toBeNull();
  });
});

describe("project files (KOBE-164, ac-1)", () => {
  it("lists files and marks approved agent proposals", async () => {
    stubApi({
      ...base(),
      [`GET /v1/projects/${P}/files`]: [
        200,
        {
          files: [
            file(),
            file({
              id: "f-2",
              path: "notes/idea.txt",
              source: "proposal",
              added_by: "u-bob",
              size_bytes: 12,
            }),
          ],
        },
      ],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await screen.findByRole("rowheader", { name: /notes\/idea\.txt/ });
    expect(screen.getByText("2.0 KiB")).toBeTruthy();
    expect(screen.getAllByText("Proposed by an agent, approved")).toHaveLength(1);
    expect(
      screen.getByText(/Files an agent proposed and a person approved are marked below/),
    ).toBeTruthy();
  });

  it("marks a file whose path is too long to reach members' files (KOBE-780)", async () => {
    stubApi({
      ...base(),
      [`GET /v1/projects/${P}/files`]: [
        200,
        { files: [file(), file({ id: "f-2", path: "deep/long.md", path_too_long: true })] },
      ],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    const row = await screen.findByRole("rowheader", { name: /deep\/long\.md/ });
    expect(row.textContent).toContain("Path too long to appear in members' files");
    expect(screen.getAllByText(/Path too long to appear/)).toHaveLength(1);
  });

  it("uploads a file into a folder as multipart with the folder first", async () => {
    const calls = stubApi({
      ...base(),
      [`POST /v1/projects/${P}/files`]: [201, file({ path: "docs/a.txt" })],
    });
    const { container } = renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    expect(await screen.findByRole("heading", { name: "Files (1)" })).toBeTruthy();
    await expectNoAxeViolations(container);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a file" }));
    const form = within(
      within(await screen.findByRole("dialog", { name: "Add a file" })).getByRole("form", {
        name: "Add a file",
      }),
    );
    await user.type(form.getByLabelText("Folder (optional)"), "docs");
    await user.upload(
      form.getByLabelText("File"),
      new File(["hi"], "a.txt", { type: "text/plain" }),
    );
    await user.click(form.getByRole("button", { name: "Upload file" }));
    await screen.findByText("Added a.txt.");
    const post = must(calls.find((c) => c.method === "POST"));
    const body = post.body as FormData;
    expect([...body.keys()]).toEqual(["path", "file"]);
    expect(body.get("path")).toBe("docs");
    expect((body.get("file") as File).name).toBe("a.txt");
  });

  it("deletes a file after confirming; a refusal is shown", async () => {
    const calls = stubApi({
      ...base(),
      [`DELETE /v1/projects/${P}/files/f-1`]: [204],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Delete brief.md" }));
    await answerConfirm("Delete brief.md from this project?", "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await userEvent.setup().click(screen.getByRole("button", { name: "Delete brief.md" }));
    expect(await answerConfirm("Delete brief.md from this project?", "Delete file")).toMatch(
      /lose it at their next sync/,
    );
    await screen.findByText("Deleted brief.md.");
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("renders names, instructions and file names as plain text", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    stubApi({
      ...base({ name: evil, description: evil, instructions: evil }),
      [`GET /v1/projects/${P}/files`]: [200, { files: [file({ path: evil })] }],
      [`GET /v1/threads?project_id=${P}`]: [
        200,
        {
          threads: [
            {
              thread_id: "th-1",
              title: evil,
              status: "idle",
              owner_user_id: "u-bob",
              project_id: P,
              shared_to_project: true,
              last_activity_at: "2026-10-02T10:00:00Z",
            },
          ],
          next_cursor: null,
        },
      ],
    });
    const { container } = renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    await screen.findByRole("heading", { name: evil });
    await screen.findByRole("link", { name: evil });
    expect(container.querySelector("img")).toBeNull();
    expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe(evil);
  });
});

describe("project conversations (KOBE-164, ac-2)", () => {
  it("lists own and shared conversations; shared ones say read-only", async () => {
    stubApi({
      ...base(),
      [`GET /v1/threads?project_id=${P}`]: [
        200,
        {
          threads: [
            {
              thread_id: "th-1",
              title: "Mine",
              owner_user_id: "u-me",
              shared_to_project: true,
              last_activity_at: "2026-10-02T10:00:00Z",
            },
            {
              thread_id: "th-2",
              title: "Bob's plan",
              owner_user_id: "u-bob",
              shared_to_project: true,
              last_activity_at: "2026-10-02T09:00:00Z",
            },
          ],
          next_cursor: null,
        },
      ],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role: "contributor" });
    expect((await screen.findByRole("link", { name: "Bob's plan" })).getAttribute("href")).toBe(
      "/?thread=th-2",
    );
    expect(screen.getByText(/yours, shared with the project/)).toBeTruthy();
    expect(screen.getByText(/shared by Bob, read-only/)).toBeTruthy();
  });
});
