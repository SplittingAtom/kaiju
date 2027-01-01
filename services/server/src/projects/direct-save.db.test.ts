import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import { FOLDER_FILES_MAX, PROJECT_FILES_MAX, type ProjectSaveChange } from "@kaiju/protocol";
import {
  audits,
  detail,
  fx,
  multipart,
  objects,
  projectUpload,
  seqs,
  setHold,
  sha,
  silent,
  treeOf,
  workspaceUpload,
  world,
} from "../testing/project-commits-fixture.js";
import {
  filesOf,
  folderWorld,
  put,
  queued,
  saveAll,
  setRole,
  stage,
  staged,
  type FolderWorld,
} from "../testing/direct-save-fixture.js";
import { RawBody } from "../testing/browser.js";
import { whereabouts } from "./file-versions.js";
import { saveDirectly, type SaveDeps } from "./save.js";
import { stageUpload } from "./uploads.js";

/** KOBE-1202 (Shared Folders SV1, SV2, section 9): saving without a checkout. */

const NOBODY = "0".repeat(64);
const current = (w: FolderWorld) => filesOf(w.as.alice, w.folder.id);

/** Files that exist only as rows, as many as a limit test needs. */
async function fill(w: FolderWorld, projectId: string, n: number): Promise<void> {
  await fx.admin.query(
    `INSERT INTO project_files (team_id, id, project_id, path, size_bytes, sha256, mime_type,
                                blob_ref, source, added_by)
     SELECT $1, gen_random_uuid(), $2, 'fill/' || g || '.txt', 1, repeat('0', 64), 'text/plain',
            'kaiju/fill', 'upload', $3 FROM generate_series(1, $4::int) g`,
    [w.team, projectId, w.people.alice.id, n],
  );
  const next = ((await seqs(projectId)).at(-1) ?? 0) + 1;
  await fx.admin.query(
    `WITH c AS (
       INSERT INTO project_commits (team_id, project_id, seq, parent_id, author_user_id, author_kind,
                                    message, file_count, bytes)
       SELECT $1, $2, $3, head_commit_id, $4, 'user', 'fill', $5::int, $5::bigint FROM projects
        WHERE team_id = $1 AND id = $2 RETURNING id),
     e AS (
       INSERT INTO project_tree_entries (team_id, project_id, from_seq, path, sha256, blob_ref,
                                         size_bytes, mime_type, executable)
       SELECT $1, $2, $3, 'fill/' || g || '.txt', repeat('0', 64), 'kaiju/fill', 1, 'text/plain',
              false FROM generate_series(1, $5::int) g)
     UPDATE projects SET head_commit_id = (SELECT id FROM c) WHERE team_id = $1 AND id = $2`,
    [w.team, projectId, next, w.people.alice.id, n],
  );
}

const limitTeam = (w: FolderWorld, bytes: number | null, count: number | null) =>
  fx.admin.query(
    `INSERT INTO team_storage_quotas (team_id, max_bytes, max_objects, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (team_id) DO UPDATE SET max_bytes = $2, max_objects = $3`,
    [w.team, bytes, count, w.admin.id],
  );

const stagedObjects = (id: string) =>
  [...objects.objects.keys()].filter((k) => k.includes(`/projects/${id}/staged/`));
/** Nothing uploaded is stored or queued any more: a save deletes what it used in the background. */
const deletedSoon = async (w: FolderWorld, id: string) => {
  await expect.poll(() => stagedObjects(id)).toEqual([]);
  await expect
    .poll(async () => (await queue(w)).filter((r) => r.key.includes("/staged/")))
    .toEqual([]);
};
const queue = async (w: FolderWorld) =>
  (
    await fx.admin.query<{ key: string; due: boolean }>(
      `SELECT key, enqueued_at <= now() AS due FROM retention_blob_deletions WHERE team_id = $1`,
      [w.team],
    )
  ).rows;

describe("one action is one version (ac-1)", () => {
  it("an upload of many files, a folder rename, a new folder and a delete", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const names = Array.from({ length: 25 }, (_, i) => `in/${i}.md`);
    const changes: ProjectSaveChange[] = [];
    for (const path of names) {
      const content = await staged(w.dave, id, path, path);
      changes.push({ op: "put", path, base_sha256: null, content });
    }
    expect(await seqs(id)).toEqual([]);
    const saved = await saveAll(w.dave, id, changes);
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    expect(saved.json).toMatchObject({ status: "saved", seq: 1 });
    expect(saved.json.files).toHaveLength(25);
    expect(Object.keys(await current(w))).toHaveLength(25);

    const moved = await saveAll(
      w.as.alice,
      id,
      names.map((path) => ({
        op: "move" as const,
        path,
        base_sha256: sha(path),
        to: path.replace("in/", "out/"),
      })),
      "Rename the folder",
    );
    expect(moved.json).toMatchObject({ status: "saved", seq: 2 });
    expect(await current(w)).toHaveProperty(["out/3.md"], sha("in/3.md"));
    expect((await saveAll(w.dave, id, [{ op: "new_folder", path: "drafts" }])).json.seq).toBe(3);
    expect(Object.keys(await current(w)).some((p) => p.startsWith("drafts/"))).toBe(true);
    const gone = await saveAll(w.dave, id, [
      { op: "delete", path: "out/0.md", base_sha256: sha("in/0.md") },
      { op: "delete", path: "out/1.md", base_sha256: sha("in/1.md") },
    ]);
    expect(gone.json).toMatchObject({ status: "saved", seq: 4, files: [] });
    expect(await seqs(id)).toEqual([1, 2, 3, 4]);
    // The list and the version agree, and the old versions still read as they were.
    expect(treeOf(await detail(w.dave, id, 4))).toEqual(await current(w));
    expect(treeOf(await detail(w.dave, id, 1))).toHaveProperty(["in/0.md"], sha("in/0.md"));
  });

  it("works in a direct-mode project, swaps two names, and writes nothing when nothing changes", async () => {
    const w = await folderWorld();
    const id = w.project.id;
    const mode = await w.as.alice.patch(`/v1/projects/${id}`, { save_mode: "direct" });
    expect(mode.status, JSON.stringify(mode.json)).toBe(200);
    expect((await put(w.as.bob, id, "a.md", "A")).status).toBe(200);
    expect((await put(w.as.bob, id, "b.md", "B")).status).toBe(200);
    const swap = await saveAll(w.as.bob, id, [
      { op: "move", path: "a.md", base_sha256: sha("A"), to: "b.md" },
      { op: "move", path: "b.md", base_sha256: sha("B"), to: "a.md" },
    ]);
    expect(swap.status, JSON.stringify(swap.json)).toBe(200);
    expect(await filesOf(w.as.bob, id)).toEqual({ "a.md": sha("B"), "b.md": sha("A") });
    // The same save sent again (its answer was lost) is no conflict and no version.
    expect((await put(w.as.bob, id, "a.md", "B", "something older")).json).toEqual({
      status: "unchanged",
    });
    expect(await seqs(id)).toEqual([1, 2, 3]);
  });

  it("copies the saver's own My files, never another member's", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    expect((await workspaceUpload(w.dave, "work", "plan.md", "the plan")).status).toBe(201);
    const from = (sha256?: string): ProjectSaveChange => ({
      op: "put",
      path: "plan.md",
      base_sha256: null,
      content: {
        from: "workspace_file",
        path: "work/plan.md",
        ...(sha256 === undefined ? {} : { sha256 }),
      },
    });
    expect((await saveAll(w.as.alice, id, [from()])).json.code).toBe("source_missing");
    expect((await saveAll(w.dave, id, [from(NOBODY)])).json.code).toBe("source_changed");
    expect((await saveAll(w.dave, id, [from(sha("the plan"))])).status).toBe(200);
    const read = await w.as.carol.get(`/v1/projects/${id}/commits/1/files/plan.md`);
    expect(read.text).toBe("the plan");
  });
});

describe("saves of different files (ac-2)", () => {
  it("both succeed, also when both started before either wrote", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "a1");
    await put(w.dave, id, "b.md", "b1");
    const a = await staged(w.as.alice, id, "a.md", "a2");
    const b = await staged(w.dave, id, "b.md", "b2");
    const done = await queued(w.team, id, [
      () =>
        saveAll(w.as.alice, id, [{ op: "put", path: "a.md", base_sha256: sha("a1"), content: a }]),
      () => saveAll(w.dave, id, [{ op: "put", path: "b.md", base_sha256: sha("b1"), content: b }]),
    ]);
    expect(done.map((r) => r.json.status)).toEqual(["saved", "saved"]);
    expect(await current(w)).toEqual({ "a.md": sha("a2"), "b.md": sha("b2") });
    expect(await seqs(id)).toEqual([1, 2, 3, 4]);
  });
});

describe("the file changed since it was opened (ac-3)", () => {
  it("the second of two racing saves is refused with what is there now", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "a1");
    const mine = await staged(w.as.alice, id, "a.md", "mine");
    const theirs = await staged(w.dave, id, "a.md", "theirs");
    const change = (content: typeof mine, base: string): ProjectSaveChange[] => [
      { op: "put", path: "a.md", base_sha256: base, content },
    ];
    const [first, second] = await queued(w.team, id, [
      () => saveAll(w.dave, id, change(theirs, sha("a1"))),
      () => saveAll(w.as.alice, id, change(mine, sha("a1"))),
    ]);
    expect(first?.json.status).toBe("saved");
    expect(second?.status).toBe(409);
    expect(second?.json).toMatchObject({
      code: "save_conflict",
      head_seq: 2,
      conflicts: [
        {
          path: "a.md",
          reason: "changed",
          current: { sha256: sha("theirs"), size_bytes: 6, changed_by: w.daveId },
        },
      ],
    });
    expect(await current(w)).toEqual({ "a.md": sha("theirs") });
    // Compare: the current content, by the version the refusal names.
    const now = await w.as.alice.get(`/v1/projects/${id}/commits/2/files/a.md`);
    expect(now.text).toBe("theirs");
    // Save as a copy, then Replace, with the same upload each time.
    const copy = { op: "put", path: "a (copy).md", base_sha256: null, content: mine } as const;
    expect((await saveAll(w.as.alice, id, [copy])).status).toBe(200);
  });

  it("Replace names the version it replaces, so it is checked too", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "a1");
    await put(w.dave, id, "a.md", "a2", "a1");
    const mine = await staged(w.as.alice, id, "a.md", "mine");
    const replace = (base_sha256: string) =>
      saveAll(w.as.alice, id, [{ op: "put", path: "a.md", base_sha256, content: mine }]);
    const refused = await replace(sha("a1"));
    const seen = refused.json.conflicts[0].current.sha256 as string;
    await put(w.dave, id, "a.md", "a3", "a2");
    expect((await replace(seen)).json.conflicts[0].current.sha256).toBe(sha("a3"));
    expect((await replace(sha("a3"))).json.status).toBe("saved");
    expect(await current(w)).toEqual({ "a.md": sha("mine") });
  });

  it("deleted, renamed, name taken and path clashes, all listed and nothing written", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    for (const n of ["gone", "renamed", "kept", "taken", "file"]) {
      await put(w.dave, id, `${n}.md`, n);
    }
    await saveAll(w.dave, id, [
      { op: "delete", path: "gone.md", base_sha256: sha("gone") },
      { op: "move", path: "renamed.md", base_sha256: sha("renamed"), to: "new/name.md" },
    ]);
    const before = await current(w);
    const content = await staged(w.as.alice, id, "x", "mine");
    const res = await saveAll(w.as.alice, id, [
      { op: "put", path: "gone.md", base_sha256: sha("gone"), content },
      { op: "put", path: "renamed.md", base_sha256: sha("renamed"), content },
      { op: "put", path: "taken.md", base_sha256: null, content },
      { op: "move", path: "kept.md", base_sha256: sha("kept"), to: "file.md" },
      { op: "put", path: "file.md/inside.md", base_sha256: null, content },
      { op: "put", path: "new", base_sha256: null, content },
      { op: "put", path: "fine.md", base_sha256: null, content },
    ]);
    expect(res.status).toBe(409);
    const found = (res.json.conflicts as { path: string }[]).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    expect(found).toMatchObject(
      [
        { path: "gone.md", reason: "deleted" },
        { path: "renamed.md", reason: "deleted", moved_to: "new/name.md" },
        { path: "taken.md", reason: "name_taken", current: { sha256: sha("taken") } },
        { path: "file.md", reason: "name_taken", current: { sha256: sha("file") } },
        { path: "file.md/inside.md", reason: "path_clash", clash: "file.md" },
        { path: "new", reason: "path_clash", clash: "new/name.md" },
      ].sort((a, b) => a.path.localeCompare(b.path)),
    );
    expect(found[0]).not.toHaveProperty("moved_to");
    expect(await current(w)).toEqual(before);
    // A move over a file names it, as Replace does; a stale delete or move is refused.
    const over = (replaces_sha256: string) =>
      saveAll(w.as.alice, id, [
        {
          op: "move",
          path: "kept.md",
          base_sha256: sha("kept"),
          to: "file.md",
          replaces_sha256,
        },
      ]);
    expect((await over(NOBODY)).json.conflicts[0].reason).toBe("changed");
    expect((await over(sha("file"))).status).toBe(200);
    const stale = { op: "delete", path: "taken.md", base_sha256: NOBODY } as const;
    expect((await saveAll(w.dave, id, [stale])).json.conflicts[0].reason).toBe("changed");
    // Deleting what is gone already is done; deleting what was renamed is not.
    const again = { op: "delete", path: "gone.md", base_sha256: sha("gone") } as const;
    expect((await saveAll(w.dave, id, [again])).json.status).toBe("unchanged");
    const lost = { op: "delete", path: "renamed.md", base_sha256: sha("renamed") } as const;
    expect((await saveAll(w.dave, id, [lost])).json.conflicts[0].moved_to).toBe("new/name.md");
    expect((await saveAll(w.dave, id, [{ op: "new_folder", path: "new" }])).json).toMatchObject({
      conflicts: [{ path: "new", reason: "name_taken" }],
    });
  });

  it("a save that names a file twice is a bad request", async () => {
    const w = await folderWorld();
    await put(w.dave, w.folder.id, "a.md", "a");
    const a = { path: "a.md", base_sha256: sha("a") };
    const twice = [
      [
        { op: "delete", ...a },
        { op: "move", ...a, to: "b.md" },
      ],
      [{ op: "move", ...a, to: "a.md" }],
    ] as ProjectSaveChange[][];
    for (const changes of twice) {
      expect((await saveAll(w.dave, w.folder.id, changes)).status).toBe(400);
    }
  });
});

describe("limits (ac-4)", () => {
  it("1,000 files in a folder, 500 in a project; the refusal names the limit and the file", async () => {
    const w = await folderWorld();
    await w.as.alice.patch(`/v1/projects/${w.project.id}`, { save_mode: "direct" });
    for (const [id, max, words] of [
      [w.folder.id, FOLDER_FILES_MAX, "A shared folder holds at most 1,000 files"],
      [w.project.id, PROJECT_FILES_MAX, "A project holds at most 500 files"],
    ] as const) {
      await fill(w, id, max - 1);
      expect((await put(w.as.alice, id, "last.md", "fits")).status).toBe(200);
      const over = await put(w.as.alice, id, "over.md", "does not");
      expect([over.status, over.json.code]).toEqual([422, "too_many_files"]);
      expect(over.json.message).toBe(`${words}, so over.md can't be added.`);
      // The older upload has the same limit, and a full folder still lists, edits and renames.
      const { body, bytes } = multipart("old-way.md", "x");
      const old = await w.as.alice.request("POST", `/v1/projects/${id}/files`, body, {
        "content-length": String(bytes.length),
      });
      expect([old.status, old.json.code]).toEqual([507, "quota_exceeded"]);
      expect(old.json.message).toBe(`${words}, so old-way.md can't be added.`);
      expect(Object.keys(await filesOf(w.as.alice, id))).toHaveLength(max);
      expect((await put(w.as.alice, id, "last.md", "edited", "fits")).status).toBe(200);
      const head = (await seqs(id)).at(-1) ?? 0;
      expect((await detail(w.as.alice, id, head)).tree).toHaveLength(max);
    }
  });

  it("50 MiB per file, by name, before a byte is stored", async () => {
    const w = await folderWorld();
    const before = objects.objects.size;
    const res = await w.dave.request(
      "POST",
      `/v1/projects/${w.folder.id}/uploads?path=films%2Fbig.mov`,
      undefined,
      { "content-length": String(50 * 1024 * 1024 + 1) },
    );
    expect([res.status, res.json.code]).toEqual([413, "file_too_large"]);
    expect(res.json.message).toBe("films/big.mov is too large: a file here can be at most 50 MiB.");
    expect(objects.objects.size).toBe(before);
    // A claimed size does not get past it either.
    const content = {
      from: "upload" as const,
      upload_id: randomUUID(),
      sha256: NOBODY,
      size_bytes: 50 * 1024 * 1024 + 1,
    };
    const change = { op: "put", path: "big.mov", base_sha256: null, content } as const;
    expect((await saveAll(w.dave, w.folder.id, [change])).status).toBe(413);
  });
});

describe("quota, leftovers and audit (ac-5)", () => {
  it("waiting uploads count against the quota and the object budget", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await limitTeam(w, 100, null);
    const first = await staged(w.dave, id, "a", "x".repeat(60));
    const second = await stage(w.as.alice, id, "b", "y".repeat(60));
    expect([second.status, second.json.code, second.json.limit]).toEqual([
      507,
      "quota_exceeded",
      "bytes",
    ]);
    const used = await saveAll(w.dave, id, [
      { op: "put", path: "a", base_sha256: null, content: first },
    ]);
    expect(used.status, JSON.stringify(used.json)).toBe(200);
    expect((await stage(w.as.alice, id, "b", "y".repeat(40))).status).toBe(201);
    // The save itself: 60 stored and 40 waiting, but the limit is lower by now.
    await limitTeam(w, 90, null);
    const late = await saveAll(w.dave, id, [
      {
        op: "put",
        path: "b",
        base_sha256: null,
        content: { ...(await smallerLimit(w, id)), from: "upload" },
      },
    ]);
    expect([late.status, late.json.code]).toEqual([507, "quota_exceeded"]);
    await limitTeam(w, null, 2);
    const many = await stage(w.as.alice, id, "c", "c");
    expect([many.status, many.json.limit]).toEqual([507, "objects"]);
  });

  /** An upload made while there was room. */
  async function smallerLimit(w: FolderWorld, id: string) {
    await limitTeam(w, 1000, null);
    const upload = await staged(w.dave, id, "b", "z".repeat(40));
    await limitTeam(w, 90, null);
    return upload;
  }

  it("leaves nothing the blob deleter does not know: used uploads at once, others when due", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "saved");
    const upload = await staged(w.dave, id, "a.md", "refused");
    const change = { op: "put", path: "a.md", base_sha256: NOBODY, content: upload } as const;
    expect((await saveAll(w.dave, id, [change])).status).toBe(409);
    await expect.poll(() => stagedObjects(id)).toHaveLength(1);
    const known = new Map((await queue(w)).map((r) => [r.key, r.due]));
    const mine = stagedObjects(id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toContain(upload.upload_id);
    expect(known.get(mine[0] ?? "")).toBe(false);
    // The saved content itself is not queued.
    const blob = [...objects.objects.keys()].find((k) => k.endsWith(`${id}/blobs/${sha("saved")}`));
    expect(blob).toBeDefined();
    expect(known.has(blob ?? "")).toBe(false);
  });

  it("an upload that is gone, someone else's or not what it says saves nothing", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const mine = await staged(w.dave, id, "a.md", "hello");
    const save = (b: typeof w.dave, content: typeof mine) =>
      saveAll(b, id, [{ op: "put", path: "a.md", base_sha256: null, content }]);
    for (const res of [
      await save(w.as.alice, mine),
      await save(w.dave, { ...mine, upload_id: randomUUID() }),
      await save(w.dave, { ...mine, sha256: NOBODY }),
      await save(w.dave, { ...mine, size_bytes: 4 }),
    ]) {
      expect([res.status, res.json.code]).toEqual([409, "upload_missing"]);
    }
    expect(await seqs(id)).toEqual([]);
    // Two files with the same new content: the second one's claim is not what is recorded.
    const same = { ...mine, upload_id: randomUUID(), size_bytes: 999 };
    const both = await saveAll(w.dave, id, [
      { op: "put", path: "a.md", base_sha256: null, content: mine },
      { op: "put", path: "same.md", base_sha256: null, content: same },
    ]);
    expect(both.json.files.map((f: { size_bytes: number }) => f.size_bytes)).toEqual([5, 5]);
    // Content the folder holds already needs no copy; its size is the stored one, not the claim.
    const claim = { ...mine, upload_id: randomUUID(), size_bytes: 999 };
    const again = await saveAll(w.dave, id, [
      { op: "put", path: "b.md", base_sha256: null, content: claim },
    ]);
    expect(again.json.files).toEqual([{ path: "b.md", sha256: sha("hello"), size_bytes: 5 }]);
  });

  it("audits one save as one event, with counts and no names", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const secret = "merger-with-acme";
    const res = await saveAll(w.dave, id, [
      {
        op: "put",
        path: `${secret}.md`,
        base_sha256: null,
        content: await staged(w.dave, id, "a", secret),
      },
      { op: "new_folder", path: `${secret}-drafts` },
    ]);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const events = await audits(w.team, "project.committed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ projectId: id, seq: 1 });
    const all = await fx.admin.query(`SELECT target::text AS t FROM audit_log WHERE team_id = $1`, [
      w.team,
    ]);
    expect(JSON.stringify(all.rows)).not.toContain(secret);
  });
});

describe("who may save, and where", () => {
  it("readers and other Workspaces may not; an archived folder takes nothing", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const change = [{ op: "new_folder", path: "x" }] as const;
    expect((await stage(w.as.carol, id, "a", "a")).status).toBe(403);
    expect((await saveAll(w.as.carol, id, change)).status).toBe(403);
    const other = await world();
    expect((await stage(other.as.admin, id, "a", "a")).status).toBe(404);
    expect((await saveAll(other.as.admin, id, change)).status).toBe(404);
    await w.as.alice.patch(`/v1/projects/${id}`, { archived: true });
    expect((await stage(w.dave, id, "a", "a")).json.code).toBe("archived");
    expect((await saveAll(w.dave, id, change)).json.code).toBe("archived");
    expect(stagedObjects(id)).toEqual([]);
  });

  it("a review-mode project keeps its checkout: nothing is saved directly", async () => {
    const w = await folderWorld();
    const id = w.project.id;
    await projectUpload(w.as.alice, id, "a.md", "a");
    for (const res of [
      await stage(w.as.alice, id, "b.md", "b"),
      await saveAll(w.as.alice, id, [{ op: "delete", path: "a.md", base_sha256: sha("a") }]),
    ]) {
      expect([res.status, res.json.code]).toEqual([409, "checkout_required"]);
    }
    expect(await seqs(id)).toEqual([1]);
  });

  it("rights, the save mode and archiving are checked again when the save writes", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const save = async (name: string) => {
      const content = await staged(w.dave, id, name, name);
      return () => saveAll(w.dave, id, [{ op: "put", path: name, base_sha256: null, content }]);
    };
    const one = await save("one.md");
    const [demoted] = await queued(w.team, id, [one], () => setRole(w.team, w.daveId, "member"));
    expect(demoted?.status).toBe(403);
    await setRole(w.team, w.daveId, "contributor");

    const pid = w.project.id;
    await w.as.alice.patch(`/v1/projects/${pid}`, { save_mode: "direct" });
    const content = await staged(w.as.bob, pid, "b.md", "b");
    const change = [{ op: "put", path: "b.md", base_sha256: null, content }] as const;
    await w.as.alice.patch(`/v1/projects/${pid}`, { save_mode: "review" });
    expect((await saveAll(w.as.bob, pid, change)).json.code).toBe("checkout_required");
    expect(await seqs(pid)).toEqual([]);
    expect(await seqs(id)).toEqual([]);
  });

  it("the older upload and Add to project check the right again too", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await workspaceUpload(w.dave, "", "mine.md", "mine");
    const { body, bytes } = multipart("late.md", "late");
    const upload = () =>
      w.dave.request("POST", `/v1/projects/${id}/files`, body, {
        "content-length": String(bytes.length),
      });
    const add = () =>
      w.dave.post(`/v1/projects/${id}/files/import`, {
        source: { kind: "workspace_file", path: "mine.md" },
      });
    const done = await queued(w.team, id, [upload, add], () => setRole(w.team, w.daveId, "member"));
    expect(done.map((r) => [r.status, r.json.code])).toEqual([
      [403, "forbidden"],
      [403, "forbidden"],
    ]);
    expect(await seqs(id)).toEqual([]);
    expect([...objects.objects.keys()].filter((k) => k.includes(`/projects/${id}/files/`))).toEqual(
      [],
    );
  });
});

describe("the service, as an agent's run uses it (KOBE-1211)", () => {
  it("records the agent as the author", async () => {
    const w = await folderWorld();
    await workspaceUpload(w.dave, "", "report.md", "by the agent");
    const deps: SaveDeps = {
      db: fx.db,
      blobs: fx.replica(0).deps.blobs,
      mounts: undefined,
      limits: { quotaDefaultBytes: 1e9, maxObjectsDefault: 1e6, maxFileBytes: 1e6 },
      log: silent as unknown as SaveDeps["log"],
    };
    const saved = await saveDirectly(deps, {
      owner: { teamId: w.team, userId: w.daveId },
      projectId: w.folder.id,
      changes: [
        {
          op: "put",
          path: "report.md",
          base_sha256: null,
          content: { from: "workspace_file", path: "report.md" },
        },
      ],
      author: { userId: w.daveId, kind: "agent" },
    });
    expect(saved).toMatchObject({ status: "saved", seq: 1 });
    expect((await detail(w.dave, w.folder.id, 1)).commit.author_kind).toBe("agent");
  });
});

/** The independent review of #1187, by its numbers. */
describe("review findings", () => {
  const del = (path: string, content: string) =>
    ({ op: "delete", path, base_sha256: sha(content) }) as const;
  const mv = (path: string, content: string, to: string) =>
    ({ op: "move", path, base_sha256: sha(content), to }) as const;

  it("1: a move onto a deleted twin, sent again, keeps the file", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "same");
    await put(w.dave, id, "b.md", "same");
    const save = () => saveAll(w.dave, id, [del("b.md", "same"), mv("a.md", "same", "b.md")]);
    expect((await save()).json.status).toBe("saved");
    expect((await save()).json.status).toBe("unchanged");
    expect(await current(w)).toEqual({ "b.md": sha("same") });
  });

  it("1: so does the same save after someone else deleted the file to move", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "same");
    await put(w.dave, id, "b.md", "same");
    await saveAll(w.as.alice, id, [del("a.md", "same")]);
    await saveAll(w.dave, id, [mv("a.md", "same", "b.md"), del("b.md", "same")]);
    expect(await current(w)).toEqual({ "b.md": sha("same") });
    // With b.md moved on as well, the missing file is a conflict.
    const on = await saveAll(w.dave, id, [mv("a.md", "same", "b.md"), mv("b.md", "same", "c.md")]);
    expect(on.json.conflicts).toEqual([{ path: "a.md", reason: "deleted" }]);
  });

  it("2: used uploads go at once, and nothing else with them", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    // Something else that is due: the deleter's business, not this save's.
    await fx.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id, enqueued_at)
       VALUES ($1, $2, $3, $4, now() - interval '1 day')`,
      [w.team, `kaiju/teams/${w.team}/projects/${id}/files/other`, id, w.daveId],
    );
    await put(w.dave, id, "a.md", "x".repeat(40));
    await deletedSoon(w, id);
    expect((await queue(w)).map((r) => r.key.split("/").at(-1))).toEqual(["other"]);
  });

  it("2: a retry that meets the deleted upload hears that the save is done", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const content = await staged(w.dave, id, "a.md", "once");
    const change = [{ op: "put", path: "a.md", base_sha256: null, content }] as const;
    const key = stagedObjects(id)[0] ?? "";
    // The retry has planned its copy; the first save lands and deletes the upload before it reads.
    const get = objects.get.bind(objects);
    let first: Awaited<ReturnType<typeof saveAll>> | undefined;
    let met = false;
    objects.get = async (k, options) => {
      if (k === key && !met) {
        met = true;
        first = await saveAll(w.dave, id, change);
      }
      return get(k, options);
    };
    try {
      const retry = await saveAll(w.dave, id, change);
      expect(first?.json.status).toBe("saved");
      expect([retry.status, retry.json.status]).toEqual([200, "unchanged"]);
    } finally {
      objects.get = get;
    }
    expect(await seqs(id)).toEqual([1]);
  });

  it("3: a new folder and a swap may be repeated", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const folder = () => saveAll(w.dave, id, [{ op: "new_folder", path: "drafts" }]);
    expect((await folder()).json.status).toBe("saved");
    expect((await folder()).json.status).toBe("unchanged");
    await put(w.dave, id, "drafts/a.md", "A");
    expect((await folder()).json.conflicts[0].reason).toBe("name_taken");
    await put(w.dave, id, "b.md", "B");
    const swap = () =>
      saveAll(w.dave, id, [mv("drafts/a.md", "A", "b.md"), mv("b.md", "B", "drafts/a.md")]);
    expect((await swap()).json.status).toBe("saved");
    expect((await swap()).json.status).toBe("unchanged");
    expect(await current(w)).toMatchObject({ "b.md": sha("A"), "drafts/a.md": sha("B") });
  });

  it("4: deleting a file that was renamed, then edited, says where it is", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "one");
    await saveAll(w.as.alice, id, [mv("a.md", "one", "b.md")]);
    await put(w.as.alice, id, "b.md", "two", "one");
    await saveAll(w.as.alice, id, [mv("b.md", "two", "c.md")]);
    expect((await saveAll(w.dave, id, [del("a.md", "one")])).json.conflicts).toEqual([
      { path: "a.md", reason: "deleted", moved_to: "c.md" },
    ]);
    await saveAll(w.as.alice, id, [del("c.md", "two")]);
    expect((await saveAll(w.dave, id, [del("a.md", "one")])).json.status).toBe("unchanged");
    // No trace of it: not found, never "done".
    expect((await saveAll(w.dave, id, [del("never.md", "x")])).json.conflicts).toEqual([
      { path: "never.md", reason: "deleted" },
    ]);
  });

  it("5: refuses the name of a conflict copy, but lets one be renamed or deleted", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const name = "a.conflict-20270101T101010Z.md";
    const res = await put(w.dave, id, name, "x");
    expect([res.status, res.json.code]).toEqual([422, "invalid_input"]);
    await projectUpload(w.dave, id, name, "x");
    expect((await saveAll(w.dave, id, [mv(name, "x", "a.md")])).status).toBe(200);
  });

  it("6: checks the right and the size before it reads a save, and limits saves", async () => {
    const w = await folderWorld();
    const url = `/v1/projects/${w.folder.id}/save`;
    const big = new RawBody(Buffer.alloc(9 * 1024 * 1024, " "), "application/json");
    expect((await w.as.carol.request("POST", url, big)).status).toBe(403);
    const res = await w.dave.request("POST", url, big);
    expect([res.status, res.json.code]).toEqual([413, "payload_too_large"]);
    const long = (i: number, c: string) => `${`${c.repeat(120)}/`.repeat(4)}${i}.md`;
    const most = Array.from({ length: 1000 }, (_, i) => mv(long(i, "é"), "x", long(i, "ü")));
    // Read and judged: every file is missing.
    expect((await saveAll(w.dave, w.folder.id, most)).json.conflicts).toHaveLength(1000);
    await fx.admin.query(`UPDATE kobe_rate_limits SET count = 100000 WHERE key = $1`, [
      `kobe:project-save:${w.daveId}`,
    ]);
    expect((await saveAll(w.dave, w.folder.id, [del("x", "x")])).status).toBe(429);
  });

  it("7: asks the database as often for 40 missing files as for one", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const names = Array.from({ length: 40 }, (_, i) => `${i}.md`);
    await saveAll(
      w.dave,
      id,
      await Promise.all(
        names.map(async (path) => ({
          op: "put" as const,
          path,
          base_sha256: null,
          content: await staged(w.dave, id, path, path),
        })),
      ),
    );
    await saveAll(
      w.dave,
      id,
      names.map((n) => mv(n, n, `to/${n}`)),
    );
    const asked = async (some: readonly string[]) => {
      let n = 0;
      const save = await withTeam(fx.db, w.team, async (tx) => {
        const execute = tx.execute.bind(tx);
        tx.execute = ((q: Parameters<typeof execute>[0]) => {
          n++;
          return execute(q);
        }) as typeof tx.execute;
        return whereabouts(tx, w.team, id, some);
      });
      expect(save.size).toBe(some.length);
      expect(save.get("0.md")).toEqual({ movedTo: "to/0.md" });
      return n;
    };
    expect(await asked(names)).toBe(await asked(["0.md"]));
  });

  it("8: a file's type follows its own name, whatever held the content first", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const types = async () => {
      const { files } = (await w.dave.get(`/v1/projects/${id}/files`)).json as {
        files: { path: string; mime_type: string }[];
      };
      return Object.fromEntries(files.map((f) => [f.path, f.mime_type]));
    };
    await put(w.dave, id, "empty.bin", "");
    await put(w.dave, id, "empty.md", "");
    const png = "\x89PNG\r\n\x1a\n";
    const image = await staged(w.dave, id, "x", Buffer.from(png, "latin1"));
    const text = await staged(w.dave, id, "x", "a,b");
    await saveAll(w.dave, id, [
      { op: "put", path: "t.csv", base_sha256: null, content: text },
      { op: "put", path: "t.md", base_sha256: null, content: text },
      { op: "put", path: "image.md", base_sha256: null, content: image },
    ]);
    expect(await types()).toEqual({
      "empty.bin": "application/octet-stream",
      "empty.md": "text/markdown",
      "t.csv": "text/csv",
      "t.md": "text/markdown",
      "image.md": "image/png",
    });
    await saveAll(w.dave, id, [mv("t.csv", "a,b", "t.json")]);
    expect((await types())["t.json"]).toBe("application/json");
  });
});

/** The second review of #1187, by its letters. */
describe("re-review findings", () => {
  const stageAt = (b: FolderWorld["dave"], id: string, content: string) =>
    stage(b, id, "x.md", content);
  const expire = (w: FolderWorld) =>
    fx.admin.query(
      `UPDATE retention_blob_deletions SET enqueued_at = now() - interval '1 hour'
        WHERE team_id = $1 AND enqueued_at > now()`,
      [w.team],
    );

  for (const contents of ["equal", "different"] as const) {
    it(`A: 999 missing files of ${contents} contents are found at once, on stale statistics`, async () => {
      const w = await folderWorld();
      const id = w.folder.id;
      const files = Array.from({ length: 999 }, (_, i) => ({
        path: `fill/${i + 1}.txt`,
        sha256: contents === "equal" ? NOBODY : sha(`content ${i + 1}`),
      }));
      // The planner knows the table as it was before the files came, and learns nothing new.
      await fx.admin.query(`ALTER TABLE project_tree_entries SET (autovacuum_enabled = false)`);
      await fx.admin.query(`ALTER TABLE project_commits SET (autovacuum_enabled = false)`);
      await fx.admin.query(`ANALYZE project_tree_entries, project_commits`);
      await fill(w, id, files.length);
      if (contents === "different") {
        for (const table of ["project_tree_entries", "project_files"]) {
          await fx.admin.query(
            `UPDATE ${table} t SET sha256 = f.sha256
               FROM unnest($2::text[], $3::text[]) AS f(path, sha256)
              WHERE t.project_id = $1 AND t.path = f.path`,
            [id, files.map((f) => f.path), files.map((f) => f.sha256)],
          );
        }
      }
      const moves = files.map((f) => ({
        op: "move" as const,
        path: f.path,
        base_sha256: f.sha256,
        to: f.path.replace("fill/", "to/"),
      }));
      const timed = async (changes: readonly ProjectSaveChange[]) => {
        const from = performance.now();
        const res = await saveAll(w.dave, id, changes);
        return { res, ms: performance.now() - from };
      };
      const renamed = await timed(moves);
      expect(renamed.res.json.status).toBe("saved");
      const deletes = files.map(({ path, sha256 }) => ({
        op: "delete" as const,
        path,
        base_sha256: sha256,
      }));
      const stale = await timed(deletes);
      expect(stale.res.status).toBe(409);
      expect(stale.res.json.conflicts).toHaveLength(999);
      expect(stale.res.json.conflicts[0].moved_to).toMatch(/^to\//);
      const again = await timed(moves);
      expect(again.res.json.status).toBe("unchanged");
      // Each takes well under a second; the query this replaced took minutes.
      for (const { ms } of [renamed, stale, again]) expect(ms).toBeLessThan(8_000);
    }, 60_000);
  }

  it("B: an unchanged save lets its uploads go; a conflict keeps them for Replace", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "a.md", "one");
    await deletedSoon(w, id);
    expect((await put(w.dave, id, "a.md", "one")).json.status).toBe("unchanged");
    await deletedSoon(w, id);
    expect((await put(w.dave, id, "a.md", "two", "zero")).status).toBe(409);
    expect(stagedObjects(id)).toHaveLength(1);
    expect((await queue(w)).filter((r) => r.key.includes("/staged/"))).toMatchObject([
      { due: false },
    ]);
  });

  it("C: under a legal hold a used upload stays but does not count; any other does", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await setHold(w.team, w.admin.id, true);
    try {
      await put(w.dave, id, "a.md", "x".repeat(40));
      await put(w.dave, id, "b.md", "y".repeat(40));
      // The same save again (its answer was lost) does not make them count.
      const kept = (await queue(w)).filter((r) => r.key.includes("/staged/"));
      expect(stagedObjects(id)).toHaveLength(2);
      expect(kept.map((r) => r.due)).toEqual([true, true]);
      await limitTeam(w, 200, null);
      // 80 in the version. An upload whose claimed content is held already was never read: 40.
      const other = await staged(w.dave, id, "c.md", "z".repeat(40));
      const claim = { ...other, sha256: sha("x".repeat(40)) };
      const lied = await saveAll(w.dave, id, [
        { op: "put", path: "c.md", base_sha256: null, content: claim },
      ]);
      expect(lied.json.status).toBe("saved");
      // An expired one: 40 more, 160 in all.
      expect((await stageAt(w.dave, id, "e".repeat(40))).status).toBe(201);
      await expire(w);
      expect((await stageAt(w.dave, id, "f".repeat(41))).status).toBe(507);
      expect((await stageAt(w.dave, id, "f".repeat(40))).status).toBe(201);
      expect(stagedObjects(id)).toHaveLength(5);
    } finally {
      await setHold(w.team, w.admin.id, false);
    }
  });

  it("C: an upload that broke off stored nothing and counts for nothing", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await setHold(w.team, w.admin.id, true);
    try {
      await limitTeam(w, 100, null);
      const broken = await w.dave.request(
        "POST",
        `/v1/projects/${id}/uploads?path=a.md`,
        new RawBody("short", "application/octet-stream"),
        { "content-length": "90" },
      );
      expect(broken.status).toBe(400);
      expect(stagedObjects(id)).toEqual([]);
      expect((await stageAt(w.dave, id, "x".repeat(90))).status).toBe(201);
    } finally {
      await setHold(w.team, w.admin.id, false);
    }
  });

  it("D: one member's unsaved uploads have a limit of their own", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await fx.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id, enqueued_at)
       VALUES ($1, $2, $3, $4, now() - interval '1 hour')`,
      [
        w.team,
        `kaiju/teams/${w.team}/projects/${id}/staged/${w.daveId}/${randomUUID()}.${10 * 1024 ** 3 - 5}`,
        id,
        w.daveId,
      ],
    );
    expect((await stageAt(w.dave, id, "12345")).status).toBe(201);
    const over = await stageAt(w.dave, id, "6");
    expect([over.status, over.json.code]).toEqual([507, "uploads_waiting"]);
    expect(over.json.message).toContain("10 GiB");
    expect((await stageAt(w.as.alice, id, "6")).status).toBe(201);
  });

  it("E: a move whose file someone else renamed says so, though the target looks done", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    await put(w.dave, id, "m1.md", "same");
    await put(w.dave, id, "m2.md", "same");
    await saveAll(w.as.alice, id, [
      { op: "move", path: "m1.md", base_sha256: sha("same"), to: "m3.md" },
    ]);
    const mine = {
      op: "move",
      path: "m1.md",
      base_sha256: sha("same"),
      to: "m2.md",
      replaces_sha256: sha("same"),
    } as const;
    const conflict = [{ path: "m1.md", reason: "deleted", moved_to: "m3.md" }];
    expect((await saveAll(w.dave, id, [mine])).json.conflicts).toEqual(conflict);
    // Also when the save has more to do.
    const more = { op: "new_folder", path: "new" } as const;
    expect((await saveAll(w.dave, id, [mine, more])).json.conflicts).toEqual(conflict);
    // Its own move, repeated, is done.
    const own = { ...mine, path: "m3.md" };
    expect((await saveAll(w.dave, id, [own])).json.status).toBe("saved");
    expect((await saveAll(w.dave, id, [own])).json.status).toBe("unchanged");
  });

  it("F: the answer does not wait for the object store to delete", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const remove = objects.delete.bind(objects);
    let release = () => {};
    const hung = new Promise<void>((resolve) => {
      release = resolve;
    });
    objects.delete = async (keys, options) => {
      await hung;
      return remove(keys, options);
    };
    try {
      const saved = await Promise.race([
        put(w.dave, id, "a.md", "one"),
        new Promise((resolve) => setTimeout(() => resolve("still waiting"), 5_000)),
      ]);
      expect(saved).toMatchObject({ json: { status: "saved" } });
      expect(stagedObjects(id)).toHaveLength(1);
    } finally {
      release();
      objects.delete = remove;
    }
    await deletedSoon(w, id);
  });
});

describe("counting the waiting uploads", () => {
  /** `n` uploads of `size` bytes waiting for each of these members, as rows only. */
  const waiting = (w: FolderWorld, members: readonly string[], n: number, size = 1) =>
    fx.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id, enqueued_at)
       SELECT $1::uuid, 'kaiju/teams/' || $1::uuid || '/projects/' || $2::uuid || '/staged/' || m || '/'
                  || gen_random_uuid() || '.' || $5::text, $2::uuid, m::uuid, now() + interval '1 hour'
         FROM unnest($3::text[]) m, generate_series(1, $4::int)`,
      [w.team, w.folder.id, members, n, size],
    );

  it("takes no time with 12,000 of them, under the lock every other write waits for", async () => {
    const w = await folderWorld();
    const { alice, bob, carol } = w.people;
    await waiting(w, [alice.id, bob.id, carol.id], 4000);
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const from = performance.now();
      expect((await stage(w.dave, w.folder.id, "a.md", "x")).status).toBe(201);
      times.push(performance.now() - from);
    }
    // About 20 ms; with a pattern match on every key it was 620 ms. The fastest of five: no noise.
    expect(Math.min(...times)).toBeLessThan(250);
    // They are counted: 12,005 bytes with these, and one byte more than the quota is too much.
    await limitTeam(w, 12_010, null);
    expect((await stage(w.dave, w.folder.id, "a.md", "x".repeat(6))).status).toBe(507);
    expect((await stage(w.dave, w.folder.id, "a.md", "x".repeat(5))).status).toBe(201);
  });

  it("one member may have 5,000", async () => {
    const w = await folderWorld();
    await waiting(w, [w.daveId], 4999, 0);
    expect((await stage(w.dave, w.folder.id, "a.md", "x")).status).toBe(201);
    const over = await stage(w.dave, w.folder.id, "a.md", "x");
    expect([over.status, over.json.code]).toEqual([507, "uploads_waiting"]);
    expect(over.json.message).toContain("5,000 uploads");
    expect((await stage(w.as.alice, w.folder.id, "a.md", "x")).status).toBe(201);
  });

  it("other keys in the queue neither count nor break it, whatever the configured prefix", async () => {
    const w = await folderWorld();
    const id = w.folder.id;
    const root = `kaiju/teams/${w.team}`;
    const mine = `projects/${id}/staged/${w.daveId}`;
    for (const key of [
      `${root}/${mine}/no-size`,
      `${root}/${mine}/x.`,
      `${root}/${mine}/x.12a`,
      `${root}/${mine}/x.-5`,
      `${root}/${mine}/x.${"9".repeat(40)}`,
      `${root}/projects/${id}/blobs/staged.500`,
      `${root}/threads/${id}/staged/${w.daveId}/x.500`,
      `other/${root}/${mine}/x.500`,
    ]) {
      await fx.admin.query(
        `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
         VALUES ($1, $2, $3, $4)`,
        [w.team, key, id, w.daveId],
      );
    }
    await limitTeam(w, 100, null);
    expect((await stage(w.dave, id, "a.md", "x".repeat(60))).status).toBe(201);
    expect((await stage(w.dave, id, "a.md", "x".repeat(41))).status).toBe(507);

    const upload = (size: number) =>
      stageUpload(
        {
          db: fx.db,
          blobs: { objects, prefix: "a_b/staged/c.1/" },
          limits: { quotaDefaultBytes: 1e9, maxObjectsDefault: 1e6 },
          maxWaitingBytes: 1e9,
          log: silent,
        },
        { teamId: w.team, userId: w.daveId },
        id,
        { size, body: Readable.from([Buffer.alloc(size)]) },
      );
    expect(await upload(60)).toMatchObject({ ok: true });
    expect(await upload(41)).toMatchObject({ ok: false, error: "quota_exceeded" });
  });
});
