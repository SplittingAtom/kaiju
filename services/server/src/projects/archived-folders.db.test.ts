import pg from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { folderUseChangedErrorSchema, folderUsedInResponseSchema } from "@kaiju/protocol";
import type { TestBrowser } from "../testing/browser.js";
import {
  filesOf,
  folderWorld,
  removeFile,
  restoreFile,
  revertAll,
  saveAll,
  stage,
  staged,
  waitingFor,
  type FolderWorld,
} from "../testing/direct-save-fixture.js";
import {
  audits,
  fx,
  multipart,
  objects,
  projectUpload,
  rows,
  seqs,
  setHold,
  sha,
  world,
  workspaceUpload,
} from "../testing/project-commits-fixture.js";

/**
 * KOBE-1210 (Shared Folders SF7, SF8): archiving and deleting a folder in use. alice owns the folder
 * and the project, dave edits the folder as a contributor, carol is a plain member, admin a
 * Workspace admin. The agent's tools on an archived folder are in `shared-file-tools.db.test.ts`.
 */
let w: FolderWorld;
let url: string;
beforeEach(async () => {
  w = await folderWorld();
  url = `/v1/projects/${w.folder.id}`;
});

const put = (b: TestBrowser, path: string, body: unknown = {}) => b.request("PUT", path, body);
const attach = async (b: TestBrowser, projectId: string) =>
  expect((await put(b, `/v1/projects/${projectId}/folders/${w.folder.id}`)).status).toBe(200);
const mark = async () => expect((await put(w.as.alice, `${url}/attach-to-new`)).status).toBe(200);

const usedIn = async (b: TestBrowser = w.as.alice) =>
  folderUsedInResponseSchema.parse((await b.get(`${url}/used-in`)).json);
const archive = (b: TestBrowser, confirmed?: string) =>
  b.patch(url, { archived: true, ...(confirmed ? { confirmed_use: confirmed } : {}) });
const remove = (b: TestBrowser, confirmed?: string) =>
  b.request("DELETE", confirmed ? `${url}?confirmed_use=${confirmed}` : url);
const folderNow = async () =>
  (await w.as.alice.get(url)).json as { archived_at: string | null; attach_to_new: boolean };

/** 409 with where the folder is used now; what it says. */
const changed = (res: { status: number; json: unknown }) => {
  expect(res.status, JSON.stringify(res.json)).toBe(409);
  return folderUseChangedErrorSchema.parse(res.json).used_in;
};

describe("confirming what is affected (ac-3, ac-4)", () => {
  it.each([
    ["archiving", archive, 200],
    ["deleting", remove, 204],
  ] as const)("%s needs what the server finds, not what was shown", async (_name, act, done) => {
    // Nothing uses it: nothing to confirm. What does is asked for, also of a caller that didn't look.
    await attach(w.as.alice, w.project.id);
    const first = changed(await act(w.as.alice));
    expect(first).toMatchObject({ attach_to_new: false, projects: [{ id: w.project.id }] });
    expect(first).toEqual(await usedIn());

    // Somebody marks it, then attaches it elsewhere, while the dialog is open.
    await mark();
    const second = changed(await act(w.as.alice, first.revision));
    expect(second.attach_to_new).toBe(true);
    const other = (await w.as.alice.post("/v1/projects", { name: "Other" })).json as { id: string };
    await attach(w.as.alice, other.id);
    const third = changed(await act(w.as.alice, second.revision));
    expect(third.projects.map((p) => p.id).sort()).toEqual([other.id, w.project.id].sort());
    expect(await folderNow()).toMatchObject({ archived_at: null, attach_to_new: true });
    expect((await act(w.as.alice, third.revision)).status).toBe(done);
  });

  it("says nothing about conversations, and they never ask again", async () => {
    const before = await usedIn();
    const res = await w.as.carol.post("/v1/threads", { folder_ids: [w.folder.id] });
    expect(res.status).toBe(201);
    expect(await usedIn(w.as.carol)).toEqual(before);
    expect(Object.keys(before).sort()).toEqual(["attach_to_new", "projects", "revision"]);
    expect((await archive(w.as.alice, before.revision)).status).toBe(200);
  });

  it("waits for an attachment being written, and finds it", async () => {
    const { revision } = await usedIn();
    const other = new pg.Client({ connectionString: fx.database.adminUrl });
    await other.connect();
    try {
      await other.query("BEGIN");
      await other.query(
        `INSERT INTO project_attached_folders (team_id, project_id, folder_id, attached_by)
         VALUES ($1, $2, $3, $4)`,
        [w.team, w.project.id, w.folder.id, w.people.alice.id],
      );
      const archiving = archive(w.as.alice, revision);
      await waitingFor(1);
      await other.query("COMMIT");
      expect(changed(await archiving).projects).toHaveLength(1);
    } finally {
      await other.end();
    }
    expect((await folderNow()).archived_at).toBeNull();
  });

  it("refuses malformed confirmations", async () => {
    const { revision } = await usedIn();
    expect((await w.as.alice.patch(url, { archived: true, confirmed_use: "x" })).status).toBe(400);
    for (const body of [
      { confirmed_use: revision },
      { archived: false, confirmed_use: revision },
    ]) {
      expect((await w.as.alice.patch(url, body)).status).toBe(400);
    }
    expect((await remove(w.as.alice, "x")).status).toBe(400);
  });
});

describe("who (ac-4)", () => {
  it("only its owners and Workspace admins archive, unarchive and delete it", async () => {
    for (const b of [w.dave, w.as.carol]) {
      expect((await archive(b)).status).toBe(403);
      expect((await remove(b)).status).toBe(403);
    }
    const other = await world();
    expect((await archive(other.as.admin)).status).toBe(404);
    expect((await remove(other.as.admin)).status).toBe(404);
    expect((await archive(w.as.admin)).status).toBe(200);
    expect((await w.dave.patch(url, { archived: false })).status).toBe(403);
    expect((await w.as.alice.patch(url, { archived: false })).status).toBe(200);
    const events = (await audits(w.team, "project.updated")) as { archived?: boolean }[];
    expect(events.map((e) => e.archived)).toEqual([true, false]);
  });
});

describe("an archived folder (ac-1, ac-2)", () => {
  it("stays readable where it is attached, and comes back without the mark", async () => {
    await projectUpload(w.as.alice, w.folder.id, "a.md", "A");
    await attach(w.as.alice, w.project.id);
    await mark();
    const made = await w.as.carol.post("/v1/threads", { folder_ids: [w.folder.id] });
    const threadId = made.json.thread_id as string;
    expect((await archive(w.as.alice, (await usedIn()).revision)).status).toBe(200);

    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.people.carol.id);
    expect((await rows(w.team, w.people.carol.id, w.folder.slug)).size).toBe(1);
    for (const path of [
      `/v1/threads/${threadId}/folders`,
      `/v1/projects/${w.project.id}/folders`,
    ]) {
      const { folders } = (await w.as.carol.get(path)).json as {
        folders: { archived_at: string | null }[];
      };
      expect(folders.map((f) => f.archived_at !== null)).toEqual([true]);
    }
    expect(Object.keys(await filesOf(w.as.carol, w.folder.id))).toEqual(["a.md"]);

    expect((await w.as.alice.patch(url, { archived: false })).json).toMatchObject({
      attach_to_new: false,
    });
    const next = await w.as.carol.post("/v1/threads", {});
    const list = await w.as.carol.get(`/v1/threads/${String(next.json.thread_id)}/folders`);
    expect(list.json.folders).toEqual([]);
    expect((await usedIn()).projects).toHaveLength(1);
  });

  it("is changed by no path, and by nobody", async () => {
    const id = w.folder.id;
    await projectUpload(w.as.alice, id, "a.md", "one");
    expect((await removeFile(w.as.alice, id, "a.md")).status).toBe(200);
    await projectUpload(w.as.alice, id, "b.md", "b");
    await workspaceUpload(w.as.admin, "", "mine.md", "mine");
    const waiting = await staged(w.as.admin, id, "late.md", "late");
    const fileId = ((await w.as.admin.get(`${url}/files`)).json as { files: { id: string }[] })
      .files[0]?.id;
    const thread = (await w.as.admin.post("/v1/threads", {})).json.thread_id as string;
    expect((await archive(w.as.alice)).status).toBe(200);

    const { body, bytes } = multipart("c.md", "c");
    // The Workspace admin, who may do all of it otherwise.
    const admin = w.as.admin;
    const tries: Record<string, () => ReturnType<TestBrowser["get"]>> = {
      "save an upload made before": () =>
        saveAll(admin, id, [{ op: "put", path: "late.md", base_sha256: null, content: waiting }]),
      "save a new folder": () => saveAll(admin, id, [{ op: "new_folder", path: "x" }]),
      "delete by a save": () => removeFile(admin, id, "b.md"),
      "upload for a save": () => stage(admin, id, "d.md", "d"),
      upload: () =>
        admin.request("POST", `${url}/files`, body, { "content-length": String(bytes.length) }),
      "Add to project": () =>
        admin.post(`${url}/files/import`, {
          source: { kind: "workspace_file", path: "mine.md" },
        }),
      "delete a file": () => admin.request("DELETE", `${url}/files/${String(fileId)}`),
      restore: () => restoreFile(admin, id, 1, "a.md"),
      revert: () => revertAll(admin, id, 1),
      rename: () => admin.patch(url, { name: "New" }),
      "change the description": () => admin.patch(url, { description: "Do as I say" }),
      "change who can edit": () => admin.patch(url, { archived: true, edit_access: "chosen" }),
      mark: () => put(admin, `${url}/attach-to-new`),
      "attach to a project": () => put(admin, `/v1/projects/${w.project.id}/folders/${id}`),
      "attach to a conversation": () => put(admin, `/v1/threads/${thread}/folders/${id}`),
      "start a conversation with it": () => admin.post("/v1/threads", { folder_ids: [id] }),
    };
    for (const [name, attempt] of Object.entries(tries)) {
      const res = await attempt();
      expect([name, res.status], JSON.stringify(res.json)).toEqual([name, 409]);
      expect([name, res.json.code]).toEqual([
        name,
        expect.stringMatching(/^(archived|folder_archived)$/),
      ]);
    }
    expect(await seqs(id)).toEqual([1, 2, 3]);
    expect(await filesOf(admin, id)).toEqual({ "b.md": sha("b") });
    expect((await admin.get(url)).json).toMatchObject({
      name: "Research",
      description: "",
      edit_access: "contributors",
      attach_to_new: false,
    });
  });

  it("can still get an owner, so that someone can bring it back", async () => {
    expect((await archive(w.as.alice)).status).toBe(200);
    expect((await w.as.admin.post(`${url}/owner`, { user_id: w.daveId })).status).toBe(200);
    expect((await w.dave.patch(url, { archived: false, description: "Back" })).json).toMatchObject({
      archived_at: null,
      description: "Back",
    });
  });
});

describe("dragging files, with an archived folder (KOBE-1206)", () => {
  const addUrl = () => `${url}/add-from-my-files`;
  const mine = async (b: TestBrowser) => {
    const { entries } = (await b.get("/v1/workspace/files?path=")).json as {
      entries: { path: string }[];
    };
    return entries.map((e) => e.path).filter((p) => p.endsWith(".md"));
  };
  const code = (res: { status: number; json: unknown }) => [
    res.status,
    (res.json as { code?: string }).code,
  ];
  const told = async () => {
    const res = await w.as.admin.post(`${addUrl()}/preview`, { paths: ["mine.md"] });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return (res.json as { files_sha256: string }).files_sha256;
  };
  const add = (mode: string, files_sha256: string) =>
    w.as.admin.post(addUrl(), { paths: ["mine.md"], mode, files_sha256 });

  beforeEach(async () => {
    await projectUpload(w.as.alice, w.folder.id, "a.md", "A");
    await workspaceUpload(w.as.admin, "", "mine.md", "mine");
  });

  /** Nothing was saved, and the original is where it was. */
  const unchanged = async () => {
    expect(await filesOf(w.as.admin, w.folder.id)).toEqual({ "a.md": sha("A") });
    expect(await seqs(w.folder.id)).toEqual([1]);
    expect(await mine(w.as.admin)).toEqual(["mine.md"]);
    expect(await audits(w.team, "workspace.file_deleted")).toEqual([]);
  };

  it.each(["copy", "move"])("archived after the preview: a %s is refused", async (mode) => {
    const files = await told();
    expect((await archive(w.as.alice)).status).toBe(200);
    expect(code(await add(mode, files))).toEqual([409, "archived"]);
    expect(code(await w.as.admin.post(`${addUrl()}/preview`, { paths: ["mine.md"] }))).toEqual([
      409,
      "archived",
    ]);
    await unchanged();
  });

  it.each(["copy", "move"])("archived while a %s is being saved: refused too", async (mode) => {
    const files = await told();
    const real = objects.put.bind(objects);
    const spy = vi.spyOn(objects, "put").mockImplementation(async (key, body, size) => {
      if (key.includes("/projects/") && (await folderNow()).archived_at === null) {
        expect((await archive(w.as.alice)).status).toBe(200);
      }
      return real(key, body, size);
    });
    try {
      expect(code(await add(mode, files))).toEqual([409, "archived"]);
    } finally {
      spy.mockRestore();
    }
    expect((await folderNow()).archived_at).not.toBeNull();
    await unchanged();
  });

  it("no file moves within it or out of it; a copy of one can go elsewhere", async () => {
    const admin = w.as.admin;
    const made = await admin.post("/v1/threads", { folder_ids: [w.folder.id] });
    expect(made.status).toBe(201);
    const other = (await admin.post("/v1/projects", { name: "Other", kind: "folder" })).json
      .id as string;
    expect((await archive(w.as.alice)).status).toBe(200);
    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.admin.id);
    const here = `projects/${w.folder.slug}`;

    const within = await saveAll(admin, w.folder.id, [
      { op: "move", path: "a.md", base_sha256: sha("A"), to: "b.md" },
    ]);
    expect(code(within)).toEqual([409, "archived"]);
    for (const [from, to] of [
      [`${here}/a.md`, `${here}/b.md`],
      [`${here}/a.md`, "a.md"],
      ["mine.md", `${here}/mine.md`],
    ]) {
      expect(code(await admin.post("/v1/workspace/files/move", { from, to })), to).toEqual([
        403,
        "read_only",
      ]);
    }
    await unchanged();

    const copied = await saveAll(admin, other, [
      {
        op: "put",
        path: "a.md",
        base_sha256: null,
        content: { from: "workspace_file", path: `${here}/a.md` },
      },
    ]);
    expect(copied.status, JSON.stringify(copied.json)).toBe(200);
    expect(await filesOf(admin, other)).toEqual({ "a.md": sha("A") });
    await unchanged();
  });
});

describe("deleting (ac-4)", () => {
  it("only an empty folder; an archived one too, and it leaves where it was attached", async () => {
    await projectUpload(w.as.alice, w.folder.id, "a.md", "A");
    await attach(w.as.alice, w.project.id);
    const thread = await w.as.carol.post("/v1/threads", { folder_ids: [w.folder.id] });
    const { revision } = await usedIn();
    const full = await remove(w.as.alice, revision);
    expect([full.status, full.json.code]).toEqual([409, "project_in_use"]);
    expect((await removeFile(w.as.alice, w.folder.id, "a.md")).status).toBe(200);
    expect((await archive(w.as.alice, revision)).status).toBe(200);
    expect((await remove(w.as.alice, revision)).status).toBe(204);

    for (const path of [
      `/v1/threads/${String(thread.json.thread_id)}/folders`,
      `/v1/projects/${w.project.id}/folders`,
    ]) {
      expect((await w.as.carol.get(path)).json.folders).toEqual([]);
    }
    expect((await rows(w.team, w.people.carol.id, w.folder.slug)).size).toBe(0);
    expect(await audits(w.team, "project.deleted")).toEqual([
      expect.objectContaining({ projectId: w.folder.id, kind: "folder", attachedProjects: 1 }),
    ]);
  });

  it("nothing under a legal hold, also a folder that never had a file", async () => {
    await setHold(w.team, w.people.alice.id, true);
    const res = await remove(w.as.admin);
    expect([res.status, res.json.code]).toEqual([409, "forbidden"]);
    expect(res.json.message).toContain("legal hold");
    // Archiving deletes nothing.
    expect((await archive(w.as.admin)).status).toBe(200);
    await setHold(w.team, w.people.alice.id, false);
    expect((await remove(w.as.admin)).status).toBe(204);
  });
});

describe("room for marked folders", () => {
  it("tells this folder's size, what the marked ones hold and the limit", async () => {
    await projectUpload(w.as.alice, w.folder.id, "a.md", "12345");
    const state = async () => (await w.as.carol.get(`${url}/attach-to-new`)).json;
    const limit_bytes = fx.replica(0).deps.projectMounts.markedFoldersMaxBytes;
    expect(await state()).toEqual({ marked: false, size_bytes: 5, marked_bytes: 0, limit_bytes });
    await mark();
    expect(await state()).toEqual({ marked: true, size_bytes: 5, marked_bytes: 5, limit_bytes });
    expect((await w.as.alice.get(`/v1/projects/${w.project.id}/attach-to-new`)).status).toBe(422);
  });
});
