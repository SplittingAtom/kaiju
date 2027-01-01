import { describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import {
  audits,
  browserFor,
  detail,
  fx,
  multipart,
  projectUpload,
  rows,
  seqs,
  treeOf,
  sha,
  world,
  type World,
} from "../testing/project-commits-fixture.js";

/**
 * KOBE-1201 (Shared Folders SF1 to SF4, SF9, SF10) through the API. admin: Workspace admin; alice:
 * contributor, the folder's owner; dave: contributor, not named; bob and carol: plain members.
 */
interface Folder extends World {
  readonly dave: TestBrowser;
  readonly daveId: string;
  readonly folder: { readonly id: string; readonly slug: string };
}

const setRole = (team: string, userId: string, role: string) =>
  fx.admin.query(`UPDATE team_members SET role = $3 WHERE team_id = $1 AND user_id = $2`, [
    team,
    userId,
    role,
  ]);

async function folderWorld(body: Record<string, unknown> = {}): Promise<Folder> {
  const w = await world();
  const person = await fx.person("dave");
  await fx.addMember(w.team, person);
  await fx.activate(person, w.team);
  await setRole(w.team, person.id, "contributor");
  const made = await w.as.alice.post("/v1/projects", { name: "Research", kind: "folder", ...body });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const folder = made.json as { id: string; slug: string };
  return { ...w, dave: browserFor(person, w.team), daveId: person.id, folder };
}

async function add(b: TestBrowser, folder: string, name: string, content = name) {
  const { body, bytes } = multipart(name, content);
  return b.request("POST", `/v1/projects/${folder}/files`, body, {
    "content-length": String(bytes.length),
  });
}

const read = async (b: TestBrowser, id: string) => (await b.get(`/v1/projects/${id}`)).json;
const listed = async (b: TestBrowser, query: string) =>
  (await b.get(`/v1/projects${query}`)).json.projects.map((p: { id: string }) => p.id) as string[];

describe("creating a shared folder (ac-2)", () => {
  it("contributors and Workspace admins may; plain members may not", async () => {
    const w = await folderWorld();
    expect(w.folder).toMatchObject({
      kind: "folder",
      my_role: "owner",
      save_mode: "direct",
      edit_access: "contributors",
      instructions: "",
      default_agent_id: null,
    });
    const body = { name: "Packing lists", kind: "folder" };
    expect((await w.as.admin.post("/v1/projects", body)).status).toBe(201);
    expect((await w.as.carol.post("/v1/projects", body)).status).toBe(403);
    expect((await audits(w.team, "project.created")).slice(1, 2)).toEqual([
      { projectId: w.folder.id, kind: "folder", editAccess: "contributors" },
    ]);
  });

  it("is listed only when asked for, and mounts for nobody by itself", async () => {
    const w = await folderWorld();
    await projectUpload(w.as.alice, w.folder.id, "a.md", "a");
    expect(await listed(w.as.alice, "")).toEqual([w.project.id]);
    expect(await listed(w.as.alice, "?role=editor")).toEqual([w.project.id]);
    expect(await listed(w.as.carol, "?kind=folder")).toEqual([w.folder.id]);
    expect(await listed(w.as.carol, "?kind=folder&role=editor")).toEqual([]);
    expect(await listed(w.dave, "?kind=folder&role=editor")).toEqual([w.folder.id]);
    expect((await w.as.alice.get("/v1/projects?kind=repo")).status).toBe(400);
    expect((await rows(w.team, w.people.alice.id, w.folder.slug)).size).toBe(0);
  });

  it("another Workspace sees none of it", async () => {
    const w = await folderWorld();
    const other = await world();
    expect((await other.as.admin.get(`/v1/projects/${w.folder.id}`)).status).toBe(404);
    expect((await add(other.as.admin, w.folder.id, "x.md")).status).toBe(404);
    expect(await listed(other.as.admin, "?kind=folder")).toEqual([]);
  });
});

describe("who can read and edit (ac-1)", () => {
  it("everyone reads; a contributor nobody named edits; a plain member does not until named", async () => {
    const w = await folderWorld();
    expect((await add(w.dave, w.folder.id, "dave.md")).status).toBe(201);
    expect((await add(w.as.admin, w.folder.id, "admin.md")).status).toBe(201);
    expect((await read(w.dave, w.folder.id)).my_role).toBe("editor");
    expect((await read(w.as.carol, w.folder.id)).my_role).toBe("reader");
    expect((await w.as.carol.get(`/v1/projects/${w.folder.id}/files`)).json.files).toHaveLength(2);
    expect((await add(w.as.carol, w.folder.id, "carol.md")).status).toBe(403);

    const members = `/v1/projects/${w.folder.id}/members`;
    // An editor by default does not manage people.
    expect((await w.dave.post(members, { user_id: w.people.carol.id })).status).toBe(403);
    expect((await w.as.alice.post(members, { user_id: w.people.carol.id })).status).toBe(201);
    expect((await add(w.as.carol, w.folder.id, "carol.md")).status).toBe(201);
    // Their Workspace role decides at once: a contributor made a plain member stops editing.
    await setRole(w.team, w.daveId, "member");
    expect((await add(w.dave, w.folder.id, "late.md")).status).toBe(403);
  });

  it("only people I choose: unnamed contributors read, named people and admins edit", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}`;
    expect((await w.dave.patch(url, { edit_access: "chosen" })).status).toBe(403);
    const limited = await w.as.alice.patch(url, { edit_access: "chosen" });
    expect(limited.json).toMatchObject({ edit_access: "chosen", my_role: "owner" });
    expect((await add(w.dave, w.folder.id, "dave.md")).status).toBe(403);
    expect((await read(w.dave, w.folder.id)).my_role).toBe("reader");
    expect((await add(w.as.admin, w.folder.id, "admin.md")).status).toBe(201);
    await w.as.alice.post(`${url}/members`, { user_id: w.daveId });
    expect((await add(w.dave, w.folder.id, "dave.md")).status).toBe(201);
    expect((await w.as.admin.patch(url, { edit_access: "contributors" })).status).toBe(200);
    expect(await audits(w.team, "project.edit_access_changed")).toEqual([
      { projectId: w.folder.id, from: "contributors", to: "chosen" },
      { projectId: w.folder.id, from: "chosen", to: "contributors" },
    ]);
    expect(await audits(w.team, "project.member_added")).toContainEqual({
      projectId: w.folder.id,
      userId: w.daveId,
      role: "editor",
    });
  });

  it("can start limited; a project is never open to every contributor", async () => {
    const w = await folderWorld({ edit_access: "chosen" });
    expect((await add(w.dave, w.folder.id, "dave.md")).status).toBe(403);
    const onProject = await w.as.alice.patch(`/v1/projects/${w.project.id}`, {
      edit_access: "contributors",
    });
    expect([onProject.status, onProject.json.code]).toEqual([422, "invalid_input"]);
    const made = await w.as.alice.post("/v1/projects", { name: "P", edit_access: "chosen" });
    expect(made.status).toBe(422);
    expect((await add(w.dave, w.project.id, "dave.md")).status).toBe(403);
  });
});

describe("what a shared folder does not have (ac-3)", () => {
  it("instructions and a default agent, when created or changed", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}`;
    for (const extra of [
      { instructions: "Be brief" },
      { default_agent_id: "00000000-0000-4000-8000-000000000001" },
    ]) {
      const made = await w.as.alice.post("/v1/projects", { name: "F", kind: "folder", ...extra });
      expect([made.status, made.json.code]).toEqual([422, "not_for_folders"]);
      const changed = await w.as.alice.patch(url, { name: "Renamed", ...extra });
      expect([changed.status, changed.json.code]).toEqual([422, "not_for_folders"]);
    }
    expect((await read(w.as.alice, w.folder.id)).name).toBe("Research");
    expect((await w.as.alice.patch(url, { description: "For trips" })).status).toBe(200);
  });

  it("conversations: none starts, moves or is shared there", async () => {
    const w = await folderWorld();
    for (const who of [w.as.admin, w.as.alice]) {
      const made = await who.post("/v1/threads", { project_id: w.folder.id });
      expect([made.status, made.json.code]).toEqual([404, "project_not_found"]);
    }
    for (const body of [{}, { project_id: w.project.id }]) {
      const thread = await w.as.alice.post("/v1/threads", body);
      expect(thread.status, JSON.stringify(thread.json)).toBe(201);
      const moved = await w.as.alice.post(`/v1/threads/${thread.json.thread_id}/move`, {
        project_id: w.folder.id,
      });
      expect([moved.status, moved.json.code]).toEqual([404, "project_not_found"]);
    }
    const { rows: inside } = await fx.admin.query(`SELECT 1 FROM threads WHERE project_id = $1`, [
      w.folder.id,
    ]);
    expect(inside).toEqual([]);
  });

  it("memory: neither read nor written, whoever asks", async () => {
    const w = await folderWorld();
    for (const who of [w.as.admin, w.as.alice, w.as.carol]) {
      const put = await who.put(`/v1/memory?project_id=${w.folder.id}`, {
        scope: "project",
        path: "notes.md",
        content: "x",
      });
      expect(put.status).toBe(404);
      expect((await who.get(`/v1/memory?scope=project&project_id=${w.folder.id}`)).status).toBe(
        404,
      );
    }
  });

  it("a conversion to a Repo", async () => {
    const w = await folderWorld();
    const res = await w.as.admin.post(`/v1/projects/${w.folder.id}/repo-conversion`, {
      connection_id: "00000000-0000-4000-8000-000000000001",
    });
    expect([res.status, res.json.code]).toEqual([409, "shared_folder"]);
  });

  it("checkouts, commits and the review mode", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}`;
    for (const [path, body] of [
      ["/checkout", {}],
      ["/checkout/update", {}],
      ["/commit", { message: "m" }],
    ] as const) {
      const res = await w.as.alice.post(`${url}${path}`, body);
      expect([path, res.status, res.json.code]).toEqual([path, 409, "saves_directly"]);
    }
    const mode = await w.as.alice.patch(url, { save_mode: "review" });
    expect([mode.status, mode.json.code]).toEqual([409, "save_mode_fixed"]);
    expect((await w.as.alice.patch(url, { save_mode: "direct" })).status).toBe(200);
  });
});

describe("who can undo what (ac-4)", () => {
  it("an editor deletes and restores one file; only owners and admins revert the folder", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}`;
    const a = await projectUpload(w.as.alice, w.folder.id, "a.md", "one"); // #1
    await projectUpload(w.as.alice, w.folder.id, "b.md", "b"); // #2
    expect((await w.as.carol.delete(`${url}/files/${a.id}`)).status).toBe(403);
    expect((await w.dave.delete(`${url}/files/${a.id}`)).status).toBe(204); // #3
    await projectUpload(w.dave, w.folder.id, "a.md", "two"); // #4

    const restore = `${url}/commits/1/restore`;
    expect((await w.as.carol.post(restore, { path: "a.md" })).status).toBe(403);
    const back = await w.dave.post(restore, { path: "a.md" });
    expect(back.json).toMatchObject({ status: "committed", seq: 5 });
    const now = await detail(w.dave, w.folder.id, 5);
    expect(treeOf(now)).toEqual({ "a.md": sha("one"), "b.md": sha("b") });
    expect((await w.dave.post(restore, { path: "a.md" })).json.status).toBe("nothing_to_commit");
    expect((await w.dave.post(restore, { path: "b.md" })).status).toBe(404);
    expect((await w.dave.post(`${url}/commits/99/restore`, { path: "a.md" })).json.code).toBe(
      "commit_not_found",
    );
    expect((await w.dave.post(restore, { path: "../a.md" })).status).toBe(400);
    expect(await audits(w.team, "project.file_restored")).toEqual([
      expect.objectContaining({ projectId: w.folder.id, seq: 5, restoredSeq: 1 }),
    ]);

    expect((await w.dave.post(`${url}/commits/1/revert`, {})).status).toBe(403);
    expect((await w.as.admin.post(`${url}/commits/1/revert`, {})).json.seq).toBe(6);
    expect((await w.as.alice.post(`${url}/commits/2/revert`, {})).json.seq).toBe(7);
  });

  it("refuses to restore a file where a folder is now, and in an archived folder", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}`;
    const file = await projectUpload(w.as.alice, w.folder.id, "x", "file");
    await w.as.alice.delete(`${url}/files/${file.id}`);
    const { body, bytes } = multipart("y.md", "y", "x");
    const inside = await w.as.alice.request("POST", `${url}/files`, body, {
      "content-length": String(bytes.length),
    });
    expect(inside.status).toBe(201);
    expect((await w.dave.post(`${url}/commits/1/restore`, { path: "x" })).status).toBe(422);
    await w.as.alice.patch(url, { archived: true });
    const archived = await w.dave.post(`${url}/commits/3/restore`, { path: "x/y.md" });
    expect(archived.json.code).toBe("archived");
    expect(await seqs(w.folder.id)).toEqual([1, 2, 3]);
  });

  it("projects keep today's rule: an editor reverts, and review mode has no restore", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.project.id}`;
    await projectUpload(w.as.alice, w.project.id, "a.md", "a");
    await projectUpload(w.as.alice, w.project.id, "b.md", "b");
    expect((await w.as.bob.post(`${url}/commits/1/revert`, {})).json.status).toBe("committed");
    const restore = await w.as.bob.post(`${url}/commits/2/restore`, { path: "b.md" });
    expect([restore.status, restore.json.code]).toEqual([409, "checkout_required"]);
  });
});

describe("when the only owner leaves (ac-5)", () => {
  it("the folder keeps working and admins see that it needs an owner", async () => {
    const w = await folderWorld();
    await projectUpload(w.as.alice, w.folder.id, "a.md", "a");
    expect((await w.as.admin.get("/v1/projects/no-owner?kind=folder")).json.projects).toEqual([]);
    const left = await w.as.admin.delete(`/v1/team/members/${w.people.alice.id}`);
    expect(left.status, JSON.stringify(left.json)).toBeLessThan(300);

    expect((await add(w.dave, w.folder.id, "dave.md")).status).toBe(201);
    expect((await w.as.carol.get(`/v1/projects/${w.folder.id}/files`)).json.files).toHaveLength(2);
    const waiting = await w.as.admin.get("/v1/projects/no-owner?kind=folder");
    expect(waiting.json.projects.map((p: { id: string }) => p.id)).toEqual([w.folder.id]);
    const projects = await w.as.admin.get("/v1/projects/no-owner");
    expect(projects.json.projects.map((p: { id: string }) => p.id)).toEqual([w.project.id]);
    expect((await w.dave.get("/v1/projects/no-owner?kind=folder")).status).toBe(403);
    // Workspace admins act as owner meanwhile, and assign one.
    const url = `/v1/projects/${w.folder.id}`;
    expect((await w.as.admin.patch(url, { description: "Kept" })).status).toBe(200);
    expect((await w.as.admin.post(`${url}/owner`, { user_id: w.daveId })).status).toBe(200);
    expect((await w.dave.patch(url, { name: "Research 2" })).status).toBe(200);
  });
});
