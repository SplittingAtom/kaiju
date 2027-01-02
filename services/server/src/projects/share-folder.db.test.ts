import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTeam } from "@kaiju/db";
import { filesOf, put, setRole, stage } from "../testing/direct-save-fixture.js";
import {
  PREFIX,
  audits,
  auth,
  detail,
  fx,
  objects,
  projectUpload,
  push,
  save,
  setHold,
  sha,
  shareTold,
  told,
  treeOf,
  workspaceUpload,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import type { TestBrowser } from "../testing/browser.js";
import { listLive } from "../workspace-sync/store.js";

/**
 * KOBE-1205 through the API: Share with workspace (SF5) and Copy to a new shared folder (SF6); that
 * an agent can do neither (ac-4) is in `folder-context.db.test.ts`.
 * admin: Workspace admin; alice: contributor, the project's owner; bob and carol: plain members.
 */
const share = (b: TestBrowser, path: string, name: string) =>
  shareTold(b, { path, name, kind: "folder" });
const copy = (b: TestBrowser, id: string, name: string) =>
  b.post(`/v1/projects/${id}/copy-to-folder`, { name });
const words = (res: { json: unknown }) => String((res.json as { message?: string }).message);

async function myFiles(w: World, userId: string): Promise<Record<string, string>> {
  const entries = await withTeam(fx.db, w.team, (tx) =>
    listLive(tx, { teamId: w.team, userId }, "", 10_000),
  );
  return Object.fromEntries(
    entries.filter((e) => !e.path.startsWith("projects/")).map((e) => [e.path, e.sha256 ?? ""]),
  );
}
const count = async (team: string) =>
  Number(
    (await fx.admin.query(`SELECT count(*) AS n FROM projects WHERE team_id = $1`, [team])).rows[0]
      ?.n,
  );

async function seed(w: World, b: TestBrowser = w.as.alice) {
  for (const [folder, name, content] of [
    ["private/docs", "a.md", "A"],
    ["private/docs/sub", "b.md", "B"],
    ["private/docs/sub", "dup.md", "A"],
    ["private", "keep.md", "K"],
  ] as const) {
    expect((await workspaceUpload(b, folder, name, content)).status).toBe(201);
  }
}
const KEPT = { "private/keep.md": sha("K") };

/** Runs `then` once, while the contents are being copied (no transaction is open). */
function duringCopy(then: (round: number) => Promise<unknown>, rounds = 1) {
  const real = objects.put.bind(objects);
  let round = 0;
  vi.spyOn(objects, "put").mockImplementation(async (key, body, size) => {
    if (key.includes("/projects/") && round < rounds) {
      round += 1;
      await then(round);
    }
    return real(key, body, size);
  });
}
const sandboxOf = (w: World, userId: string) =>
  auth.issue({ sandboxId: randomUUID(), teamId: w.team, userId });

afterEach(() => vi.restoreAllMocks());

describe("Share with workspace (ac-2)", () => {
  it("moves the folder into a shared folder that everyone reads and contributors edit", async () => {
    const w = await world();
    await seed(w);
    const res = await share(w.as.alice, "private/docs", "Team docs");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const made = res.json as { id: string };
    expect(res.json).toMatchObject({
      name: "Team docs",
      kind: "folder",
      save_mode: "direct",
      edit_access: "contributors",
      my_role: "owner",
      file_count: 3,
    });
    expect(await myFiles(w, w.people.alice.id)).toEqual(KEPT);
    const all = { "a.md": sha("A"), "sub/b.md": sha("B"), "sub/dup.md": sha("A") };
    expect(await filesOf(w.as.carol, made.id)).toEqual(all);
    expect((await stage(w.as.carol, made.id, "c.md", "C")).status).toBe(403);
    await setRole(w.team, w.people.bob.id, "contributor");
    expect((await put(w.as.bob, made.id, "c.md", "C")).status).toBe(200);

    // Its history starts here and never names the private folders above it.
    const first = await detail(w.as.carol, made.id, 1);
    expect(treeOf(first)).toEqual(all);
    expect(first.commit).toMatchObject({ author_kind: "user", message: "Shared from My files" });
  });

  it("is audited without names: made from My files, its version, the files that left (ac-5)", async () => {
    const w = await world();
    await seed(w);
    const made = (await share(w.as.alice, "private/docs", "Team docs")).json as { id: string };
    expect((await audits(w.team, "project.created")).at(-1)).toEqual({
      projectId: made.id,
      kind: "folder",
      editAccess: "contributors",
      from: "my_files",
    });
    const committed = (await audits(w.team, "project.committed")).at(-1);
    expect(committed).toMatchObject({ projectId: made.id, seq: 1, added: 3, fileCount: 3 });
    const gone = (await audits(w.team, "workspace.file_deleted")).at(-1);
    expect(gone).toEqual({ userId: w.people.alice.id, files: 3, bytes: 3 });
    expect(JSON.stringify([committed, gone])).not.toMatch(/docs|a\.md/);
  });

  it("says before how many files would move and which are hidden", async () => {
    const w = await world();
    await seed(w);
    const preview = (b: TestBrowser, path: string) =>
      b.get(`/v1/projects/from-folder/preview?kind=folder&path=${path}`);
    expect((await preview(w.as.alice, "private/docs")).json).toEqual({
      files: 3,
      files_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      hidden: [],
      hidden_count: 0,
    });
    for (const [folder, name] of [
      ["private/docs", ".env"],
      ["private/docs/.git", "config"],
      ["private/docs/.git/refs", "head"],
      ["private/docs/sub", ".keep"],
      ["private/docs/sub", ".npmrc"],
      ...["a", "b", "c"].map((d) => [`private/docs/z${d}`, ".env"] as const),
    ] as const) {
      expect((await workspaceUpload(w.as.alice, folder, name, "S")).status).toBe(201);
    }
    const res = await preview(w.as.alice, "private/docs");
    expect(res.json).toMatchObject({ files: 11, hidden_count: 6 });
    const { hidden } = res.json as { hidden: string[] };
    expect(hidden).toHaveLength(5);
    expect(hidden).toEqual(expect.arrayContaining([".env", ".git/", "sub/.npmrc"]));
    expect(hidden.join()).not.toMatch(/refs|keep/);
    // Only the caller's own files, and only for who may create.
    expect((await preview(w.as.admin, "private/docs")).status).toBe(422);
    expect((await preview(w.as.bob, "private/docs")).status).toBe(403);
    expect((await preview(w.as.alice, "uploads")).status).toBe(422);
    expect(Object.keys(await myFiles(w, w.people.alice.id))).toHaveLength(12);
  });

  it.each([{ kind: "folder" }, {}])(
    "shares only files the member was told of: %j (KOBE-1206)",
    async (kind) => {
      const w = await world();
      await seed(w);
      const b = w.as.alice;
      const body = { path: "private/docs", name: "Team docs", ...kind };
      const before = await myFiles(w, w.people.alice.id);
      const from = "/v1/projects/from-folder";
      // A page from before the update doesn't say what it told.
      const old = await b.post(from, body);
      expect(old.status).toBe(400);
      expect((old.json as { message: string }).message).toContain("Reload the page");

      const files_sha256 = await told(b, body);
      const env = async (name: string) =>
        expect((await workspaceUpload(b, "private/docs", name, "S")).status).toBe(201);
      await env(".env");
      const late = await b.post(from, { ...body, files_sha256 });
      expect([late.status, late.json]).toMatchObject([409, { code: "files_changed" }]);
      // While the contents are copied as well.
      const again = await told(b, body);
      duringCopy(() => env("late.env"));
      const during = await b.post(from, { ...body, files_sha256: again });
      expect([during.status, during.json]).toMatchObject([409, { code: "files_changed" }]);
      expect(await myFiles(w, w.people.alice.id)).toEqual({
        ...before,
        "private/docs/.env": sha("S"),
        "private/docs/late.env": sha("S"),
      });
      const res = await b.post(from, { ...body, files_sha256: await told(b, body) });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
    },
  );

  it("takes 1,000 files and refuses more", async () => {
    const w = await world();
    expect((await workspaceUpload(w.as.alice, "many", "f0.md", "M")).status).toBe(201);
    const fill = async (from: number, to: number) => {
      await fx.admin.query(
        `INSERT INTO workspace_files
         SELECT (jsonb_populate_record(w, jsonb_build_object('path', 'many/f' || g || '.md'))).*
           FROM workspace_files w, generate_series($3::int, $4::int) g
          WHERE w.team_id = $1 AND w.user_id = $2 AND w.path = 'many/f0.md'`,
        [w.team, w.people.alice.id, from, to],
      );
      await fx.admin.query(
        `UPDATE workspace_sync SET live_files = live_files + $2, live_bytes = live_bytes + $2
          WHERE team_id = $1`,
        [w.team, to - from + 1],
      );
    };
    await fill(1, 1000);
    const before = await count(w.team);
    const many = await share(w.as.alice, "many", "Many");
    expect(many.status).toBe(422);
    expect(words(many)).toContain("at most 1000 files");
    expect(Object.keys(await myFiles(w, w.people.alice.id))).toHaveLength(1001);
    expect(await count(w.team)).toBe(before);

    await fx.admin.query(
      `DELETE FROM workspace_files WHERE team_id = $1 AND path = 'many/f1000.md'`,
      [w.team],
    );
    await fx.admin.query(
      `UPDATE workspace_sync SET live_files = live_files - 1, live_bytes = live_bytes - 1
        WHERE team_id = $1`,
      [w.team],
    );
    const full = await share(w.as.alice, "many", "Many");
    expect(full.status, JSON.stringify(full.json)).toBe(201);
    expect(full.json).toMatchObject({ file_count: 1000 });
    expect(await myFiles(w, w.people.alice.id)).toEqual({});
    // Each file is a deletion of its own for the sandbox to pull, and the counters follow.
    const state = await fx.admin.query(
      `SELECT live_files, live_bytes::int, tombstones, head_rev::int,
              (SELECT count(DISTINCT rev)::int FROM workspace_files f
                WHERE f.team_id = s.team_id AND f.user_id = s.user_id AND deleted
                  AND rev BETWEEN 2 AND s.head_rev AND origin = 'server' AND blob_key IS NULL) AS revs
         FROM workspace_sync s WHERE team_id = $1`,
      [w.team],
    );
    expect(state.rows).toEqual([
      { live_files: 0, live_bytes: 0, tombstones: 1000, head_rev: 1001, revs: 1000 },
    ]);
  });

  it("refuses what can't go along, naming the file, and changes nothing", async () => {
    const w = await world();
    await seed(w);
    const alice = w.people.alice.id;
    const before = await myFiles(w, alice);
    const n = await count(w.team);
    for (const [path, status, text] of [
      ["uploads", 422, "My files"],
      ["projects", 422, "My files"],
      [`projects/${w.project.slug}`, 422, "My files"],
      [".kaiju", 404, ""],
      ["private/keep.md", 422, "a file, not a folder"],
      ["nowhere", 422, "create the shared folder under Shared Folders"],
    ] as const) {
      const res = await share(w.as.alice, path, "X");
      expect(res.status, path).toBe(status);
      expect(words(res)).toContain(text);
    }
    const size = (bytes: number) =>
      fx.admin.query(
        `UPDATE workspace_files SET size = $3 WHERE team_id = $1 AND user_id = $2 AND path LIKE '%sub/b.md'`,
        [w.team, alice, bytes],
      );
    await size(50 * 1024 * 1024 + 1);
    const big = await share(w.as.alice, "private/docs", "Big");
    expect([big.status, words(big)]).toEqual([
      413,
      "A file is larger than a shared folder's file may be (sub/b.md).",
    ]);
    await size(1);
    await setHold(w.team, w.admin.id, true);
    const held = await share(w.as.alice, "private/docs", "Held");
    expect([held.status, (held.json as { code: string }).code]).toEqual([409, "legal_hold"]);
    await setHold(w.team, w.admin.id, false);
    expect(await myFiles(w, alice)).toEqual(before);

    const copyOf = "a.conflict-20260101T000000Z.md";
    expect((await workspaceUpload(w.as.alice, "private/docs", copyOf, "C")).status).toBe(201);
    const conflict = await share(w.as.alice, "private/docs", "Conflict");
    expect(conflict.status).toBe(422);
    expect(words(conflict)).toContain(copyOf);
    expect(await count(w.team)).toBe(n);
  });

  it("only the caller's own files; not for plain members; the role is asked again at the end", async () => {
    const w = await world();
    await seed(w);
    await seed(w, w.as.bob);
    expect((await share(w.as.bob, "private/docs", "Docs")).status).toBe(403);
    expect((await share(w.as.admin, "private/docs", "Docs")).status).toBe(422);
    const before = await myFiles(w, w.people.alice.id);
    const n = await count(w.team);
    duringCopy(() => setRole(w.team, w.people.alice.id, "member"));
    expect((await share(w.as.alice, "private/docs", "Docs")).status).toBe(403);
    expect(await myFiles(w, w.people.alice.id)).toEqual(before);
    expect(await count(w.team)).toBe(n);
  });

  it("a copy that fails leaves My files and no folder", async () => {
    const w = await world();
    await seed(w);
    const before = await myFiles(w, w.people.alice.id);
    const n = await count(w.team);
    objects.objects.set(
      `${PREFIX}teams/${w.team}/users/${w.people.alice.id}/workspace/${sha("B")}`,
      Buffer.from("tampered"),
    );
    expect((await share(w.as.alice, "private/docs", "Docs")).status).toBe(503);
    expect(await myFiles(w, w.people.alice.id)).toEqual(before);
    expect(await count(w.team)).toBe(n);
  });

  it("fits in a Workspace without room for the files twice", async () => {
    const w = await world();
    await seed(w);
    await fx.admin.query(
      `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, 4, $2)
       ON CONFLICT (team_id) DO UPDATE SET max_bytes = 4`,
      [w.team, w.admin.id],
    );
    const res = await share(w.as.alice, "private/docs", "Docs");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    // Objects are really stored twice until the clean-up: refused, and it says so.
    await fx.admin.query(`UPDATE team_storage_quotas SET max_bytes = NULL, max_objects = 1`);
    expect((await workspaceUpload(w.as.alice, "more", "z.md", "Z")).status).toBe(507);
    const objs = await share(w.as.alice, "private", "Rest");
    expect([objs.status, objs.json]).toMatchObject([507, { limit: "objects" }]);
    expect(words(objs)).toContain("room for both");
    await fx.admin.query(`UPDATE team_storage_quotas SET max_objects = NULL`);
  });
});

describe("files that change while they are shared (ac-2)", () => {
  it("an edit made meanwhile goes along", async () => {
    const w = await world();
    await seed(w);
    duringCopy(async () => {
      const edit = await save(w.as.alice, "private/docs/a.md", sha("A"), "A2");
      expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    });
    const res = await share(w.as.alice, "private/docs", "Docs");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(await filesOf(w.as.alice, (res.json as { id: string }).id)).toEqual({
      "a.md": sha("A2"),
      "sub/b.md": sha("B"),
      "sub/dup.md": sha("A"),
    });
    expect(await myFiles(w, w.people.alice.id)).toEqual(KEPT);
  });

  it("a folder that never stands still is not shared", async () => {
    const w = await world();
    await seed(w);
    const n = await count(w.team);
    const text = (i: number) => (i === 0 ? "A" : `A${i}`);
    let edits = 0;
    // One after the other, though contents are copied at the same time.
    let last: Promise<unknown> = Promise.resolve();
    duringCopy(() => {
      last = last.then(async () => {
        const edit = await save(w.as.alice, "private/docs/a.md", sha(text(edits)), text(edits + 1));
        expect(edit.status).toBe(200);
        edits += 1;
      });
      return last;
    }, 20);
    const res = await share(w.as.alice, "private/docs", "Docs");
    expect([res.status, res.json]).toMatchObject([503, { code: "busy" }]);
    expect(await count(w.team)).toBe(n);
    expect(await myFiles(w, w.people.alice.id)).toMatchObject({
      "private/docs/a.md": sha(text(edits)),
      "private/docs/sub/b.md": sha("B"),
    });
  });

  it("asks the sandbox to push first; an edit it pushes later comes back to My files", async () => {
    const w = await world();
    await seed(w);
    const token = sandboxOf(w, w.people.alice.id);
    const wire = fx.replica(0).deps.sandboxWire;
    const sync = vi.spyOn(wire, "syncWorkspace").mockImplementation(async (owner) => {
      expect(owner).toEqual({ teamId: w.team, userId: w.people.alice.id });
      await push(token, "private/docs/late.md", "L");
      return "synced";
    });
    const res = await share(w.as.alice, "private/docs", "Docs");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    // For the preview and for the share.
    expect(sync).toHaveBeenCalledTimes(2);
    expect(await filesOf(w.as.alice, (res.json as { id: string }).id)).toMatchObject({
      "late.md": sha("L"),
    });
    expect(await push(token, "private/docs/a.md", "mine")).toMatchObject({ status: "applied" });
    expect(await myFiles(w, w.people.alice.id)).toEqual({
      ...KEPT,
      "private/docs/a.md": sha("mine"),
    });
    // Nothing is asked of the sandbox for a folder that is refused anyway.
    const refused = { path: "nowhere", name: "X", kind: "folder", files_sha256: sha("") };
    expect((await w.as.alice.post("/v1/projects/from-folder", refused)).status).toBe(422);
    expect(sync).toHaveBeenCalledTimes(2);
  });
});

/** Every row about the project, to tell that nothing was written. */
async function everything(team: string, id: string) {
  const tables = ["project_members", "project_files", "project_commits", "project_tree_entries"];
  const out: unknown[] = [
    (await fx.admin.query(`SELECT * FROM projects WHERE id = $1`, [id])).rows[0],
  ];
  for (const table of [...tables, "project_checkouts", "threads"]) {
    const res = await fx.admin.query<{ j: unknown }>(
      `SELECT to_jsonb(t) AS j FROM ${table} t WHERE team_id = $1 AND project_id = $2 ORDER BY 1`,
      [team, id],
    );
    out.push(res.rows);
  }
  return out;
}

describe("Copy to a new shared folder (ac-3)", () => {
  it("copies the committed files of a project that reviews changes, and changes nothing in it", async () => {
    const w = await world();
    const { id } = w.project;
    await projectUpload(w.as.alice, id, "a.md", "A");
    await projectUpload(w.as.alice, id, "b.md", "B");
    // Alice's working copy has an edit nobody committed.
    expect((await w.as.alice.post(`/v1/projects/${id}/checkout`, {})).status).toBe(200);
    const mine = `projects/${w.project.slug}/a.md`;
    expect((await save(w.as.alice, mine, sha("A"), "draft")).status).toBe(200);
    expect((await w.as.alice.post("/v1/threads", { project_id: id })).status).toBe(201);
    const before = await everything(w.team, id);

    const res = await copy(w.as.alice, id, "Plans");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const made = res.json as { id: string };
    expect(res.json).toMatchObject({ kind: "folder", name: "Plans", my_role: "owner" });
    expect(await filesOf(w.as.carol, made.id)).toEqual({ "a.md": sha("A"), "b.md": sha("B") });
    expect(await everything(w.team, id)).toEqual(before);
    for (const s of ["A", "B"]) {
      const key = `${PREFIX}teams/${w.team}/projects/${made.id}/blobs/${sha(s)}`;
      expect(objects.objects.get(key)?.toString()).toBe(s);
    }
    const first = await detail(w.as.alice, made.id, 1);
    expect((first.commit as { message?: string }).message).toMatch(
      /^Copied from P \w+, version 2$/,
    );
    expect((await w.as.alice.get(`/v1/projects/${made.id}/commits/2`)).status).toBe(404);
    expect((await audits(w.team, "project.created")).at(-1)).toEqual({
      projectId: made.id,
      kind: "folder",
      editAccess: "contributors",
      from: "project",
      sourceProjectId: id,
    });
  });

  it("for anyone who can read the project and create; archived ones too", async () => {
    const w = await world();
    const { id } = w.project;
    await projectUpload(w.as.alice, id, "a.md", "A");
    expect((await copy(w.as.bob, id, "Hers")).status).toBe(403);
    expect((await copy(w.as.admin, id, "Admin's")).status).toBe(201);
    const other = await world();
    expect((await copy(other.as.alice, id, "Theirs")).status).toBe(404);
    expect((await copy(w.as.alice, "nope", "X")).status).toBe(404);
    expect((await copy(w.as.alice, id, " ")).status).toBe(400);
    expect(
      (await w.as.alice.request("PATCH", `/v1/projects/${id}`, { archived: true })).status,
    ).toBe(200);
    expect((await copy(w.as.alice, id, "From the archive")).status).toBe(201);
  });

  it("refuses a Repo, a shared folder and a project without files", async () => {
    const w = await world();
    const { id } = w.project;
    const n = await count(w.team);
    const empty = await copy(w.as.alice, id, "X");
    expect([empty.status, words(empty)]).toEqual([
      422,
      "This project has no files to copy; create the shared folder under Shared Folders instead.",
    ]);
    await projectUpload(w.as.alice, id, "a.md", "A");
    await fx.admin.query(`UPDATE projects SET kind = 'repo' WHERE id = $1`, [id]);
    const repo = await copy(w.as.alice, id, "X");
    expect([repo.status, words(repo)]).toEqual([
      409,
      "A Repo can't be copied to a shared folder: its files live on its Git host.",
    ]);
    expect(await count(w.team)).toBe(n);
    const folder = await w.as.alice.post("/v1/projects", { name: "F", kind: "folder" });
    expect((await copy(w.as.alice, (folder.json as { id: string }).id, "X")).status).toBe(422);
  });

  it("refuses past the quota, and a path too long under the new name, naming the file", async () => {
    const w = await world();
    const { id } = w.project;
    await projectUpload(w.as.alice, id, "a.md", "A");
    const n = await count(w.team);
    await fx.admin.query(
      `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, 1, $2)
       ON CONFLICT (team_id) DO UPDATE SET max_bytes = 1`,
      [w.team, w.admin.id],
    );
    const full = await copy(w.as.alice, id, "X");
    expect([full.status, full.json]).toMatchObject([507, { limit: "bytes" }]);
    await fx.admin.query(`DELETE FROM team_storage_quotas WHERE team_id = $1`, [w.team]);

    const long = `${"d".repeat(200)}/${"e".repeat(200)}/${"f".repeat(200)}/${"g".repeat(200)}/${"h".repeat(180)}.md`;
    await fx.admin.query(`UPDATE project_tree_entries SET path = $2 WHERE project_id = $1`, [
      id,
      long,
    ]);
    const named = await copy(w.as.alice, id, "n".repeat(40));
    expect(named.status).toBe(422);
    expect(words(named)).toContain(long);
    expect(await count(w.team)).toBe(n);
  });

  it("a version saved during the copy is in it as a whole", async () => {
    const w = await world("direct");
    const { id } = w.project;
    await projectUpload(w.as.alice, id, "a.md", "A");
    duringCopy(() => put(w.as.alice, id, "b.md", "B"));
    const res = await copy(w.as.alice, id, "Now");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const made = (res.json as { id: string }).id;
    expect(await filesOf(w.as.alice, made)).toEqual({ "a.md": sha("A"), "b.md": sha("B") });
    expect((await detail(w.as.alice, made, 1)).commit).toMatchObject({
      message: expect.stringMatching(/version 2$/) as string,
    });
  });
});
