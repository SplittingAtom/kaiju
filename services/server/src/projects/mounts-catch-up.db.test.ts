import { removeFile } from "../testing/direct-save-fixture.js";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import {
  fx,
  mountsSettled,
  projectUpload,
  rows,
  sha,
  silent,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import { put } from "../testing/direct-save-fixture.js";
import { lockWorkspace } from "../workspace-sync/store.js";
import { checkMounts, MOUNT_CHECK_CURSOR_KEY } from "./mount-check.js";

/**
 * KOBE-1208 (AT8): nobody keeps files they should no longer have, or misses ones they should,
 * when the update that follows a change comes too late, fails or is lost. alice owns the projects
 * and folders; bob and carol are members.
 */
const mounts = () => fx.replica(0).deps.projectMounts;

async function made(b: TestBrowser, body: Record<string, unknown>) {
  const res = await b.post("/v1/projects", body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as { id: string; slug: string };
}
const folder = (b: TestBrowser) =>
  made(b, { name: `F ${randomUUID().slice(0, 8)}`, kind: "folder" });

async function thread(b: TestBrowser, body: Record<string, unknown>): Promise<string> {
  const res = await b.post("/v1/threads", body);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.thread_id as string;
}
const del = (b: TestBrowser, path: string) => b.request("DELETE", path);
const readFile = async (b: TestBrowser, path: string) =>
  (await b.get(`/v1/workspace/file?${new URLSearchParams({ path }).toString()}`)).status;
const names = async (w: World, who: "alice" | "bob" | "carol", slug: string) => [
  ...(await rows(w.team, w.people[who].id, slug)).keys(),
];

/** Runs `fn` while `userId`'s workspace is locked by someone else. */
async function whileLocked(team: string, userId: string, fn: () => Promise<void>): Promise<void> {
  const lock = new pg.Client({ connectionString: fx.database.adminUrl });
  await lock.connect();
  try {
    await lock.query("BEGIN");
    await lock.query(
      `INSERT INTO workspace_sync (team_id, user_id) VALUES ($1, $2)
       ON CONFLICT (team_id, user_id) DO UPDATE SET updated_at = now()`,
      [team, userId],
    );
    await fn();
  } finally {
    await lock.query("ROLLBACK");
    await lock.end();
  }
}

/** `fn` ends while `who`'s workspace is locked, well before the background's 5 s. */
async function answersWhileLocked(
  w: World,
  who: "alice" | "bob",
  fn: () => Promise<void>,
): Promise<void> {
  let work: Promise<void> | undefined;
  await whileLocked(w.team, w.people[who].id, async () => {
    work = fn();
    // eslint-disable-next-line kaiju/no-test-sleep -- the bound under test
    const late = new Promise((r) => setTimeout(() => r("no answer"), 4_000));
    expect(await Promise.race([work, late])).toBeUndefined();
  }).finally(() => work);
}

/** Runs `fn` while the background updates stay with a change that has to wait for carol. */
async function whileBusy(w: World, fn: () => Promise<void>): Promise<void> {
  const other = await folder(w.as.alice);
  await thread(w.as.carol, { folder_ids: [other.id] });
  await whileLocked(w.team, w.people.carol.id, async () => {
    await projectUpload(w.as.alice, other.id, "x.md", "x");
    await fn();
  });
}

describe("deleting the project before its last change reached everyone", () => {
  it("takes a shared folder's files from the members who had it", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.bob, { folder_ids: [f.id] });
    await projectUpload(w.as.alice, f.id, "secret.md", "secret");
    const path = `projects/${f.slug}/secret.md`;
    await mountsSettled();
    expect(await readFile(w.as.bob, path)).toBe(200);

    await whileBusy(w, async () => {
      expect((await removeFile(w.as.alice, f.id, "secret.md")).status).toBe(200);
      expect((await del(w.as.alice, `/v1/projects/${f.id}`)).status).toBe(204);
      expect(await readFile(w.as.bob, path)).toBe(200);
    });
    await mountsSettled();
    expect(await readFile(w.as.bob, path)).toBe(404);
    expect(await names(w, "bob", f.slug)).toEqual([]);
  });

  it("and an ordinary project's from its creator and from a working copy", async () => {
    const w = await world();
    const { id, slug } = w.project;
    const file = await projectUpload(w.as.alice, id, "secret.md", "secret");
    await mountsSettled();
    expect((await w.as.bob.post(`/v1/projects/${id}/checkout`, {})).status).toBeLessThan(300);
    expect(await names(w, "alice", slug)).toEqual(["secret.md"]);
    expect(await names(w, "bob", slug)).toEqual(["secret.md"]);

    await whileBusy(w, async () => {
      expect((await del(w.as.admin, `/v1/projects/${id}/files/${file.id}`)).status).toBe(204);
      const gone = await del(w.as.admin, `/v1/projects/${id}?confirmed_uncommitted=1`);
      expect(gone.status, JSON.stringify(gone.json)).toBe(204);
    });
    expect(await names(w, "alice", slug)).toEqual([]);
    expect(await names(w, "bob", slug)).toEqual([]);
  });
});

describe("a member whose workspace is busy", () => {
  it("does not hold up the others, and gets the change at the next check", async () => {
    const w = await world();
    const [first, second] = [await folder(w.as.alice), await folder(w.as.alice)];
    await thread(w.as.carol, { folder_ids: [first.id] });
    await thread(w.as.bob, { folder_ids: [second.id] });
    await whileLocked(w.team, w.people.carol.id, async () => {
      await projectUpload(w.as.alice, first.id, "a.md", "a");
      await projectUpload(w.as.alice, second.id, "b.md", "b");
      expect(await names(w, "bob", second.slug)).toEqual(["b.md"]);
    });
    expect(await names(w, "carol", first.slug)).toEqual([]);
    mounts().retryFailed();
    expect(await names(w, "carol", first.slug)).toEqual(["a.md"]);
  }, 20_000);

  it("nor after a direct save: the saver first, the others in the background", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.alice, { folder_ids: [f.id] });
    await thread(w.as.bob, { folder_ids: [f.id] });
    await thread(w.as.carol, { folder_ids: [f.id] });
    await whileLocked(w.team, w.people.carol.id, async () => {
      const saved = await put(w.as.alice, f.id, "a.md", "a");
      expect(saved.status, JSON.stringify(saved.json)).toBe(200);
      expect(await names(w, "alice", f.slug)).toEqual(["a.md"]);
      expect(await names(w, "bob", f.slug)).toEqual(["a.md"]);
    });
    expect(await names(w, "carol", f.slug)).toEqual([]);
    mounts().retryFailed();
    expect(await names(w, "carol", f.slug)).toEqual(["a.md"]);
  }, 20_000);

  it("nor the saver's own answer: theirs comes in the background too", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.alice, { folder_ids: [f.id] });
    await answersWhileLocked(w, "alice", async () => {
      expect((await put(w.as.alice, f.id, "a.md", "a")).status).toBe(200);
    });
    await mountsSettled();
    expect(await names(w, "alice", f.slug)).toEqual(["a.md"]);
  }, 20_000);

  it("nor theirs when the change names only other members", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.bob, { folder_ids: [f.id] });
    await projectUpload(w.as.alice, f.id, "a.md", "a");
    await mountsSettled();
    await fx.admin.query(`DELETE FROM thread_attached_folders WHERE folder_id = $1`, [f.id]);
    await answersWhileLocked(w, "bob", () =>
      mounts().membersChanged(w.team, [w.people.carol.id], w.people.bob.id),
    );
    await mountsSettled();
    expect(await names(w, "bob", f.slug)).toEqual([]);
  }, 20_000);

  it("does not hold up a run start, which goes on without it", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.carol, { folder_ids: [f.id] });
    await projectUpload(w.as.alice, f.id, "a.md", "a");
    await mountsSettled(); // she has a workspace now
    await whileLocked(w.team, w.people.carol.id, async () => {
      const started = performance.now();
      const ok = await mounts().reconcileUser(w.team, w.people.carol.id, { lockTimeout: "200ms" });
      expect(ok).toBe(false);
      expect(performance.now() - started).toBeLessThan(3_000);
    });
  });

  it("is not taken for up to date while an older state is being written", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.bob, { folder_ids: [f.id] });
    await projectUpload(w.as.alice, f.id, "a.md", "new");
    await mountsSettled();
    const sync = mounts().workspace;
    if (!sync) throw new Error("no workspace store");
    const owner = { teamId: w.team, userId: w.people.bob.id };
    let update: Promise<boolean> | undefined;
    await withTeam(fx.db, w.team, async (tx) => {
      await lockWorkspace(tx, owner);
      await sync.putServerFile(
        tx,
        owner,
        {
          path: `projects/${f.slug}/a.md`,
          sha256: sha("old"),
          size: 3,
          blobKey: `kaiju/teams/${w.team}/projects/${f.id}/old`,
          mtimeMs: 1,
          executable: false,
        },
        "projects",
      );
      update = mounts().reconcileUser(w.team, owner.userId);
      // eslint-disable-next-line kaiju/no-test-sleep -- the update looks while the older state is uncommitted; it must not return
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(await update).toBe(true);
    expect((await rows(w.team, owner.userId, f.slug)).get("a.md")?.sha256).toBe(sha("new"));
  });
});

describe("the periodic check", () => {
  /** As if the server had stopped right after the change: nothing is queued anywhere. */
  const lost = (w: World, projectId: string) =>
    fx.admin.query(
      `INSERT INTO project_files (team_id, project_id, path, size_bytes, sha256, mime_type, blob_ref, added_by)
       VALUES ($1, $2, 'late.md', 1, repeat('a', 64), 'text/plain', $4, $3)`,
      [w.team, projectId, w.people.alice.id, `kaiju/teams/${w.team}/projects/${projectId}/late`],
    );
  const from = (w: World) =>
    fx.admin.query(
      `INSERT INTO site_settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [MOUNT_CHECK_CURSOR_KEY, `${w.team}/`],
    );
  const check = (members?: number) =>
    checkMounts({
      db: fx.db,
      mounts: mounts(),
      log: silent,
      ...(members === undefined ? {} : { members }),
    });

  it("brings members in line whose update was lost, a few at a time, and starts over", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    for (const b of [w.as.bob, w.as.carol]) await thread(b, { folder_ids: [f.id] });
    await lost(w, f.id);
    expect(await names(w, "bob", f.slug)).toEqual([]);
    await from(w);
    // The Workspace has four members.
    expect(await check(2)).toBe(2);
    expect(await check(2)).toBe(2);
    expect(await names(w, "bob", f.slug)).toEqual(["late.md"]);
    expect(await names(w, "carol", f.slug)).toEqual(["late.md"]);

    // To the end of the list, and then from its start again.
    await check(10_000);
    await fx.admin.query(`DELETE FROM project_files WHERE project_id = $1`, [f.id]);
    await check(10_000);
    expect(await names(w, "bob", f.slug)).toEqual([]);
  });

  it("goes on after a Workspace whose members can't be read", async () => {
    const worlds = [await world(), await world()].sort((a, b) => (a.team < b.team ? -1 : 1));
    const [broken, next] = worlds as [World, World];
    const f = await folder(next.as.alice);
    await thread(next.as.bob, { folder_ids: [f.id] });
    await lost(next, f.id);
    await from(broken);
    // Reading this Workspace's members fails every time.
    await fx.admin.query(
      `CREATE POLICY test_broken ON team_members AS RESTRICTIVE FOR SELECT
         USING (1 / (CASE WHEN team_id = '${broken.team}' THEN 0 ELSE 1 END) = 1)`,
    );
    try {
      await check(10_000);
    } finally {
      await fx.admin.query(`DROP POLICY test_broken ON team_members`);
    }
    expect(await names(next, "bob", f.slug)).toEqual(["late.md"]);
  });

  it("also finds someone who left the Workspace, and leaves one in deletion alone", async () => {
    const w = await world();
    const f = await folder(w.as.alice);
    await thread(w.as.bob, { folder_ids: [f.id] });
    await projectUpload(w.as.alice, f.id, "a.md", "a");
    await mountsSettled();
    await fx.admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [
      w.team,
      w.people.bob.id,
    ]);
    const state = (s: string) =>
      fx.admin
        .query("SET session_replication_role = replica")
        .then(() => fx.admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [w.team, s]))
        .finally(() => fx.admin.query("SET session_replication_role = origin"));
    await state("pending_deletion");
    await from(w);
    await check(1000);
    expect(await names(w, "bob", f.slug)).toEqual(["a.md"]);
    await state("active");
    await from(w);
    await check(1000);
    expect(await names(w, "bob", f.slug)).toEqual([]);
  });
});
