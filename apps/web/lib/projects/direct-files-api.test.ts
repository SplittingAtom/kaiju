/** Saving directly through the Files API (KOBE-1203): moves in and out, names, retries, limits. */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeKaiju } from "../chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../chat/testing/fake/direct-saves";
import { createFilesApi, type FilesApi } from "../files/api";
import { createProjectsApi } from "./api";
import { createCommitsApi } from "./commits-api";
import { copyName, createDirectFiles } from "./direct-files";
import { withDirectSaving } from "./direct-files-api";
import { createDirectSaveApi, SAVE_CHANGES_MAX } from "./direct-save";

const enc = (s: string) => new TextEncoder().encode(s);
let fake: FakeKaiju;
let project: { readonly id: string } & FakeDirectProject;
let api: FilesApi;
let waited: number[];
/** Runs before a request, for a change by someone else at that moment. */
let before: (method: string, url: string) => void;

const text = (path: string) => {
  const bytes = fake.workspaceFiles.get(path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};
const direct = () => {
  const { direct } = api;
  if (!direct) throw new Error("no direct access");
  return direct.files;
};

beforeEach(() => {
  fake = new FakeKaiju();
  project = fake.addDirectProject("Notes");
  waited = [];
  before = () => undefined;
  const fetchFn: typeof fetch = (input, init) => {
    before(init?.method ?? "GET", String(input));
    return fake.fetch(input, init);
  };
  const saves = createDirectSaveApi(fake.teamId, fetchFn, async (ms) => {
    waited.push(ms);
  });
  api = withDirectSaving(createFilesApi(fake.teamId, fetchFn), {
    files: createDirectFiles(saves, createProjectsApi(fake.teamId, fetchFn).files),
    commits: createCommitsApi(fake.teamId, fetchFn),
    targetOf: (path) =>
      path === "projects/notes" || path.startsWith("projects/notes/")
        ? {
            id: project.id,
            slug: "notes",
            name: "Notes",
            path: path.slice("projects/notes/".length),
          }
        : undefined,
  });
});

describe("a file moved into a project that saves directly", () => {
  it("is there, and gone from My files", async () => {
    fake.workspaceFiles.set("todo.md", enc("mine"));
    expect((await api.move("todo.md", "projects/notes/todo.md")).ok).toBe(true);
    expect([text("projects/notes/todo.md"), text("todo.md")]).toEqual(["mine", undefined]);
    expect(project.versions).toHaveLength(1);
  });

  it("stays in My files when the name is taken there", async () => {
    fake.workspaceFiles.set("todo.md", enc("mine"));
    fake.workspaceFiles.set("projects/notes/todo.md", enc("theirs"));
    const res = await api.move("todo.md", "projects/notes/todo.md");
    expect(res.ok ? "" : res.error.message).toMatch(/todo\.md is there already/);
    expect([text("projects/notes/todo.md"), text("todo.md")]).toEqual(["theirs", "mine"]);
  });

  it("stays in My files too when it changed there meanwhile", async () => {
    fake.workspaceFiles.set("todo.md", enc("mine"));
    before = (_method, url) => {
      if (url.endsWith("/save")) fake.workspaceFiles.set("todo.md", enc("mine, later"));
    };
    const res = await api.move("todo.md", "projects/notes/todo.md");
    expect(res.ok ? "" : res.error.message).toMatch(/also stays here/);
    expect([text("projects/notes/todo.md"), text("todo.md")]).toEqual(["mine", "mine, later"]);
  });

  it("a folder is refused and nothing changes", async () => {
    fake.workspaceDirs.add("drafts");
    fake.workspaceFiles.set("drafts/a.md", enc("a"));
    const res = await api.move("drafts", "projects/notes/drafts");
    expect(res.ok ? "" : res.error.message).toMatch(/one at a time/);
    expect(text("drafts/a.md")).toBe("a");
    expect(project.versions).toHaveLength(0);
  });
});

describe("what one action sends", () => {
  it("never more than one save holds, and says nothing was saved", async () => {
    const files = Array.from(
      { length: SAVE_CHANGES_MAX + 1 },
      (_, i) => new File(["x"], `${i}.md`),
    );
    const res = await direct().upload(project.id, "", files);
    expect(res).toMatchObject({ status: "error", error: { code: "too_many_files" } });
    expect(project.uploads.size).toBe(0);
  });

  it("an upload that fails part-way saves none of its files", async () => {
    fake.failNext.set(
      `POST /v1/projects/${project.id}/uploads`,
      Response.json({ code: "quota_exceeded", message: "The Workspace is full." }, { status: 413 }),
    );
    const res = await direct().upload(project.id, "", [new File(["a"], "a"), new File(["b"], "b")]);
    expect(res).toMatchObject({ status: "error", error: { code: "quota_exceeded" } });
    expect(project.versions).toHaveLength(0);
  });

  it("tries again while others are saving, then gives up with the server's answer", async () => {
    const busy = () => Response.json({ code: "busy", message: "Try again." }, { status: 503 });
    project.refusals.push(busy(), busy());
    expect((await direct().createFolder(project.id, "a")).ok).toBe(true);
    expect(waited).toEqual([1_000, 2_000]);
    project.refusals.push(busy(), busy(), busy());
    const res = await direct().createFolder(project.id, "b");
    expect(res.ok ? "" : res.error.code).toBe("busy");
  });
});

it("names copies beside the original", () => {
  expect(copyName("a/plan.md", 1)).toBe("a/plan-copy.md");
  expect(copyName("a/plan.md", 2)).toBe("a/plan-copy-2.md");
  expect(copyName("a.b/Makefile", 1)).toBe("a.b/Makefile-copy");
  expect(copyName(".env", 1)).toBe(".env-copy");
});
