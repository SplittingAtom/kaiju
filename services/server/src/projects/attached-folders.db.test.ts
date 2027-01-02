import { removeFile } from "../testing/direct-save-fixture.js";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import { markedFoldersErrorSchema } from "@kaiju/protocol";
import { createThread } from "../threads/repository.js";
import type { TestBrowser } from "../testing/browser.js";
import {
  audits,
  auth,
  fx,
  projectUpload,
  pull,
  push,
  rows,
  workspaceUpload,
  world,
  type World,
} from "../testing/project-commits-fixture.js";

/**
 * KOBE-1208 (Shared Folders section 6) through the API. admin: Workspace admin; alice: contributor,
 * owns the project and the folders; bob: editor of the project; carol: plain member.
 */
interface Folder {
  readonly id: string;
  readonly slug: string;
}

async function folder(b: TestBrowser, name: string): Promise<Folder> {
  const res = await b.post("/v1/projects", { name, kind: "folder" });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Folder;
}

const folders = (b: TestBrowser, n: number, prefix = "F") =>
  Array.from({ length: n }).reduce<Promise<Folder[]>>(
    async (all, _, i) => [
      ...(await all),
      await folder(b, `${prefix}${String(i).padStart(2, "0")}`),
    ],
    Promise.resolve([]),
  );

async function thread(b: TestBrowser, body: Record<string, unknown> = {}): Promise<string> {
  const res = await b.post("/v1/threads", body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.thread_id as string;
}

const put = (b: TestBrowser, path: string, body: unknown = {}) => b.request("PUT", path, body);
const del = (b: TestBrowser, path: string) => b.request("DELETE", path);
const onThread = (t: string, f: string) => `/v1/threads/${t}/folders/${f}`;
const onProject = (p: string, f: string) => `/v1/projects/${p}/folders/${f}`;
const markOf = (f: string) => `/v1/projects/${f}/attach-to-new`;

async function ok(res: Promise<{ status: number; json: unknown }>) {
  const r = await res;
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as Record<string, unknown>;
}

interface Listed {
  readonly id: string;
  readonly sources: string[];
  readonly available?: boolean;
  readonly archived_at: string | null;
}
const listOf = async (b: TestBrowser, t: string) =>
  (await ok(b.get(`/v1/threads/${t}/folders`))).folders as Listed[];
const sourcesOf = async (b: TestBrowser, t: string) =>
  Object.fromEntries((await listOf(b, t)).map((f) => [f.id, f.sources]));
const archive = async (b: TestBrowser, id: string, archived = true) => {
  const { revision } = (await b.get(`/v1/projects/${id}/used-in`)).json as { revision?: string };
  return b.patch(`/v1/projects/${id}`, {
    archived,
    ...(archived && revision ? { confirmed_use: revision } : {}),
  });
};

describe("attaching to a conversation (AT2)", () => {
  it("mounts the folder for its owner, read-only, until it is detached", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await projectUpload(w.as.alice, f.id, "a.md", "A1");
    const t = await thread(w.as.carol);
    expect([...(await rows(w.team, w.people.carol.id, f.slug)).keys()]).toEqual([]);
    const listed = await ok(put(w.as.carol, onThread(t, f.id)));
    expect(listed).toMatchObject({
      limit: 10,
      folders: [{ id: f.id, sources: ["conversation"], available: true, archived_at: null }],
    });
    // Twice is once.
    await ok(put(w.as.carol, onThread(t, f.id)));
    expect([...(await rows(w.team, w.people.carol.id, f.slug)).keys()]).toEqual(["a.md"]);

    // AT8: a saved change reaches another member's sandbox by itself.
    await projectUpload(w.as.alice, f.id, "b.md", "B1");
    expect([...(await rows(w.team, w.people.carol.id, f.slug)).keys()].sort()).toEqual([
      "a.md",
      "b.md",
    ]);

    await ok(del(w.as.carol, onThread(t, f.id)));
    await ok(del(w.as.carol, onThread(t, f.id)));
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(0);
    expect(await audits(w.team, "thread.folder_attached")).toEqual([
      { threadId: t, folderId: f.id },
    ]);
    expect(await audits(w.team, "thread.folder_detached")).toEqual([
      { threadId: t, folderId: f.id },
    ]);
  });

  it("is the owner's alone, also to read, and only for a shared folder of the Workspace", async () => {
    const w = await world();
    const other = await world();
    const f = await folder(w.as.alice, "Research");
    const foreign = await folder(other.as.alice, "Theirs");
    const t = await thread(w.as.carol);
    for (const b of [w.as.alice, w.as.admin]) {
      expect((await b.get(`/v1/threads/${t}/folders`)).status).toBe(404);
      expect((await put(b, onThread(t, f.id))).status).toBe(404);
    }
    await w.as.carol.post(`/v1/threads/${t}/share`, { visibility: "team" });
    // Whoever reads the conversation reads its folder list; whether the owner's sandbox holds them
    // is the owner's alone.
    await ok(put(w.as.carol, onThread(t, f.id)));
    const read = await ok(w.as.alice.get(`/v1/threads/${t}/folders`));
    expect(read.folders).toEqual([expect.objectContaining({ id: f.id, name: "Research" })]);
    expect((read.folders as object[])[0]).not.toHaveProperty("available");
    expect((await put(w.as.alice, onThread(t, f.id))).status).toBe(403);
    expect((await del(w.as.alice, onThread(t, f.id))).status).toBe(403);

    expect((await put(w.as.carol, onThread(t, foreign.id))).json).toMatchObject({
      code: "not_found",
    });
    expect((await put(w.as.carol, onThread(t, w.project.id))).json).toMatchObject({
      code: "not_a_folder",
    });
    await w.as.carol.delete(`/v1/threads/${t}`);
    expect((await put(w.as.carol, onThread(t, f.id))).json).toMatchObject({
      code: "thread_in_trash",
    });
  });

  it("takes folder_ids when the conversation starts; a refusal starts none", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await projectUpload(w.as.alice, f.id, "a.md", "A1");
    const t = await thread(w.as.carol, { folder_ids: [f.id] });
    expect(await sourcesOf(w.as.carol, t)).toEqual({ [f.id]: ["conversation"] });
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(1);
    const count = async () =>
      (await fx.admin.query(`SELECT 1 FROM threads WHERE team_id = $1`, [w.team])).rowCount;
    const before = await count();
    const refused = await w.as.carol.post("/v1/threads", { folder_ids: [w.project.id] });
    expect(refused.status).toBe(422);
    expect(await count()).toBe(before);
  });

  it("a fork keeps the folders the owner attached", async () => {
    const w = await world();
    const [a, gone] = [await folder(w.as.alice, "A"), await folder(w.as.alice, "Old")];
    const t = await thread(w.as.carol, { folder_ids: [a.id, gone.id] });
    await archive(w.as.alice, gone.id);
    await fx.admin.query(
      `INSERT INTO thread_entries (team_id, thread_id, entry_id, type, payload)
       VALUES ($1, $2, 'e1', 'message', '{"role":"user","content":"hi"}')`,
      [w.team, t],
    );
    await fx.admin.query(`UPDATE threads SET leaf_entry_id = 'e1' WHERE id = $1`, [t]);
    const fork = await w.as.carol.post(`/v1/threads/${t}/fork`, {});
    expect(fork.status, JSON.stringify(fork.json)).toBe(201);
    expect(await sourcesOf(w.as.carol, fork.json.thread_id as string)).toEqual({
      [a.id]: ["conversation"],
    });
  });
});

describe("attaching to a project (AT1)", () => {
  it("editors attach; every conversation in the project reads it", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await projectUpload(w.as.alice, f.id, "a.md", "A1");
    const t = await thread(w.as.carol, { project_id: w.project.id });
    expect((await put(w.as.carol, onProject(w.project.id, f.id))).status).toBe(403);
    await ok(put(w.as.bob, onProject(w.project.id, f.id)));
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(1);
    expect((await ok(w.as.carol.get(`/v1/projects/${w.project.id}/folders`))).folders).toEqual([
      expect.objectContaining({ id: f.id, sources: ["project"] }),
    ]);
    expect(await sourcesOf(w.as.carol, t)).toEqual({ [f.id]: ["project"] });
    // Also attached to the conversation: one entry, both reasons, and detaching leaves the project's.
    await ok(put(w.as.carol, onThread(t, f.id)));
    expect(await sourcesOf(w.as.carol, t)).toEqual({ [f.id]: ["conversation", "project"] });
    await ok(del(w.as.carol, onThread(t, f.id)));
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(1);
    // A save reaches them through the project too.
    await projectUpload(w.as.alice, f.id, "b.md", "B");
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(2);

    expect((await del(w.as.carol, onProject(w.project.id, f.id))).status).toBe(403);
    await ok(del(w.as.bob, onProject(w.project.id, f.id)));
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(0);
    const target = { projectId: w.project.id, folderId: f.id };
    expect(await audits(w.team, "project.folder_attached")).toEqual([target]);
    expect(await audits(w.team, "project.folder_detached")).toEqual([target]);
  });

  it("refuses a folder as the project, and an archived project", async () => {
    const w = await world();
    const [a, b] = [await folder(w.as.alice, "A"), await folder(w.as.alice, "B")];
    expect((await put(w.as.alice, onProject(a.id, b.id))).json).toMatchObject({
      code: "not_for_folders",
    });
    await archive(w.as.alice, w.project.id);
    expect((await put(w.as.alice, onProject(w.project.id, a.id))).json).toMatchObject({
      code: "archived",
    });
  });

  it("says which projects use a folder, and nothing of conversations", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await thread(w.as.carol, { folder_ids: [f.id] });
    const used = () => ok(w.as.alice.get(`/v1/projects/${f.id}/used-in`));
    expect(await used()).toMatchObject({ projects: [], attach_to_new: false });
    await ok(put(w.as.alice, onProject(w.project.id, f.id)));
    expect(await used()).toMatchObject({
      projects: [{ id: w.project.id, name: expect.any(String) as string, archived_at: null }],
    });
    // SF8: deleting needs the folder empty, not unattached.
    await projectUpload(w.as.alice, f.id, "a.md", "A");
    const remove = async () =>
      del(w.as.alice, `/v1/projects/${f.id}?confirmed_use=${String((await used()).revision)}`);
    expect((await remove()).json).toMatchObject({ code: "project_in_use" });
    await removeFile(w.as.alice, f.id, "a.md");
    expect((await remove()).status).toBe(204);
    expect((await ok(w.as.alice.get(`/v1/projects/${w.project.id}/folders`))).folders).toEqual([]);
  });
});

describe("limits (AT4, ac-3)", () => {
  /** How many of the answers were 200, and the codes of the rest. */
  const tally = (all: { status: number; json: unknown }[]) => ({
    ok: all.filter((r) => r.status === 200).length,
    refused: all.filter((r) => r.status !== 200).map((r) => r.json),
  });

  it("10 per project and per conversation, also when two attach at once", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 12);
    const t = await thread(w.as.carol);
    for (const f of all.slice(0, 9)) {
      await ok(put(w.as.alice, onProject(w.project.id, f.id)));
      await ok(put(w.as.carol, onThread(t, f.id)));
    }
    const last = all.slice(9);
    const p = tally(
      await Promise.all(last.map((f) => put(w.as.alice, onProject(w.project.id, f.id)))),
    );
    expect(p.ok).toBe(1);
    expect(p.refused[0]).toMatchObject({ code: "folder_limit", scope: "project", limit: 10 });
    const c = tally(await Promise.all(last.map((f) => put(w.as.carol, onThread(t, f.id)))));
    expect(c.ok).toBe(1);
    expect(c.refused[0]).toMatchObject({ code: "folder_limit", scope: "conversation", limit: 10 });
  }, 60_000);

  it("20 per member across conversations, also at once and for a new conversation", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 23);
    const ids = all.map((f) => f.id);
    await thread(w.as.carol, { folder_ids: ids.slice(0, 10) });
    await thread(w.as.carol, { folder_ids: ids.slice(10, 19) });
    const each = await Promise.all([1, 2, 3].map(() => thread(w.as.carol)));
    const got = tally(
      await Promise.all(each.map((t, i) => put(w.as.carol, onThread(t, ids[19 + i] as string)))),
    );
    expect(got.ok).toBe(1);
    expect(got.refused[0]).toMatchObject({ code: "folder_limit", scope: "member", limit: 20 });
    const started = await w.as.carol.post("/v1/threads", { folder_ids: [ids[22]] });
    expect(started.json).toMatchObject({ code: "folder_limit", scope: "member" });
    // One that is open already is no new folder.
    await ok(put(w.as.carol, onThread(each[0] as string, ids[0] as string)));
    // The folders don't count towards the open projects.
    await thread(w.as.carol, { project_id: w.project.id });
  }, 60_000);

  it("past 20 through a project, the latest conversation keeps its folders and the list says so", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 22);
    for (const f of all) await projectUpload(w.as.alice, f.id, "x.md", f.id);
    const ids = all.map((f) => f.id);
    const old = await thread(w.as.carol, { folder_ids: ids.slice(0, 10) });
    await thread(w.as.carol, { folder_ids: ids.slice(10, 20) });
    const inProject = await thread(w.as.carol, { project_id: w.project.id });
    // The editor is not stopped by, or told of, what carol has open.
    await ok(put(w.as.alice, onProject(w.project.id, ids[20] as string)));
    await ok(put(w.as.alice, onProject(w.project.id, ids[21] as string)));
    const mounted = async () => {
      const on = await Promise.all(all.map((f) => rows(w.team, w.people.carol.id, f.slug)));
      return ids.filter((_, i) => on[i]?.size === 1);
    };
    const held = await mounted();
    expect(held).toHaveLength(20);
    expect(held).toEqual(expect.arrayContaining(ids.slice(10)));
    expect((await listOf(w.as.carol, inProject)).map((f) => f.available)).toEqual([true, true]);
    expect((await listOf(w.as.carol, old)).filter((f) => f.available === false)).toHaveLength(2);
    // Using the old conversation brings all of its folders back.
    await fx.admin.query(
      `UPDATE threads SET last_activity_at = now() + interval '1 minute' WHERE id = $1`,
      [old],
    );
    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.people.carol.id);
    expect(await mounted()).toEqual(expect.arrayContaining(ids.slice(0, 10)));
    expect(await mounted()).toHaveLength(20);
  }, 60_000);
});

describe("other people's marks (review of #1186)", () => {
  /** Files by the row: `n` of `mb` MiB, all the same content, as a real copy of one file would be. */
  const fill = (w: World, f: Folder, n: number, mb: number) =>
    fx.admin.query(
      `INSERT INTO project_files (team_id, project_id, path, size_bytes, sha256, mime_type, blob_ref, added_by)
       SELECT $1::uuid, $2::uuid, 'big/' || g || '.bin', $3::bigint * 1048576, repeat('a', 64), 'application/octet-stream',
              'kaiju/teams/' || $1::uuid::text || '/projects/' || $2::uuid::text || '/' || repeat('a', 64), $4
         FROM generate_series(1, $5::int) g`,
      [w.team, f.id, mb, w.people.alice.id, n],
    );
  const MIB = 1024 * 1024;

  it("marked folders together hold at most 2 GiB: refused with the sizes, also when replacing", async () => {
    const w = await world();
    const [a, b, c] = await folders(w.as.alice, 3);
    if (!a || !b || !c) throw new Error("folders");
    await fill(w, a, 30, 40); // 1,200 MiB
    await fill(w, b, 30, 40);
    await fill(w, c, 1, 1);
    await ok(put(w.as.alice, markOf(a.id)));
    const refused = await put(w.as.alice, markOf(b.id));
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({
      code: "marked_folder_size",
      limit_bytes: 2048 * MIB,
      size_bytes: 1200 * MIB,
      marked_bytes: 1200 * MIB,
      folders: [{ id: a.id, name: "F00", size_bytes: 1200 * MIB }],
    });
    await ok(put(w.as.alice, markOf(c.id)));
    // Replacing the small one leaves too much; replacing the big one makes room.
    expect((await put(w.as.alice, markOf(b.id), { replace: c.id })).json).toMatchObject({
      code: "marked_folder_size",
    });
    await ok(put(w.as.alice, markOf(b.id), { replace: a.id }));
  });

  it("a marked folder that grew past it is not mounted, and the list says why", async () => {
    const w = await world();
    const [a, b, c] = await folders(w.as.alice, 3);
    if (!a || !b || !c) throw new Error("folders");
    for (const f of [a, b, c]) {
      await fill(w, f, 1, 1);
      await ok(put(w.as.alice, markOf(f.id)));
    }
    const t = await thread(w.as.carol);
    await fx.admin.query(`DELETE FROM project_files WHERE project_id = ANY($1)`, [[a.id, b.id]]);
    await fill(w, a, 30, 40);
    await fill(w, b, 30, 40);
    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.people.carol.id);
    const sizes = async () =>
      Promise.all([a, b, c].map(async (f) => (await rows(w.team, w.people.carol.id, f.slug)).size));
    // The oldest first; a later one that still fits is not held back.
    expect(await sizes()).toEqual([30, 0, 1]);
    const state = async (id: string) => (await listOf(w.as.carol, t)).find((f) => f.id === id);
    expect(await state(a.id)).toMatchObject({ available: true });
    expect(await state(b.id)).toMatchObject({
      available: false,
      unavailable_reason: "marked_size",
    });
    // Her own choice is not capped.
    await ok(del(w.as.carol, onThread(t, b.id)));
    await ok(put(w.as.carol, onThread(t, b.id)));
    expect(await sizes()).toEqual([30, 30, 1]);
    expect(await state(b.id)).toMatchObject({ available: true });
  });

  it("never use up what a member may attach herself, nor do a project's folders", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 22);
    // Marks change over time, and every old conversation keeps its own: 20 folders, none her choice.
    for (let i = 0; i < 20; i += 5) {
      const five = all.slice(i, i + 5);
      for (const f of five) await ok(put(w.as.alice, markOf(f.id)));
      await thread(w.as.carol);
      for (const f of five) await ok(del(w.as.alice, markOf(f.id)));
    }
    await ok(put(w.as.alice, onProject(w.project.id, all[21]?.id as string)));
    const t = await thread(w.as.carol, { project_id: w.project.id });
    await ok(put(w.as.carol, onThread(t, all[20]?.id as string)));
    expect((await listOf(w.as.carol, t)).map((f) => f.available)).toEqual([true, true]);
  }, 60_000);

  it("marking with replace and starting a conversation with those folders never deadlock", async () => {
    const w = await world();
    const two = (await folders(w.as.alice, 2)).map((f) => f.id);
    await ok(put(w.as.alice, markOf(two[0] as string)));
    let on = 0;
    for (let i = 0; i < 25; i += 1) {
      const [now, next] = [two[on] as string, two[1 - on] as string];
      const all = await Promise.all([
        put(w.as.alice, markOf(next), { replace: now }),
        w.as.bob.post("/v1/threads", { folder_ids: two }),
        w.as.carol.post("/v1/threads", { folder_ids: [...two].reverse() }),
      ]);
      expect(all.map((r) => r.status)).toEqual([200, 201, 201]);
      on = 1 - on;
    }
  }, 60_000);
});

describe("Attach to new conversations (AT9, ac-2)", () => {
  const start = (w: World, more: Record<string, unknown>) =>
    withTeam(fx.db, w.team, (tx) =>
      createThread(tx, {
        teamId: w.team,
        ownerUserId: w.people.carol.id,
        projectId: null,
        agent: null,
        title: null,
        ...more,
      }),
    );
  const sourceRows = async (t: string) =>
    (
      await fx.admin.query<{ folder_id: string; source: string }>(
        `SELECT folder_id, source FROM thread_attached_folders WHERE thread_id = $1`,
        [t],
      )
    ).rows;

  it("conversations started afterwards have it; detached there, it stays away", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    const before = await thread(w.as.carol);
    expect(await ok(put(w.as.alice, markOf(f.id)))).toMatchObject({
      id: f.id,
      attach_to_new: true,
    });
    const loose = await thread(w.as.carol);
    const inProject = await thread(w.as.bob, { project_id: w.project.id });
    expect(await listOf(w.as.carol, before)).toEqual([]);
    expect(await sourcesOf(w.as.carol, loose)).toEqual({ [f.id]: ["marked"] });
    expect(await sourcesOf(w.as.bob, inProject)).toEqual({ [f.id]: ["marked"] });
    await ok(del(w.as.carol, onThread(loose, f.id)));
    await ok(put(w.as.alice, markOf(f.id)));
    expect(await listOf(w.as.carol, loose)).toEqual([]);
    // Unmarked: conversations that have it keep it, new ones don't get it.
    await ok(del(w.as.alice, markOf(f.id)));
    expect(await sourcesOf(w.as.bob, inProject)).toEqual({ [f.id]: ["marked"] });
    expect(await listOf(w.as.carol, await thread(w.as.carol))).toEqual([]);
    expect(await audits(w.team, "project.attach_to_new_changed")).toEqual([
      { projectId: f.id, attachToNew: true },
      { projectId: f.id, attachToNew: false, reason: "unmarked" },
    ]);
  });

  it("a conversation started without some of them never has those, nor do its files (KOBE-1209)", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 3);
    const [kept, off, plain] = all;
    if (!kept || !off || !plain) throw new Error("folders");
    for (const f of all) await projectUpload(w.as.alice, f.id, "a.md", "A");
    for (const f of [kept, off]) await ok(put(w.as.alice, markOf(f.id)));
    const shown = (ids: readonly string[]) => thread(w.as.carol, { marked_folder_ids: ids });
    // One that is not marked (any more) is not attached by naming it.
    const t = await shown([kept.id, plain.id, randomUUID()]);
    expect(await sourcesOf(w.as.carol, t)).toEqual({ [kept.id]: ["marked"] });
    expect(await sourcesOf(w.as.carol, await shown([]))).toEqual({});
    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.people.carol.id);
    expect((await rows(w.team, w.people.carol.id, kept.slug)).size).toBe(1);
    expect((await rows(w.team, w.people.carol.id, off.slug)).size).toBe(0);
    expect(Object.keys(await sourcesOf(w.as.carol, await thread(w.as.carol)))).toHaveLength(2);
  });

  it("a schedule's run and an eval get none; a test chat does", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await ok(put(w.as.alice, markOf(f.id)));
    const count = async (more: Record<string, unknown>) =>
      (await sourceRows((await start(w, more)).thread_id)).length;
    const made = await fx.admin.query<{ id: string }>(
      `INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
       VALUES ($1, $2, gen_random_uuid(), 'Daily', '{"kind":"daily","at":"08:00"}'::jsonb, 'UTC',
               true, now() + interval '1 day') RETURNING id`,
      [w.team, w.people.carol.id],
    );
    expect(await count({ scheduleId: made.rows[0]?.id })).toBe(0);
    // The eval runs' own rows need a skill and an agent: their foreign keys are not the subject.
    await fx.admin.query("ALTER TABLE threads DISABLE TRIGGER ALL");
    try {
      for (const key of ["skillEvalRunId", "agentScenarioRunId"]) {
        expect(await count({ [key]: randomUUID() }), key).toBe(0);
      }
    } finally {
      await fx.admin.query("ALTER TABLE threads ENABLE TRIGGER ALL");
    }
    expect(await count({})).toBe(1);
  });

  it("an owner attaching a folder that is there as marked changes nothing, nor the 10", async () => {
    const w = await world();
    const marked = await folder(w.as.alice, "Marked");
    await ok(put(w.as.alice, markOf(marked.id)));
    const all = await folders(w.as.alice, 11);
    // At the start and later: one row, and `marked` wins, so it stays on top of the 10.
    const t = await thread(w.as.carol, { folder_ids: [marked.id] });
    await ok(put(w.as.carol, onThread(t, marked.id)));
    expect(await sourceRows(t)).toEqual([{ folder_id: marked.id, source: "marked" }]);
    expect(await audits(w.team, "thread.folder_attached")).toEqual([]);
    for (const f of all.slice(0, 10)) await ok(put(w.as.carol, onThread(t, f.id)));
    expect((await put(w.as.carol, onThread(t, all[10]?.id as string))).json).toMatchObject({
      code: "folder_limit",
      scope: "conversation",
    });
    expect(await sourceRows(t)).toHaveLength(11);
    // Detached and attached again, it is the owner's choice and counts like any other.
    await ok(del(w.as.carol, onThread(t, marked.id)));
    expect((await put(w.as.carol, onThread(t, marked.id))).json).toMatchObject({
      code: "folder_limit",
    });
    await ok(del(w.as.carol, onThread(t, all[0]?.id as string)));
    await ok(put(w.as.carol, onThread(t, marked.id)));
    expect(await sourcesOf(w.as.carol, t)).toMatchObject({ [marked.id]: ["conversation"] });
  }, 60_000);

  it("members starting conversations with each other's marked folders at once don't deadlock", async () => {
    const w = await world();
    const two = await folders(w.as.alice, 2);
    for (const f of two) await ok(put(w.as.alice, markOf(f.id)));
    const ids = two.map((f) => f.id);
    for (let i = 0; i < 5; i += 1) {
      const started = await Promise.all([
        w.as.bob.post("/v1/threads", { folder_ids: [ids[0]] }),
        w.as.carol.post("/v1/threads", { folder_ids: [ids[1]] }),
      ]);
      expect(started.map((r) => r.status)).toEqual([201, 201]);
    }
  });

  it("only its owner or a Workspace admin marks it, and only a shared folder", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await w.as.alice.post(`/v1/projects/${f.id}/members`, {
      user_id: w.people.bob.id,
      role: "editor",
    });
    for (const b of [w.as.bob, w.as.carol]) {
      expect((await put(b, markOf(f.id))).status).toBe(403);
      expect((await del(b, markOf(f.id))).status).toBe(403);
    }
    await ok(put(w.as.admin, markOf(f.id)));
    await ok(del(w.as.alice, markOf(f.id)));
    expect((await put(w.as.alice, markOf(w.project.id))).json).toMatchObject({
      code: "not_a_folder",
    });
  });

  it("at most 5: the sixth names them, and replacing is one step, also at once", async () => {
    const w = await world();
    const all = await folders(w.as.alice, 8);
    const ids = all.map((f) => f.id);
    for (const id of ids.slice(0, 4)) await ok(put(w.as.alice, markOf(id)));
    const race = await Promise.all(ids.slice(4, 6).map((id) => put(w.as.alice, markOf(id))));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const markedNow = async () =>
      (
        await fx.admin.query<{ id: string }>(
          `SELECT id FROM projects WHERE team_id = $1 AND attach_to_new ORDER BY name`,
          [w.team],
        )
      ).rows.map((r) => r.id);
    const five = await markedNow();
    expect(five).toHaveLength(5);
    const sixth = await put(w.as.alice, markOf(ids[6] as string));
    expect(sixth.json).toMatchObject({ code: "marked_folder_limit", limit: 5 });
    expect((sixth.json.folders as { id: string; name: string }[]).map((f) => f.id)).toEqual(five);
    // One that is not marked replaces nothing.
    expect((await put(w.as.alice, markOf(ids[6] as string), { replace: ids[7] })).status).toBe(409);
    expect(await markedNow()).toEqual(five);
    // Two replacing the same one: one of them wins.
    const swap = await Promise.all(
      ids.slice(6).map((id) => put(w.as.alice, markOf(id), { replace: ids[0] })),
    );
    expect(swap.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await markedNow()).toHaveLength(5);
    expect(await markedNow()).not.toContain(ids[0]);
    expect(await audits(w.team, "project.attach_to_new_changed")).toContainEqual({
      projectId: ids[0],
      attachToNew: false,
      reason: "replaced",
    });
    expect((await start(w, {})).thread_id).toBeDefined();
  }, 60_000);
});

describe("who may replace a marked folder (Chris, 2027-01-01): its owner or a Workspace admin", () => {
  type Who = "admin" | "alice" | "bob";
  const markedIn = async (w: World) =>
    (
      await fx.admin.query<{ id: string }>(
        `SELECT id FROM projects WHERE team_id = $1 AND attach_to_new ORDER BY name`,
        [w.team],
      )
    ).rows.map((r) => r.id);
  const replace = (w: World, who: Who, next: Folder, old: Folder) =>
    put(w.as[who], markOf(next.id), { replace: old.id });
  const teamRole = (w: World, userId: string, role: string) =>
    fx.admin.query(`UPDATE team_members SET role = $3 WHERE team_id = $1 AND user_id = $2`, [
      w.team,
      userId,
      role,
    ]);
  /** alice's five marked folders, then one of bob's that is not. */
  async function full() {
    const w = await world();
    await teamRole(w, w.people.bob.id, "contributor");
    const five = await folders(w.as.alice, 5);
    for (const f of five) await ok(put(w.as.alice, markOf(f.id)));
    return { w, five, first: five[0] as Folder, bobs: await folder(w.as.bob, "Bob's") };
  }
  const ownerOf = (w: World, f: Folder, who: "bob") =>
    w.as.alice.post(`/v1/projects/${f.id}/members`, { user_id: w.people[who].id, role: "owner" });

  it("an owner replaces their own, and only an admin someone else's", async () => {
    const { w, five, first, bobs } = await full();
    const before = await markedIn(w);
    const refused = await replace(w, "bob", bobs, first);
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe("marked_folder_not_yours");
    // Also when there is room without it.
    await ok(del(w.as.alice, markOf((five[4] as Folder).id)));
    expect((await replace(w, "bob", bobs, first)).status).toBe(403);
    await ok(put(w.as.alice, markOf((five[4] as Folder).id)));
    expect(await markedIn(w)).toEqual(before);

    await ok(replace(w, "admin", bobs, first));
    expect(await markedIn(w)).toContain(bobs.id);
    expect(await markedIn(w)).not.toContain(first.id);
    await ok(replace(w, "bob", await folder(w.as.bob, "Bob's second"), bobs));
    expect(await markedIn(w)).not.toContain(bobs.id);
    // Taking the mark away follows the same rule.
    expect((await del(w.as.bob, markOf((five[1] as Folder).id))).status).toBe(403);
    await ok(del(w.as.admin, markOf((five[1] as Folder).id)));
  });

  it("says which of the five this member may replace, and whom to ask when it is none", async () => {
    const { w, five, first, bobs } = await full();
    const offered = async (who: Who) => {
      const res = await put(w.as[who], markOf(bobs.id));
      expect(res.status).toBe(409);
      const list = markedFoldersErrorSchema.parse(res.json);
      return {
        ids: list.folders.filter((f) => f.can_replace).map((f) => f.id),
        message: list.message,
      };
    };
    const none = await offered("bob");
    expect(none.ids).toEqual([]);
    expect(none.message).toContain("Ask a Workspace admin");
    expect((await offered("admin")).ids).toEqual(five.map((f) => f.id));
    // Each of several owners may.
    expect((await ownerOf(w, first, "bob")).status).toBe(201);
    const one = await offered("bob");
    expect(one.ids).toEqual([first.id]);
    expect(one.message).toContain("Choose which one to replace");
    await ok(replace(w, "bob", bobs, first));
  });

  it("only an admin replaces one without an owner", async () => {
    const { w, first, bobs } = await full();
    await fx.admin.query(`DELETE FROM project_members WHERE project_id = $1`, [first.id]);
    for (const who of ["bob", "alice"] as const) {
      const mine = who === "bob" ? bobs : await folder(w.as.alice, "Alice's sixth");
      expect((await replace(w, who, mine, first)).status, who).toBe(403);
    }
    await ok(replace(w, "admin", bobs, first));
  });

  it("goes by the role at the moment of the change, not when the request came in", async () => {
    const { w, first, bobs } = await full();
    await ownerOf(w, first, "bob");
    const before = await markedIn(w);
    const lock = new pg.Client({ connectionString: fx.database.adminUrl });
    await lock.connect();
    /** The request waits for the replaced folder's row; the right is lost; then it goes on. */
    const losing = async (who: Who, lose: () => Promise<unknown>) => {
      await lock.query("BEGIN");
      await lock.query(`SELECT 1 FROM projects WHERE id = $1 FOR UPDATE`, [first.id]);
      const request = replace(w, who, bobs, first);
      await expect
        .poll(
          async () =>
            (
              await fx.admin.query(
                `SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                  AND wait_event_type = 'Lock' AND query LIKE '%for no key update%'`,
              )
            ).rowCount,
          { timeout: 5_000 },
        )
        .toBe(1);
      await lose();
      await lock.query("COMMIT");
      const res = await request;
      // Not the right to mark the other folder, which is bob's own.
      expect(res.json.code).toBe("marked_folder_not_yours");
      return res.status;
    };
    try {
      expect(
        await losing("bob", () =>
          fx.admin.query(
            `UPDATE project_members SET role = 'editor' WHERE project_id = $1 AND user_id = $2`,
            [first.id, w.people.bob.id],
          ),
        ),
      ).toBe(403);
      await teamRole(w, w.people.bob.id, "team_admin");
      expect(await losing("bob", () => teamRole(w, w.people.bob.id, "contributor"))).toBe(403);
    } finally {
      await lock.end();
    }
    expect(await markedIn(w)).toEqual(before);
  });
});

describe("archived folders (SF7)", () => {
  it("archiving a marked folder ends the mark; it stays where it is and goes nowhere new", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await projectUpload(w.as.alice, f.id, "a.md", "A");
    await ok(put(w.as.alice, markOf(f.id)));
    const t = await thread(w.as.carol, { folder_ids: [f.id] });
    await ok(put(w.as.alice, onProject(w.project.id, f.id)));
    expect(await ok(archive(w.as.alice, f.id))).toMatchObject({ attach_to_new: false });
    expect(await audits(w.team, "project.attach_to_new_changed")).toContainEqual({
      projectId: f.id,
      attachToNew: false,
      reason: "archived",
    });
    // Readable where it is, and said to be archived.
    await fx.replica(0).deps.projectMounts.reconcileUser(w.team, w.people.carol.id);
    expect((await rows(w.team, w.people.carol.id, f.slug)).size).toBe(1);
    expect((await listOf(w.as.carol, t))[0]?.archived_at).not.toBeNull();
    // Nowhere new; where it is already, attaching again is no change.
    const next = await thread(w.as.carol);
    expect(await listOf(w.as.carol, next)).toEqual([]);
    for (const res of [
      await put(w.as.carol, onThread(next, f.id)),
      await w.as.carol.post("/v1/threads", { folder_ids: [f.id] }),
      await put(w.as.alice, markOf(f.id)),
    ]) {
      expect(res.json).toMatchObject({ code: "folder_archived" });
    }
    await ok(put(w.as.carol, onThread(t, f.id)));
    // Back from the archive it is not marked again.
    expect(await ok(archive(w.as.alice, f.id, false))).toMatchObject({ attach_to_new: false });
  });
});

describe("the sandbox can't change a shared folder (SV3, ac-5)", () => {
  it("refuses a push, a checkout and a Files panel write, for its owner too", async () => {
    const w = await world();
    const f = await folder(w.as.alice, "Research");
    await projectUpload(w.as.alice, f.id, "a.md", "A1");
    await thread(w.as.alice, { folder_ids: [f.id] });
    const token = auth.issue({
      sandboxId: randomUUID(),
      teamId: w.team,
      userId: w.people.alice.id,
    });
    const before = await rows(w.team, w.people.alice.id, f.slug);
    for (const name of ["a.md", "new.md"]) {
      expect(await push(token, `projects/${f.slug}/${name}`, "changed")).toMatchObject({
        status: "rejected",
        code: "read_only",
      });
    }
    expect((await w.as.alice.post(`/v1/projects/${f.id}/checkout`, {})).status).toBe(409);
    expect((await pull(token)).checkouts).toEqual([]);
    expect(
      (await workspaceUpload(w.as.alice, `projects/${f.slug}`, "x.md", "x")).status,
    ).toBeGreaterThanOrEqual(400);
    const after = await rows(w.team, w.people.alice.id, f.slug);
    expect([...after].map(([p, e]) => [p, e.sha256])).toEqual(
      [...before].map(([p, e]) => [p, e.sha256]),
    );
    const files = await w.as.alice.get(`/v1/projects/${f.id}/files`);
    expect((files.json.files as unknown[]).length).toBe(1);
  });
});
