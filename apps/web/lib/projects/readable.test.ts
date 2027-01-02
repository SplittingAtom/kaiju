import { describe, expect, it } from "vitest";
import { markedFoldersOf, createAttachedApi } from "../folders/attached-api";
import { changedUseOf, createFoldersApi } from "../folders/api";
import { TEAM, routedFetch, wireProject } from "../../components/projects/workspace-testing";
import { createProjectsApi } from "./api";
import { createCommitsApi } from "./commits-api";

/**
 * KOBE-1214 (Shared Folders SE2): names, descriptions and messages other people wrote come out of the
 * API clients with hidden and direction characters as escapes, so no page shows them raw.
 */
const RAW = "Plan\u202egpj.exe";
const SHOWN = "Plan\\u202egpj.exe";
const over = { name: RAW, description: RAW };
const folder = wireProject("a", { ...over, kind: "folder" });
const FOLDER = "/v1/projects/p-a";

const data = async <T>(call: Promise<{ ok: boolean; data?: T; error?: unknown }>): Promise<T> => {
  const res = await call;
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  return res.data as T;
};

describe("what the API clients hand out", () => {
  it("projects and shared folders, however they are read", async () => {
    const { fetchFn } = routedFetch({
      "GET /v1/projects": [200, { projects: [folder] }],
      "GET /v1/projects?kind=folder": [200, { projects: [folder] }],
      "GET /v1/projects/no-owner": [200, { projects: [folder] }],
      "GET /v1/projects/no-owner?kind=folder": [200, { projects: [folder] }],
      [`GET ${FOLDER}`]: [200, folder],
      [`PATCH ${FOLDER}`]: [200, folder],
      "POST /v1/projects": [201, folder],
      "POST /v1/projects/from-folder": [201, folder],
      [`POST ${FOLDER}/copy-to-folder`]: [201, folder],
      [`PUT ${FOLDER}/attach-to-new`]: [200, folder],
      [`DELETE ${FOLDER}/attach-to-new`]: [200, folder],
    });
    const projects = createProjectsApi(TEAM, fetchFn);
    const folders = createFoldersApi(TEAM, fetchFn);
    const attached = createAttachedApi(TEAM, fetchFn);
    const input = { name: "x", description: "", instructions: "", defaultAgentId: null };
    const all = [
      ...(await data(projects.list(false))),
      ...(await data(projects.noOwner())),
      ...(await data(folders.list(false))),
      ...(await data(folders.noOwner())),
      await data(projects.get("p-a")),
      await data(projects.create(input)),
      await data(projects.update("p-a", {})),
      await data(projects.promoteFolder("a", "x", "s")),
      await data(folders.create({ name: "x", description: "", editAccess: "chosen" })),
      await data(folders.update("p-a", {})),
      await data(folders.archive("p-a", { attachToNew: false, projects: [] })),
      await data(folders.unarchive("p-a")),
      await data(folders.share("a", "x", "s")),
      await data(folders.copyProject("p-a", "x")),
      await data(attached.mark("p-a")),
      await data(attached.unmark("p-a")),
    ];
    for (const p of all) expect([p.name, p.description]).toEqual([SHOWN, SHOWN]);
  });

  it("an ordinary name as it is, line breaks of a description too", async () => {
    const plain = { name: "Ü 研究 👩\u200d💻 مشاهده\u200cها", description: "one\ntwo" };
    const { fetchFn } = routedFetch({ [`GET ${FOLDER}`]: [200, wireProject("a", plain)] });
    const p = await data(createProjectsApi(TEAM, fetchFn).get("p-a"));
    expect(p).toMatchObject(plain);
    expect(p.toEdit).toBeUndefined();
  });

  it("for the form that changes it: as stored, but for what a new name may not have", async () => {
    const spaced = "Plan\u00a02027";
    const stored = { name: spaced, description: RAW };
    const { fetchFn } = routedFetch({ [`GET ${FOLDER}`]: [200, wireProject("a", stored)] });
    const p = await data(createProjectsApi(TEAM, fetchFn).get("p-a"));
    expect(p.name).toBe("Plan\\u00a02027");
    expect(p.toEdit).toEqual({ name: spaced, description: SHOWN });
  });

  it("attached folders, where a folder is used and the folders new conversations get", async () => {
    const list = { folders: [{ id: "f", slug: "f", ...over, sources: [] }], limit: 10 };
    const { fetchFn } = routedFetch({
      "GET /v1/threads/t/folders": [200, list],
      "PUT /v1/threads/t/folders/f": [200, list],
      "DELETE /v1/threads/t/folders/f": [200, list],
      [`GET ${FOLDER}/used-in`]: [200, { attach_to_new: false, projects: [{ id: "p", ...over }] }],
      [`PUT ${FOLDER}/attach-to-new`]: [
        409,
        { code: "marked_folder_limit", message: "no", folders: [{ id: "f", name: RAW }] },
      ],
      [`DELETE ${FOLDER}`]: [
        409,
        {
          code: "folder_use_changed",
          message: "no",
          used_in: { projects: [{ id: "p", name: RAW }] },
        },
      ],
    });
    const attached = createAttachedApi(TEAM, fetchFn);
    const folders = createFoldersApi(TEAM, fetchFn);
    const place = { kind: "thread", id: "t" } as const;
    for (const { folders: found } of [
      await data(attached.list(place)),
      await data(attached.attach(place, "f")),
      await data(attached.detach(place, "f")),
    ])
      expect(found[0]).toMatchObject({ name: SHOWN, description: SHOWN });
    expect((await data(folders.usedIn("p-a"))).projects[0]?.name).toBe(SHOWN);
    const marked = await attached.mark("p-a");
    expect(marked.ok ? undefined : markedFoldersOf(marked.error)?.[0]?.name).toBe(SHOWN);
    const removed = await folders.remove("p-a", { attachToNew: false, projects: [] });
    expect(removed.ok ? undefined : changedUseOf(removed.error)?.projects[0]?.name).toBe(SHOWN);
  });

  it("a version's message, with its line breaks", async () => {
    const commit = { seq: 1, message: `a\n${RAW}` };
    const { fetchFn } = routedFetch({
      [`GET ${FOLDER}/commits`]: [200, { commits: [commit], next_before: null }],
      [`GET ${FOLDER}/commits/1`]: [200, { commit, tree: [], diff: [] }],
    });
    const api = createCommitsApi(TEAM, fetchFn);
    expect((await data(api.history("p-a"))).commits[0]?.message).toBe(`a\n${SHOWN}`);
    expect((await data(api.commitDetail("p-a", 1))).commit.message).toBe(`a\n${SHOWN}`);
  });
});
