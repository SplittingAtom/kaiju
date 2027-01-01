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

  it("says it is in both places when it could not be deleted here", async () => {
    fake.workspaceFiles.set("todo.md", enc("mine"));
    fake.failNext.set(
      "DELETE /v1/workspace/files",
      Response.json({ code: "internal", message: "Something went wrong." }, { status: 500 }),
    );
    const res = await api.move("todo.md", "projects/notes/todo.md");
    expect(res.ok ? undefined : res.error).toMatchObject({
      code: "copied",
      message:
        "todo.md was copied there, but it could not be deleted here, so it also stays here. Kaiju had a problem (HTTP 500). Try again in a moment.",
    });
  });

  it("and the same for one moved out of it", async () => {
    fake.workspaceFiles.set("projects/notes/plan.md", enc("plan"));
    fake.failNext.set(
      `GET /v1/projects/${project.id}/commits`,
      Response.json({ commits: [{ seq: project.seq }], next_before: null }),
    );
    fake.failNext.set("POST /v1/workspace/files", Response.json({ name: "plan.md" }));
    project.refusals.push(
      Response.json({ code: "internal", message: "Something went wrong." }, { status: 500 }),
    );
    const res = await api.move("projects/notes/plan.md", "plan.md");
    expect(res.ok ? undefined : res.error).toMatchObject({
      code: "copied",
      message: expect.stringMatching(/was copied there, .*also stays here/) as string,
    });
    expect(text("projects/notes/plan.md")).toBe("plan");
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

  it("Replace for several files ends, however they change, and replaces only versions it named", async () => {
    const at = (name: string) => `projects/notes/${name}`;
    const change = (name: string, content: string) =>
      fake.workspaceFiles.set(at(name), enc(content));
    for (const name of ["a.md", "b.md", "c.md"]) change(name, "theirs");
    const mine = ["a.md", "b.md", "c.md"].map((name) => new File(["mine"], name));
    const first = await direct().upload(project.id, "", mine);
    if (first.status !== "taken") throw new Error(first.status);

    change("b.md", "theirs 2");
    const second = await direct().finishUpload(project.id, first.pending, "replace");
    if (second.status !== "taken") throw new Error(second.status);
    expect(second.pending.conflict.conflicts.map((c) => c.path)).toEqual(["b.md"]);

    change("a.md", "theirs, not seen");
    const third = await direct().finishUpload(project.id, second.pending, "replace");
    if (third.status !== "taken") throw new Error(third.status);
    expect(third.pending.conflict.conflicts.map((c) => c.path)).toEqual(["a.md"]);
    expect(text(at("a.md"))).toBe("theirs, not seen");

    fake.workspaceFiles.delete(at("c.md"));
    const fourth = await direct().finishUpload(project.id, third.pending, "replace");
    if (fourth.status !== "taken") throw new Error(fourth.status);
    expect((await direct().finishUpload(project.id, fourth.pending, "replace")).status).toBe(
      "saved",
    );
    expect(["a.md", "b.md", "c.md"].map((n) => text(at(n)))).toEqual(["mine", "mine", "mine"]);
    expect(project.versions).toHaveLength(1);
  });

  it("Keep both after a Replace that did not go through replaces none of them", async () => {
    for (const name of ["a.md", "b.md"]) {
      fake.workspaceFiles.set(`projects/notes/${name}`, enc("theirs"));
    }
    const first = await direct().upload(project.id, "", [
      new File(["mine"], "a.md"),
      new File(["mine"], "b.md"),
    ]);
    if (first.status !== "taken") throw new Error(first.status);
    fake.workspaceFiles.set("projects/notes/b.md", enc("theirs 2"));
    const second = await direct().finishUpload(project.id, first.pending, "replace");
    if (second.status !== "taken") throw new Error(second.status);
    const done = await direct().finishUpload(project.id, second.pending, "copy");
    expect(done).toEqual({ status: "saved", paths: ["a-copy.md", "b-copy.md"] });
    expect(text("projects/notes/a.md")).toBe("theirs");
    expect(text("projects/notes/b.md")).toBe("theirs 2");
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
