// @vitest-environment happy-dom
/**
 * A project's page where changes are saved directly (KOBE-1203): its owner switches the mode
 * (ac-4); files are added and deleted as versions (ac-1); the History says version and there are no
 * working copies (ac-3). A project on Review changes and a Repo stay as they were (ac-5).
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { answerConfirm, forbidNativeConfirm, holdApi, renderTeam, stubApi } from "../admin/testing";
import { ProjectDetailPage } from "./project-detail-page";
import { wireProject } from "./workspace-testing";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("../shell/use-navigate", () => ({ useNavigate: () => navigate }));

const P = "p-notes";
const SHA = "a".repeat(64);
const FILE = {
  id: "f-1",
  project_id: P,
  path: "plan.md",
  size_bytes: 4,
  sha256: SHA,
  mime_type: "text/markdown",
  source: "upload",
  added_by: "u-me",
  added_at: "2026-11-02T10:00:00Z",
};
const commit = (seq: number) => ({
  id: `c-${seq}`,
  project_id: P,
  seq,
  parent_id: null,
  author_user_id: "u-me",
  author_kind: "user",
  thread_id: null,
  run_id: null,
  message: `Save ${seq}`,
  file_count: 1,
  bytes: 4,
  created_at: "2026-11-02T10:00:00Z",
});
const project = (over: Record<string, unknown>) =>
  wireProject("notes", { my_role: "owner", save_mode: "direct", ...over });
const routes = (over: Record<string, unknown> = {}) => ({
  [`GET /v1/projects/${P}`]: [200, project(over)] as const,
  [`GET /v1/projects/${P}/members`]: [
    200,
    { members: [{ user_id: "u-me", role: "owner", added_at: "2026-11-02T10:00:00Z" }] },
  ] as const,
  [`GET /v1/projects/${P}/files`]: [200, { files: [FILE] }] as const,
  [`GET /v1/projects/${P}/commits`]: [
    200,
    { commits: [commit(2), commit(1)], next_before: null },
  ] as const,
  [`GET /v1/threads?project_id=${P}`]: [200, { threads: [], next_cursor: null }] as const,
  "GET /v1/team/members": [
    200,
    {
      members: [
        { user_id: "u-me", name: "Ada", email: "a@x.io", role: "member", joined_at: "2026-01-01" },
      ],
    },
  ] as const,
  "GET /v1/agents/runnable?limit=200": [200, { agents: [], next_cursor: null }] as const,
});
const UPLOAD = { upload_id: "00000000-0000-4000-8000-000000000001", sha256: SHA, size_bytes: 1 };

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (over?: Record<string, unknown>, more: Parameters<typeof stubApi>[0] = {}) => {
  const calls = stubApi({ ...routes(over), ...more });
  renderTeam(<ProjectDetailPage projectId={P} />, { role: "member" });
  return calls;
};
const tab = async (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) =>
  user.click(await screen.findByRole("tab", { name }));
const setting = () => screen.findByRole("form", { name: "How files are saved" });

const COPY = "Copy to a new shared folder…";
describe("Copy to a new shared folder (KOBE-1205)", () => {
  const copyRoute = `POST /v1/projects/${P}/copy-to-folder`;
  const folder = wireProject("shared", { kind: "folder", save_mode: "direct" });
  const show = (role: "contributor" | "member", over: Record<string, unknown> = {}) => {
    const calls = stubApi({
      ...routes({ my_role: "reader", ...over }),
      [copyRoute]: [201, folder],
    });
    renderTeam(<ProjectDetailPage projectId={P} />, { role });
    return calls;
  };

  it("sends the name and opens the folder, from an archived project too", async () => {
    const calls = show("contributor", { archived_at: "2026-12-01T00:00:00Z" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: COPY }));
    const form = within(await screen.findByRole("dialog"));
    expect(form.getByText(/Everyone in this workspace will be able to read/)).toBeTruthy();
    await user.click(form.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/me/folders/p-shared"));
    expect(calls.find((c) => c.url.endsWith("/copy-to-folder"))?.body).toBe(
      '{"name":"Notes plan"}',
    );
  });

  it.each([
    ["a member who can't create one", "member", {}],
    ["a Repo", "contributor", { kind: "repo", save_mode: "review" }],
  ] as const)("is not there for %s", async (_who, role, over) => {
    show(role, over);
    await screen.findByRole("tab", { name: "Overview" });
    expect(screen.queryByRole("button", { name: COPY })).toBeNull();
  });
});

describe("how files are saved (ac-4)", () => {
  it("an owner switches to Review changes", async () => {
    const calls = open(
      {},
      { [`PATCH /v1/projects/${P}`]: [200, project({ save_mode: "review" })] },
    );
    const user = userEvent.setup();
    await tab(user, "Overview");
    const form = await setting();
    const direct = within(form).getByRole("radio", { name: /Save directly/ }) as HTMLInputElement;
    expect(direct.checked).toBe(true);
    const submit = within(form).getByRole("button", { name: "Change how files are saved" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(form).getByRole("radio", { name: /Review changes/ }));
    await user.click(submit);
    await waitFor(() => {
      const patch = must(calls.find((c) => c.method === "PATCH"));
      expect(JSON.parse(String(patch.body))).toEqual({ save_mode: "review" });
    });
  });

  it("shows who still has changes of their own when Save directly is refused", async () => {
    const message = "Cy has changes that are not committed yet. Ask them to commit or discard.";
    open(
      { save_mode: "review" },
      { [`PATCH /v1/projects/${P}`]: [409, { code: "uncommitted_work", message }] },
    );
    const user = userEvent.setup();
    await tab(user, "Overview");
    const form = await setting();
    await user.click(within(form).getByRole("radio", { name: /Save directly/ }));
    await user.click(within(form).getByRole("button", { name: "Change how files are saved" }));
    expect(await screen.findByText(message, { exact: false })).toBeTruthy();
  });

  it("only owners can change it, and a Repo has no such choice", async () => {
    open({ my_role: "editor" });
    const user = userEvent.setup();
    await tab(user, "Overview");
    const form = await setting();
    expect(within(form).queryByRole("button")).toBeNull();
    for (const radio of within(form).getAllByRole("radio")) {
      expect((radio as HTMLInputElement).disabled).toBe(true);
    }
    cleanup();
    open({ kind: "repo", save_mode: "review" });
    await tab(user, "Overview");
    expect(screen.queryByRole("form", { name: "How files are saved" })).toBeNull();
  });
});

describe("files (ac-1)", () => {
  const save = [200, { status: "saved", seq: 3, commit_id: "c-3", files: [] }] as const;

  it("a delete refused because the mode was switched reads the project again", async () => {
    const calls = open(
      { save_mode: "review" },
      {
        [`DELETE /v1/projects/${P}/files/f-1`]: [
          409,
          { code: "saves_directly", message: "Changes here are saved directly now." },
        ],
      },
    );
    const user = userEvent.setup();
    await tab(user, "Overview");
    const reads = () => calls.filter((c) => c.method === "GET" && c.url.endsWith(P)).length;
    const before = reads();
    await user.click(await screen.findByRole("button", { name: "Delete plan.md" }));
    await answerConfirm(/plan\.md/, "Delete file");
    expect(await screen.findByText(/saved directly now/)).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("adds a file and deletes the listed version", async () => {
    const calls = open(
      {},
      {
        [`POST /v1/projects/${P}/uploads?path=docs%2Fnew.md`]: [201, UPLOAD],
        [`POST /v1/projects/${P}/save`]: save,
      },
    );
    const user = userEvent.setup();
    await tab(user, "Overview");
    await screen.findByText("plan.md");
    await user.click(screen.getByRole("button", { name: "Add a file" }));
    const form = await screen.findByRole("form", { name: "Add a file" });
    await user.type(within(form).getByRole("textbox"), "docs");
    await user.upload(
      must(form.querySelector("input[type=file]")) as HTMLInputElement,
      new File(["x"], "new.md"),
    );
    await user.click(within(form).getByRole("button", { name: /Add|Upload/ }));
    const saves = () =>
      calls
        .filter((c) => c.url.endsWith("/save"))
        .map((c) => (JSON.parse(String(c.body)) as { changes: unknown[] }).changes);
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual([
      { op: "put", path: "docs/new.md", base_sha256: null, content: { from: "upload", ...UPLOAD } },
    ]);
    await user.click(screen.getByRole("button", { name: /Delete plan\.md|Remove plan\.md/ }));
    await answerConfirm(/plan\.md/, /Delete|Remove/);
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]).toEqual([{ op: "delete", path: "plan.md", base_sha256: SHA }]);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("a name that is taken replaces nothing and says so", async () => {
    open(
      {},
      {
        [`POST /v1/projects/${P}/uploads?path=plan.md`]: [201, UPLOAD],
        [`POST /v1/projects/${P}/save`]: [
          409,
          {
            code: "save_conflict",
            message: "x",
            head_seq: 2,
            conflicts: [{ path: "plan.md", reason: "name_taken" }],
          },
        ],
      },
    );
    const user = userEvent.setup();
    await tab(user, "Overview");
    await user.click(await screen.findByRole("button", { name: "Add a file" }));
    const form = await screen.findByRole("form", { name: "Add a file" });
    await user.upload(
      must(form.querySelector("input[type=file]")) as HTMLInputElement,
      new File(["x"], "plan.md"),
    );
    await user.click(within(form).getByRole("button", { name: /Add|Upload/ }));
    expect(await screen.findByText(/already/)).toBeTruthy();
  });
});

it("Revert names the newest version listed, so a newer one is never undone unseen", async () => {
  const calls = open(
    {},
    {
      [`GET /v1/projects/${P}/commits/1`]: [200, { commit: commit(1), tree: [], diff: [] }],
      [`POST /v1/projects/${P}/commits/1/revert`]: [
        409,
        { code: "commit_conflict", message: "Someone saved a newer version.", head_seq: 3 },
      ],
    },
  );
  const user = userEvent.setup();
  await tab(user, "History");
  await user.click(await screen.findByRole("button", { name: "#1 changes" }));
  await user.click(await screen.findByRole("button", { name: "Revert to #1" }));
  await answerConfirm(/to #1\?/, "Revert");
  expect(await screen.findByText("Someone saved a newer version.", { exact: false })).toBeTruthy();
  const body = calls.find((c) => c.url.endsWith("/commits/1/revert"))?.body;
  expect(JSON.parse(String(body))).toEqual({ head_seq: 2 });
});

it("a Revert that ends after the member left History shows in the files (KOBE-1214)", async () => {
  const revert = `POST /v1/projects/${P}/commits/1/revert`;
  open(
    {},
    {
      [`GET /v1/projects/${P}/commits/1`]: [200, { commit: commit(1), tree: [], diff: [] }],
      [`GET /v1/projects/${P}/files`]: [
        [200, { files: [FILE] }], // the Overview the page opens with
        [200, { files: [FILE] }], // and again, before the answer
        [200, { files: [FILE, { ...FILE, id: "f-2", path: "back.md" }] }],
      ],
      [revert]: [200, { status: "committed", seq: 3, commit_id: "c-3" }],
    },
  );
  const answerRevert = holdApi(revert);
  const user = userEvent.setup();
  await screen.findByRole("rowheader", { name: /plan\.md/ });
  await tab(user, "History");
  await user.click(await screen.findByRole("button", { name: "#1 changes" }));
  await user.click(await screen.findByRole("button", { name: "Revert to #1" }));
  await answerConfirm(/to #1\?/, "Revert");
  await tab(user, "Overview");
  await screen.findByRole("rowheader", { name: /plan\.md/ });
  expect(screen.queryByRole("rowheader", { name: /back\.md/ })).toBeNull();
  answerRevert();
  await screen.findByRole("rowheader", { name: /back\.md/ });
});

it("a Revert that fails after the member left History says so on the page (KOBE-1214)", async () => {
  const revert = `POST /v1/projects/${P}/commits/1/revert`;
  const message = "Someone saved a newer version.";
  open(
    {},
    {
      [`GET /v1/projects/${P}/commits/1`]: [200, { commit: commit(1), tree: [], diff: [] }],
      [revert]: [409, { code: "commit_conflict", message, head_seq: 3 }],
    },
  );
  const answerRevert = holdApi(revert);
  const user = userEvent.setup();
  await tab(user, "History");
  await user.click(await screen.findByRole("button", { name: "#1 changes" }));
  await user.click(await screen.findByRole("button", { name: "Revert to #1" }));
  await answerConfirm(/to #1\?/, "Revert");
  await tab(user, "Overview");
  await screen.findByRole("rowheader", { name: /plan\.md/ });
  // (Other parts of this page have no answer here and say so.)
  expect(screen.queryByText(message, { exact: false })).toBeNull();
  answerRevert();
  const said = await screen.findByText(message, { exact: false });
  expect(said.closest("[role=alert]")).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(message, { exact: false })).toBeNull();
});

describe("words (ac-3, ac-5)", () => {
  it("has versions and no working copies where changes are saved directly", async () => {
    const calls = open();
    const user = userEvent.setup();
    await tab(user, "History");
    await screen.findByText("Save 2");
    expect(screen.getByRole("table", { name: "Versions" })).toBeTruthy();
    for (const name of ["Overview", "History"]) {
      await tab(user, name);
      const words = document.body.textContent?.replace(/Review changes.*?1,000 commits\./s, "");
      expect(words, String(name)).not.toMatch(/check(ed)? ?out|commit|working cop/i);
    }
    expect(calls.some((c) => c.url.endsWith("/checkouts"))).toBe(false);
  });

  it("keeps commits and working copies on Review changes", async () => {
    const calls = open(
      { save_mode: "review" },
      { [`GET /v1/projects/${P}/checkouts`]: [200, { checkouts: [] }] },
    );
    const user = userEvent.setup();
    await tab(user, "History");
    expect(await screen.findByRole("table", { name: "Commits" })).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/checkouts"))).toBe(true));
  });
});
