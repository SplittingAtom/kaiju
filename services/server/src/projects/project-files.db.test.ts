import { reviewChanges } from "../testing/save-mode.js";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import { RawBody } from "../testing/browser.js";
import type { Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { RunFixture } from "../testing/run-fixture.js";
import { createWorkspaceSync } from "../workspace-sync/index.js";
import { storageUsed } from "../uploads/quota.js";
import { listLive } from "../workspace-sync/store.js";
import { OPERATION_LIMITS } from "../operation-limits.js";
import { expectRateLimited, fillLimit } from "../testing/operation-limits.js";

/**
 * KOBE-162 (ac-1): the project files API and how files reach members' workspaces. The `projects/`
 * area of a (team, user) workspace must hold exactly the files of the projects that user has open
 * (a conversation of their own in it, MT1/KOBE-578) and may view, as server writes (read-only to
 * the sandbox, KOBE-27), updated when files, members or conversations change and re-checked at
 * every run start.
 */
const f = new RunFixture();
const objects = new MemoryObjects();
const PREFIX = "kaiju/";
const silent = { error: () => {}, warn: () => {}, info: () => {} };

let sync: ReturnType<typeof createWorkspaceSync>;
beforeAll(async () => {
  await f.setup({ blobs: { objects, prefix: PREFIX } });
  sync = createWorkspaceSync({
    db: f.fx.db,
    objects,
    prefix: PREFIX,
    limits: { maxFileBytes: 1024 * 1024, maxWorkspaceBytes: 8 * 1024 * 1024, maxFiles: 1000 },
    log: silent,
  });
  for (const r of f.fx.replicas) r.deps.projectMounts.use(sync);
});
afterAll(async () => {
  await f.teardown();
});

const as = (p: Person) => f.on(0, p);

async function builder(team: string): Promise<Person> {
  const p = await f.member(team);
  await f.fx.admin.query(
    `UPDATE team_members SET role = 'contributor' WHERE team_id = $1 AND user_id = $2`,
    [team, p.id],
  );
  return p;
}

function multipart(fields: Record<string, string>, file: { name: string; data: string }) {
  const boundary = `----kaiju${randomBytes(6).toString("hex")}`;
  let body = "";
  for (const [k, v] of Object.entries(fields)) {
    body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  }
  body +=
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
    `Content-Type: text/markdown\r\n\r\n${file.data}\r\n--${boundary}--\r\n`;
  const bytes = Buffer.from(body);
  return {
    raw: new RawBody(bytes, `multipart/form-data; boundary=${boundary}`),
    headers: { "content-length": String(bytes.length) },
  };
}

function upload(p: Person, project: string, name: string, data: string, folder?: string) {
  const m = multipart(folder === undefined ? {} : { path: folder }, { name, data });
  return as(p).request("POST", `/v1/projects/${project}/files`, m.raw, m.headers);
}

async function create(p: Person, body: Record<string, unknown>) {
  const res = await as(p).post("/v1/projects", body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const made = res.json as { id: string; slug: string };
  if (body["kind"] === undefined) await reviewChanges(f.fx.admin, made.id);
  return made;
}

/** What `userId`'s workspace names under `projects/` (path -> sha256), straight from the manifest. */
async function mounted(team: string, userId: string): Promise<Record<string, string | undefined>> {
  await f.fx.replica(0).deps.projectMounts.settled();
  const entries = await withTeam(f.fx.db, team, (tx) =>
    listLive(tx, { teamId: team, userId }, "projects/", 1000),
  );
  for (const e of entries) expect(e.origin).toBe("server");
  return Object.fromEntries(entries.map((e) => [e.path, e.sha256]));
}

const paths = async (team: string, userId: string) => Object.keys(await mounted(team, userId));

/** A conversation in the project: what mounts it for that member (MT1, KOBE-578). */
async function converse(p: Person, project: string): Promise<string> {
  const res = await as(p).post("/v1/threads", { project_id: project });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.thread_id as string;
}

describe("project files API", () => {
  it("shares the member's upload limit (KOBE-813): nothing is added past it", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const project = await create(b, { name: "Limited" });
    await fillLimit(f.fx.admin, OPERATION_LIMITS.upload, b.id);
    expectRateLimited(await upload(b, project.id, "x.md", "x"), OPERATION_LIMITS.upload);
    expect((await as(b).get(`/v1/projects/${project.id}/files`)).json.files).toHaveLength(0);
  });

  it("lets owners and admins add and remove files; readers and outsiders cannot", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const m = await f.member(w.team);
    const project = await create(b, { name: "Docs" });
    // Someone from another workspace (every member of this one reads every project, KOBE-587).
    const outsider = (await f.world()).owner;

    const up = await upload(b, project.id, "brief.md", "# brief\n", "docs");
    expect(up.status, JSON.stringify(up.json)).toBe(201);
    expect(up.json).toMatchObject({
      project_id: project.id,
      path: "docs/brief.md",
      size_bytes: 8,
      source: "upload",
      added_by: b.id,
    });
    expect((await as(m).get(`/v1/projects/${project.id}/files`)).json.files).toHaveLength(1);
    expect((await as(m).get(`/v1/projects/${project.id}`)).json.file_count).toBe(1);
    // A reader uses the files but does not edit them; another workspace sees nothing.
    expect((await upload(m, project.id, "x.md", "x")).status).toBe(403);
    expect((await as(m).delete(`/v1/projects/${project.id}/files/${up.json.id}`)).status).toBe(403);
    expect((await upload(outsider, project.id, "x.md", "x")).status).toBe(404);
    expect((await as(outsider).get(`/v1/projects/${project.id}/files`)).status).toBe(404);
    // Same name and folder again; names and folders that could leave the project folder.
    expect((await upload(b, project.id, "brief.md", "again", "docs")).json.code).toBe(
      "already_exists",
    );
    expect((await upload(b, project.id, "ok.md", "x", "../escape")).status).toBeGreaterThanOrEqual(
      400,
    );
    expect((await upload(b, project.id, "ok.md", "x", "/abs")).status).toBeGreaterThanOrEqual(400);
    expect((await as(b).get(`/v1/projects/${project.id}/files`)).json.files).toHaveLength(1);

    const key = (
      await f.fx.admin.query<{ blob_ref: string }>(
        `SELECT blob_ref FROM project_files WHERE team_id = $1`,
        [w.team],
      )
    ).rows[0]?.blob_ref;
    expect(key).toMatch(new RegExp(`^${PREFIX}teams/${w.team}/projects/${project.id}/files/`));
    expect(objects.objects.get(key ?? "")?.toString()).toBe("# brief\n");
    // Deleting a project that still has files is refused. Removing the file is a commit (KOBE-579):
    // the object stays while an older commit names it; history pruning releases it (GV3).
    expect((await as(b).delete(`/v1/projects/${project.id}`)).status).toBe(409);
    expect((await as(b).delete(`/v1/projects/${project.id}/files/${up.json.id}`)).status).toBe(204);
    expect((await as(b).delete(`/v1/projects/${project.id}/files/${up.json.id}`)).status).toBe(404);
    expect(objects.objects.has(key ?? "")).toBe(true);
    const audits = await f.fx.admin.query<{ action: string; target: Record<string, unknown> }>(
      `SELECT action, target FROM audit_log WHERE team_id = $1 AND action LIKE 'project.file_%' ORDER BY seq`,
      [w.team],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      "project.file_added",
      "project.file_removed",
    ]);
    expect(JSON.stringify(audits.rows)).not.toContain("brief");
  });
});

describe("project files in members' workspaces", () => {
  it("mounts under projects/<slug>/ for members with a conversation and follows adds and removals", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const m1 = await f.member(w.team);
    const m2 = await f.member(w.team);
    const project = await create(b, { name: "Secret Plans", member_user_ids: [m1.id] });
    expect((await upload(b, project.id, "a.md", "A", "docs")).status).toBe(201);
    expect((await upload(b, project.id, "b.md", "B")).status).toBe(201);
    const expected = [`projects/${project.slug}/b.md`, `projects/${project.slug}/docs/a.md`];
    // Nothing is mounted before a conversation opens the project (MT1).
    expect(await paths(w.team, m1.id)).toEqual([]);
    await converse(m1, project.id);
    await converse(b, project.id);

    expect(await paths(w.team, m1.id)).toEqual(expected);
    expect(await paths(w.team, b.id)).toEqual(expected);
    // Without a conversation nothing is mounted, for a member or a team admin.
    expect(await paths(w.team, m2.id)).toEqual([]);
    expect(await paths(w.team, w.owner.id)).toEqual([]);

    // An unlisted member reads every project (KOBE-587): a conversation mounts it; removing a row
    // leaves a reader, whose conversation keeps the mount.
    await converse(m2, project.id);
    expect(await paths(w.team, m2.id)).toEqual(expected);
    expect((await as(b).delete(`/v1/projects/${project.id}/members/${m1.id}`)).status).toBe(204);
    expect(await paths(w.team, m1.id)).toEqual(expected);
    expect(await paths(w.team, m2.id)).toEqual(expected);

    // Removing a file unmounts it everywhere; adding one reaches the remaining members.
    const list = (await as(b).get(`/v1/projects/${project.id}/files`)).json.files as {
      id: string;
      path: string;
    }[];
    const a = list.find((x) => x.path === "docs/a.md");
    expect((await as(b).delete(`/v1/projects/${project.id}/files/${a?.id}`)).status).toBe(204);
    expect(await paths(w.team, m2.id)).toEqual([`projects/${project.slug}/b.md`]);
    expect((await upload(b, project.id, "c.md", "C")).status).toBe(201);
    expect(await paths(w.team, m2.id)).toEqual([
      `projects/${project.slug}/b.md`,
      `projects/${project.slug}/c.md`,
    ]);
    // Every mounted path is inside the project's own folder, whatever the file names were.
    for (const p of await paths(w.team, m2.id))
      expect(p.startsWith(`projects/${project.slug}/`)).toBe(true);
  });

  it("mounts for any reader with a conversation in the project", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const m1 = await f.member(w.team);
    const m2 = await f.member(w.team);
    const project = await create(b, { name: "Everyone" });
    await upload(b, project.id, "all.md", "all");
    for (const p of [b, m1, m2, w.owner]) {
      await converse(p, project.id);
      expect(await paths(w.team, p.id)).toEqual([`projects/${project.slug}/all.md`]);
    }
  });

  it("brings a workspace in line at every run start, and takes everything from a removed member", async () => {
    const w = await f.world(1);
    const b = await builder(w.team);
    const project = await create(b, { name: "Run Start" });
    await upload(b, project.id, "r.md", "R");
    const [member] = w.others;
    if (!member) throw new Error("member");
    const slugPath = `projects/${project.slug}/r.md`;
    const thread = await converse(member, project.id);
    expect(await paths(w.team, member.id)).toEqual([slugPath]);

    // A missed update: the rows are gone. The next run start restores them before the sandbox pulls.
    await f.fx.admin.query(
      `DELETE FROM workspace_files WHERE team_id = $1 AND user_id = $2 AND path LIKE 'projects/%'`,
      [w.team, member.id],
    );
    expect(await paths(w.team, member.id)).toEqual([]);
    const ws = await f.connect({
      team: w.team,
      owner: member,
      target: { teamId: w.team, userId: member.id },
    });
    const run = await f.message(member, thread, "hello");
    await ws.started(run);
    expect(await paths(w.team, member.id)).toEqual([slugPath]);

    // The user leaves the team: nothing stays mounted for them, whatever else is reconciled.
    await f.fx.admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [
      w.team,
      member.id,
    ]);
    await f.fx.replica(0).deps.projectMounts.reconcileUser(w.team, member.id);
    expect(await paths(w.team, member.id)).toEqual([]);
  });
});

describe("a save does not wait for everyone who has the files (KOBE-1208)", () => {
  it("returns while the others are still to come; a run start brings its member up to date (AT8)", async () => {
    const w = await f.world(2);
    const b = await builder(w.team);
    const [slow, member] = w.others;
    if (!slow || !member) throw new Error("members");
    const blocked = await create(b, { name: "Blocked" });
    await converse(slow, blocked.id);
    const made = await as(b).post("/v1/projects", { name: "Research", kind: "folder" });
    const folder = made.json as { id: string; slug: string };
    const started = await as(member).post("/v1/threads", { folder_ids: [folder.id] });
    const thread = started.json.thread_id as string;
    const ws = await f.connect({
      team: w.team,
      owner: member,
      target: { teamId: w.team, userId: member.id },
    });
    const now = async () =>
      (
        await f.fx.admin.query<{ path: string }>(
          `SELECT path FROM workspace_files
            WHERE team_id = $1 AND user_id = $2 AND NOT deleted ORDER BY path`,
          [w.team, member.id],
        )
      ).rows.map((r) => r.path);

    // One member's workspace is busy, so the background pass stays with the first project.
    const lock = new pg.Client({ connectionString: f.fx.database.adminUrl });
    await lock.connect();
    const mounts = f.fx.replica(0).deps.projectMounts;
    try {
      await lock.query("BEGIN");
      await lock.query(
        `INSERT INTO workspace_sync (team_id, user_id) VALUES ($1, $2)
         ON CONFLICT (team_id, user_id) DO UPDATE SET updated_at = now()`,
        [w.team, slow.id],
      );
      expect((await upload(b, blocked.id, "x.md", "X")).status).toBe(201);
      for (const name of ["a.md", "b.md", "c.md"]) {
        expect((await upload(b, folder.id, name, name)).status).toBe(201);
      }
      expect(await now()).toEqual([]);
      const run = await f.message(member, thread, "hello");
      await ws.started(run);
      expect(await now()).toEqual(
        ["a.md", "b.md", "c.md"].map((n) => `projects/${folder.slug}/${n}`),
      );
    } finally {
      await lock.query("ROLLBACK");
      await lock.end();
    }
    await mounts.settled();
    expect(await paths(w.team, slow.id)).toEqual([`projects/${blocked.slug}/x.md`]);
  });

  it("one pass at a time, so other requests still get a connection", async () => {
    const w = await f.world(12);
    const b = await builder(w.team);
    const projects = [await create(b, { name: "One" }), await create(b, { name: "Two" })];
    for (const m of w.others) for (const p of projects) await converse(m, p.id);
    let now = 0;
    let most = 0;
    const real = sync.putServerFile;
    sync.putServerFile = async (...args) => {
      // The uploader's own files come with their request; these are everyone else's.
      if (args[1].userId === b.id) return real.apply(sync, args);
      most = Math.max(most, (now += 1));
      try {
        return await real.apply(sync, args);
      } finally {
        now -= 1;
      }
    };
    try {
      await Promise.all(
        projects.flatMap((p) => ["a.md", "b.md", "c.md"].map((n) => upload(b, p.id, n, n))),
      );
      await f.fx.replica(0).deps.projectMounts.settled();
    } finally {
      sync.putServerFile = real;
    }
    // 4 at a time in the background; 10 connections in the pool.
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(4);
    for (const m of w.others) expect(await paths(w.team, m.id)).toHaveLength(6);
  });

  it("changes that come in during a pass share one more, and none is lost", async () => {
    const w = await f.world(1);
    const b = await builder(w.team);
    const [member] = w.others;
    if (!member) throw new Error("member");
    const project = await create(b, { name: "Busy" });
    await converse(member, project.id);
    const names = Array.from({ length: 6 }, (_, i) => `f${i}.md`);
    await Promise.all(names.map((n) => upload(b, project.id, n, n)));
    expect(await paths(w.team, member.id)).toEqual(
      names.map((n) => `projects/${project.slug}/${n}`),
    );
  });
});

describe("one membership decides files and memory (ac-3)", () => {
  it("project memory read/write follows the same project role as the file mounts", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const m = await f.member(w.team);
    const project = await create(b, { name: "Shared Brain", member_user_ids: [m.id] });
    await upload(b, project.id, "k.md", "K");
    await converse(m, project.id);
    const memory = (p: Person) =>
      as(p).put(`/v1/memory?project_id=${project.id}`, {
        scope: "project",
        path: "notes.md",
        content: "x",
      });
    expect((await memory(m)).status).toBe(200);
    expect((await as(m).get(`/v1/memory?scope=project&project_id=${project.id}`)).status).toBe(200);
    expect(await paths(w.team, m.id)).toHaveLength(1);

    expect((await as(b).delete(`/v1/projects/${project.id}/members/${m.id}`)).status).toBe(204);
    // Row removed: an implicit reader (KOBE-587) reads memory but no longer writes it; the
    // conversation keeps the files mounted.
    expect((await memory(m)).status).toBe(403);
    expect((await as(m).get(`/v1/memory?scope=project&project_id=${project.id}`)).status).toBe(200);
    expect(await paths(w.team, m.id)).toHaveLength(1);
    // A team admin acts as owner (PR3): memory yes; nothing mounted without a conversation (MT1).
    expect((await memory(w.owner)).status).toBe(200);
    expect(await paths(w.team, w.owner.id)).toEqual([]);
  });
});

describe("team storage quota counts project files once (KOBE-162)", () => {
  it("50 members do not multiply the usage, and their own saves are not affected", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const project = await create(b, { name: "Big Shared" });
    const members: Person[] = [];
    for (let i = 0; i < 49; i += 1) members.push(await f.member(w.team));
    for (const m of members) await converse(m, project.id);
    const data = "x".repeat(200_000);
    expect((await upload(b, project.id, "big.bin", data)).status).toBe(201);
    for (const m of members) expect(await paths(w.team, m.id)).toHaveLength(1);

    expect(await withTeam(f.fx.db, w.team, (tx) => storageUsed(tx, w.team))).toBe(200_000);
    // The mounts add nothing to a member's own workspace budget.
    const live = await f.fx.admin.query<{ n: string }>(
      `SELECT COALESCE(SUM(live_bytes), 0) AS n FROM workspace_sync WHERE team_id = $1`,
      [w.team],
    );
    expect(Number(live.rows[0]?.n)).toBe(0);
    // Removing the file gives the same single share back.
    const list = (await as(b).get(`/v1/projects/${project.id}/files`)).json.files as {
      id: string;
    }[];
    expect((await as(b).delete(`/v1/projects/${project.id}/files/${list[0]?.id}`)).status).toBe(
      204,
    );
    const after = await f.fx.admin.query<{ n: string }>(
      `SELECT COALESCE(SUM(live_bytes), 0) AS n FROM workspace_sync WHERE team_id = $1`,
      [w.team],
    );
    expect(Number(after.rows[0]?.n)).toBe(0);
  }, 120_000);
});

describe("a failed reconcile never leaves a row pointing at a deleted object", () => {
  it("keeps the object while a workspace could not be updated, and the next reconcile heals it", async () => {
    const w = await f.world();
    const b = await builder(w.team);
    const m = await f.member(w.team);
    const project = await create(b, { name: "Flaky" });
    await converse(m, project.id);
    await upload(b, project.id, "f.md", "F");
    const file = (
      (await as(b).get(`/v1/projects/${project.id}/files`)).json.files as { id: string }[]
    )[0];
    const key = (
      await f.fx.admin.query<{ blob_ref: string }>(
        `SELECT blob_ref FROM project_files WHERE team_id = $1`,
        [w.team],
      )
    ).rows[0]?.blob_ref as string;
    const real = sync.deleteServerFile;
    sync.deleteServerFile = () => Promise.reject(new Error("storage hiccup"));
    try {
      expect((await as(b).delete(`/v1/projects/${project.id}/files/${file?.id}`)).status).toBe(204);
      await f.fx.replica(0).deps.projectMounts.settled();
    } finally {
      sync.deleteServerFile = real;
    }
    // The member's row still names the object, so the object must still exist.
    expect(await paths(w.team, m.id)).toHaveLength(1);
    expect(objects.objects.has(key)).toBe(true);
    // Healing (the next run start) drops the stale row.
    expect(await f.fx.replica(0).deps.projectMounts.reconcileUser(w.team, m.id)).toBe(true);
    expect(await paths(w.team, m.id)).toEqual([]);
  });
});
