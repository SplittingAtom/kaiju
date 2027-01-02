import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTeam } from "@kaiju/db";
import type { AddFromMyFilesPreview, AddFromMyFilesResponse, TakenName } from "@kaiju/protocol";
import {
  filesOf,
  folderWorld,
  put,
  setRole,
  type FolderWorld,
} from "../testing/direct-save-fixture.js";
import {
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
  workspaceUpload,
} from "../testing/project-commits-fixture.js";
import { OPERATION_LIMITS } from "../operation-limits.js";
import { fillLimit } from "../testing/operation-limits.js";
import type { TestBrowser } from "../testing/browser.js";
import { listLive } from "../workspace-sync/store.js";

/**
 * KOBE-1206 through the API: files and folders of My files into a shared folder (Shared Folders UI7).
 * That an agent can't is in `folder-context.db.test.ts`. alice owns the folder; dave: contributor; bob and carol: plain members, who may only read it.
 */
const base = (id: string) => `/v1/projects/${id}/add-from-my-files`;
const preview = (b: TestBrowser, id: string, { paths, folder }: Drop) =>
  b.post(`${base(id)}/preview`, { paths, folder });
/** As the dialog does it: what the preview told goes with the request. */
const add = async (b: TestBrowser, id: string, body: Drop) =>
  b.post(base(id), {
    mode: "copy",
    files_sha256: body["files_sha256"] ?? (await told(b, id, body)),
    ...body,
  });
async function told(b: TestBrowser, id: string, body: Drop): Promise<string> {
  const { files_sha256 } = (await preview(b, id, { paths: body.paths }))
    .json as Partial<AddFromMyFilesPreview>;
  return files_sha256 ?? "0".repeat(64);
}
interface Drop {
  readonly paths: readonly string[];
  readonly folder?: string;
  readonly [more: string]: unknown;
}
const words = (res: { json: unknown }) => String((res.json as { message?: string }).message);
const code = (res: { status: number; json: unknown }) => [
  res.status,
  (res.json as { code?: string }).code,
];
const takenOf = (res: { json: unknown }) => (res.json as { taken: TakenName[] }).taken;

async function myFiles(w: FolderWorld, userId: string): Promise<Record<string, string>> {
  const entries = await withTeam(fx.db, w.team, (tx) =>
    listLive(tx, { teamId: w.team, userId }, "", 10_000),
  );
  return Object.fromEntries(
    entries.filter((e) => !e.path.startsWith("projects/")).map((e) => [e.path, e.sha256 ?? ""]),
  );
}
const versions = async (id: string) =>
  Number(
    (await fx.admin.query(`SELECT count(*) AS n FROM project_commits WHERE project_id = $1`, [id]))
      .rows[0]?.n,
  );

const FILES = {
  "private/plan.md": "PLAN",
  "private/docs/a.md": "A",
  "private/docs/sub/b.md": "B",
  "keep.md": "K",
};
const MINE = Object.fromEntries(Object.entries(FILES).map(([p, s]) => [p, sha(s)]));

async function upload(b: TestBrowser, path: string, content: string) {
  const at = path.lastIndexOf("/");
  const res = await workspaceUpload(b, path.slice(0, Math.max(at, 0)), path.slice(at + 1), content);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
}
/** Dave has files of his own, and the folder holds `plan.md` and `team/notes.md`. */
async function start() {
  const w = await folderWorld();
  for (const [path, content] of Object.entries(FILES)) await upload(w.dave, path, content);
  const id = w.folder.id;
  expect((await put(w.as.alice, id, "plan.md", "THEIRS")).status).toBe(200);
  expect((await put(w.as.alice, id, "team/notes.md", "N")).status).toBe(200);
  return { w, id, before: await filesOf(w.as.alice, id) };
}

/** Runs `then` while the contents are being copied (no transaction is open). */
function duringCopy(then: () => Promise<unknown>, rounds = 1) {
  const real = objects.put.bind(objects);
  let round = 0;
  vi.spyOn(objects, "put").mockImplementation(async (key, body, size) => {
    if (key.includes("/projects/") && round < rounds) {
      round += 1;
      await then();
    }
    return real(key, body, size);
  });
}
afterEach(() => vi.restoreAllMocks());

describe("one drop is one version (ac-1, ac-5)", () => {
  it("copies files and a whole folder into a folder inside it; My files stay", async () => {
    const { w, id, before } = await start();
    const res = await add(w.dave, id, { paths: ["private/docs", "keep.md"], folder: "team" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({
      status: "saved",
      seq: 3,
      added: [
        { source: "private/docs/a.md", path: "team/docs/a.md" },
        { source: "private/docs/sub/b.md", path: "team/docs/sub/b.md" },
        { source: "keep.md", path: "team/keep.md" },
      ],
    });
    expect(await filesOf(w.as.carol, id)).toEqual({
      ...before,
      "team/docs/a.md": sha("A"),
      "team/docs/sub/b.md": sha("B"),
      "team/keep.md": sha("K"),
    });
    expect(await myFiles(w, w.daveId)).toEqual(MINE);
    // Its message, which everyone reads, doesn't name the private folder.
    const { commit } = await detail(w.as.carol, id, 3);
    expect(commit).toMatchObject({ message: "Add 3 files", author_kind: "user" });
    expect((await audits(w.team, "project.committed")).at(-1)).toMatchObject({
      source: "my_files",
      added: 3,
      modified: 0,
    });
    expect(await audits(w.team, "workspace.file_deleted")).toEqual([]);
  });

  it("moves: the originals leave in the same step, audited without names (ac-4)", async () => {
    const { w, id } = await start();
    const res = await add(w.dave, id, { paths: ["private/docs"], mode: "move" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await filesOf(w.dave, id)).toMatchObject({ "docs/a.md": sha("A") });
    const { "private/docs/a.md": _a, "private/docs/sub/b.md": _b, ...left } = MINE;
    expect(await myFiles(w, w.daveId)).toEqual(left);
    const gone = await audits(w.team, "workspace.file_deleted");
    expect(gone).toEqual([{ userId: w.daveId, files: 2, bytes: 2 }]);
    expect(JSON.stringify([gone, await audits(w.team, "project.committed")])).not.toMatch(/\.md/);
  });

  it("a file the member dropped in uploads/ goes along; the rest of uploads and projects doesn't", async () => {
    const { w, id, before } = await start();
    await upload(w.dave, "uploads/scan.md", "S");
    for (const path of ["uploads", "projects", `projects/${w.folder.slug}/plan.md`]) {
      const res = await add(w.dave, id, { paths: [path] });
      expect(code(res), path).toEqual([422, "invalid_input"]);
      expect(words(res)).toContain("Only files and folders of My files");
    }
    expect(code(await add(w.dave, id, { paths: [".kaiju"] }))).toEqual([404, "source_missing"]);
    expect(code(await add(w.dave, id, { paths: ["keep.md", "nope"] }))).toEqual([
      404,
      "source_missing",
    ]);
    expect(await filesOf(w.dave, id)).toEqual(before);
    const res = await add(w.dave, id, { paths: ["uploads/scan.md"], mode: "move" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await filesOf(w.dave, id)).toEqual({ ...before, "scan.md": sha("S") });
    expect(await myFiles(w, w.daveId)).toEqual(MINE);
  });

  it("into a project that saves directly, not one that reviews changes", async () => {
    const { w } = await start();
    const direct = await w.dave.post("/v1/projects", { name: "Direct" });
    const own = (direct.json as { id: string }).id;
    await projectUpload(w.dave, own, "x.md", "X");
    expect((await add(w.dave, own, { paths: ["keep.md"] })).status).toBe(200);
    expect(await filesOf(w.dave, own)).toEqual({ "x.md": sha("X"), "keep.md": sha("K") });
    const review = await add(w.as.alice, w.project.id, { paths: ["keep.md"] });
    expect(code(review)).toEqual([409, "checkout_required"]);
  });
});

describe("names that are taken (ac-2, ac-3)", () => {
  it("are told before, then settled by a new name or by overwriting", async () => {
    const { w, id, before } = await start();
    const paths = ["private/plan.md", "private/docs"];
    await put(w.as.alice, id, "docs/a.md", "ALICE");
    const told = await preview(w.dave, id, { paths });
    expect(told.json).toEqual({
      files: 3,
      files_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      hidden: [],
      hidden_count: 0,
      may_move: true,
      taken: [
        {
          source: "private/plan.md",
          path: "plan.md",
          suggestion: "plan-2.md",
          current_sha256: sha("THEIRS"),
        },
        {
          source: "private/docs/a.md",
          path: "docs/a.md",
          suggestion: "a-2.md",
          current_sha256: sha("ALICE"),
        },
      ],
    });
    const n = await versions(id);
    const open = await add(w.dave, id, { paths, mode: "move" });
    expect(code(open)).toEqual([409, "names_taken"]);
    expect(takenOf(open)).toEqual((told.json as AddFromMyFilesPreview).taken);
    expect(await versions(id)).toBe(n);
    expect(await myFiles(w, w.daveId)).toEqual(MINE);

    const res = await add(w.dave, id, {
      paths,
      choices: [
        { source: "private/plan.md", overwrite_sha256: sha("THEIRS") },
        { source: "private/docs/a.md", name: "a-2.md" },
      ],
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await versions(id)).toBe(n + 1);
    expect(await filesOf(w.dave, id)).toEqual({
      ...before,
      "plan.md": sha("PLAN"),
      "docs/a.md": sha("ALICE"),
      "docs/a-2.md": sha("A"),
      "docs/sub/b.md": sha("B"),
    });
    // The overwritten version is in History and comes back from there.
    const back = await w.as.alice.post(`/v1/projects/${id}/commits/${n}/restore`, {
      path: "plan.md",
      base_sha256: sha("PLAN"),
    });
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    expect(await filesOf(w.dave, id)).toMatchObject({ "plan.md": sha("THEIRS") });
  });

  it("are asked about again, and only those, when the file moved on meanwhile", async () => {
    const { w, id } = await start();
    duringCopy(() => put(w.as.alice, id, "plan.md", "NEWER", "THEIRS"));
    const body = {
      paths: ["private/plan.md", "keep.md"],
      mode: "move",
      choices: [{ source: "private/plan.md", overwrite_sha256: sha("THEIRS") }],
    };
    const res = await add(w.dave, id, body);
    expect(code(res)).toEqual([409, "names_taken"]);
    expect(takenOf(res)).toMatchObject([{ path: "plan.md", current_sha256: sha("NEWER") }]);
    expect(await filesOf(w.dave, id)).not.toHaveProperty("keep.md");
    expect(await myFiles(w, w.daveId)).toEqual(MINE);
  });

  it("a file that is there already is no question, and a move of it takes the original", async () => {
    const { w, id } = await start();
    expect((await add(w.dave, id, { paths: ["keep.md"] })).status).toBe(200);
    const n = await versions(id);
    const again = await add(w.dave, id, { paths: ["keep.md"] });
    expect([again.status, again.json]).toMatchObject([200, { status: "unchanged" }]);
    expect(await myFiles(w, w.daveId)).toEqual(MINE);
    const moved = await add(w.dave, id, { paths: ["keep.md"], mode: "move" });
    expect((moved.json as AddFromMyFilesResponse).status).toBe("unchanged");
    expect(await versions(id)).toBe(n);
    expect(await myFiles(w, w.daveId)).not.toHaveProperty("keep.md");
    expect(await audits(w.team, "workspace.file_deleted")).toHaveLength(1);
  });
});

describe("what keeps the originals safe (ac-4)", () => {
  it("under a legal hold a move is refused and not offered; a copy works", async () => {
    const { w, id } = await start();
    await setHold(w.team, w.admin.id, true);
    try {
      const told = await preview(w.dave, id, { paths: ["keep.md"] });
      expect(told.json).toMatchObject({ may_move: false });
      const moved = await add(w.dave, id, { paths: ["keep.md"], mode: "move" });
      expect(code(moved)).toEqual([409, "legal_hold"]);
      expect(words(moved)).toContain("Copy them instead");
      expect(await filesOf(w.dave, id)).not.toHaveProperty("keep.md");
      expect((await add(w.dave, id, { paths: ["keep.md"] })).status).toBe(200);
      // Also when nothing would have to be saved.
      const same = await add(w.dave, id, { paths: ["keep.md"], mode: "move" });
      expect(code(same)).toEqual([409, "legal_hold"]);
      expect(await myFiles(w, w.daveId)).toEqual(MINE);
    } finally {
      await setHold(w.team, w.admin.id, false);
    }
  });

  it("a hold placed while the files are copied stops the move", async () => {
    const { w, id, before } = await start();
    duringCopy(() => setHold(w.team, w.admin.id, true));
    const res = await add(w.dave, id, { paths: ["keep.md"], mode: "move" });
    await setHold(w.team, w.admin.id, false);
    expect(code(res)).toEqual([409, "legal_hold"]);
    expect([await filesOf(w.dave, id), await myFiles(w, w.daveId)]).toEqual([before, MINE]);
  });

  it("an edit made meanwhile goes along; the newest edits of the sandbox are asked for first", async () => {
    const { w, id } = await start();
    const token = auth.issue({ sandboxId: randomUUID(), teamId: w.team, userId: w.daveId });
    const wire = fx.replica(0).deps.sandboxWire;
    vi.spyOn(wire, "syncWorkspace").mockImplementation(async (owner) => {
      expect(owner).toEqual({ teamId: w.team, userId: w.daveId });
      await push(token, "private/docs/late.md", "L");
      return "synced";
    });
    duringCopy(async () => {
      expect((await save(w.dave, "private/docs/a.md", sha("A"), "A2")).status).toBe(200);
    });
    const res = await add(w.dave, id, { paths: ["private/docs"], mode: "move" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await filesOf(w.dave, id)).toMatchObject({
      "docs/a.md": sha("A2"),
      "docs/late.md": sha("L"),
    });
    expect(Object.keys(await myFiles(w, w.daveId))).toEqual(["keep.md", "private/plan.md"]);
  });

  it("files the member was not told of never go along, new contents do", async () => {
    const { w, id, before } = await start();
    const body = { paths: ["private/docs"], mode: "move" };
    const files_sha256 = await told(w.dave, id, body);
    await upload(w.dave, "private/docs/.env", "S");
    const late = await add(w.dave, id, { ...body, files_sha256 });
    expect(code(late)).toEqual([409, "files_changed"]);
    // Also one that arrives while the files are copied: the version names each of its files.
    const now = await told(w.dave, id, body);
    duringCopy(() => upload(w.dave, "private/docs/late.env", "L"));
    expect(await filesOf(w.dave, id)).toEqual(before);
    const res = await add(w.dave, id, { ...body, files_sha256: now });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await filesOf(w.dave, id)).not.toHaveProperty("docs/late.env");
    expect(await myFiles(w, w.daveId)).toHaveProperty("private/docs/late.env");
    expect((await w.dave.post(base(id), body)).status).toBe(400);
  });

  it("a failed copy, or a Workspace without room, changes nothing; a move needs no room", async () => {
    const { w, id, before } = await start();
    const room = (bytes: number) =>
      fx.admin.query(
        `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (team_id) DO UPDATE SET max_bytes = $2`,
        [w.team, bytes, w.admin.id],
      );
    await room(1);
    const full = await add(w.dave, id, { paths: ["keep.md"] });
    expect([full.status, full.json]).toMatchObject([507, { limit: "bytes" }]);
    expect((await add(w.dave, id, { paths: ["keep.md"], mode: "move" })).status).toBe(200);
    await room(1_000_000);
    vi.spyOn(objects, "put").mockRejectedValue(new Error("down"));
    const down = await add(w.dave, id, { paths: ["private/docs"], mode: "move" });
    expect(down.status).toBe(503);
    vi.restoreAllMocks();
    expect(await filesOf(w.dave, id)).toEqual({ ...before, "keep.md": sha("K") });
    const { "keep.md": _k, ...left } = MINE;
    expect(await myFiles(w, w.daveId)).toEqual(left);
  });
});

describe("who and what is refused (ac-6)", () => {
  it("a reader, another Workspace, an archived folder, a right lost meanwhile", async () => {
    const { w, id, before } = await start();
    await upload(w.as.carol, "c.md", "C");
    for (const call of [add, preview]) {
      expect(code(await call(w.as.carol, id, { paths: ["c.md"] }))).toEqual([403, "forbidden"]);
    }
    const other = await folderWorld();
    expect((await add(other.dave, id, { paths: ["keep.md"] })).status).toBe(404);
    // Only the caller's own files.
    expect(code(await add(w.as.alice, id, { paths: ["keep.md"] }))).toEqual([
      404,
      "source_missing",
    ]);

    duringCopy(() => setRole(w.team, w.daveId, "member"));
    const lost = await add(w.dave, id, { paths: ["keep.md"], mode: "move" });
    expect(code(lost)).toEqual([403, "forbidden"]);
    await setRole(w.team, w.daveId, "contributor");
    const archive = (archived: boolean) =>
      w.as.alice.request("PATCH", `/v1/projects/${id}`, { archived });
    expect((await archive(true)).status).toBe(200);
    expect(code(await add(w.dave, id, { paths: ["keep.md"] }))).toEqual([409, "archived"]);
    expect((await archive(false)).status).toBe(200);
    expect([await filesOf(w.dave, id), await myFiles(w, w.daveId)]).toEqual([before, MINE]);
  });

  it("a conflict copy, a file in the way, a folder that is gone, a bad name, too many files", async () => {
    const { w, id, before } = await start();
    const copyOf = "private/docs/a.conflict-20260101T000000Z.md";
    await upload(w.dave, copyOf, "C");
    const conflict = await preview(w.dave, id, { paths: ["private/docs"] });
    expect(conflict.status).toBe(422);
    expect(words(conflict)).toContain(copyOf);
    const gone = await add(w.dave, id, { paths: ["keep.md"], folder: "old" });
    expect(code(gone)).toEqual([409, "folder_gone"]);
    await upload(w.dave, "plan.md/x.md", "X");
    const clash = await preview(w.dave, id, { paths: ["plan.md"] });
    expect(code(clash)).toEqual([409, "path_clash"]);
    for (const name of ["a/b.md", "..", ""]) {
      const bad = { paths: ["private/plan.md"], choices: [{ source: "private/plan.md", name }] };
      expect((await add(w.dave, id, bad)).status, name).toBe(400);
    }
    await fx.admin.query(
      `INSERT INTO workspace_files
       SELECT (jsonb_populate_record(f, jsonb_build_object('path', 'many/f' || g || '.md'))).*
         FROM workspace_files f, generate_series(1, 1001) g
        WHERE f.team_id = $1 AND f.user_id = $2 AND f.path = 'keep.md'`,
      [w.team, w.daveId],
    );
    const many = await preview(w.dave, id, { paths: ["many"] });
    expect([many.status, words(many)]).toEqual([422, "At most 1,000 files can be added at once."]);
    await fx.admin.query(
      `DELETE FROM workspace_files WHERE team_id = $1 AND path = 'many/f1001.md'`,
      [w.team],
    );
    // 1,000 and the two that are there.
    const full = await preview(w.dave, id, { paths: ["many"] });
    expect(code(full)).toEqual([422, "too_many_files"]);
    expect(await filesOf(w.dave, id)).toEqual(before);
  });

  it("both previews share one limit, which doesn't stop the save", async () => {
    const { w, id } = await start();
    const files_sha256 = await told(w.dave, id, { paths: ["keep.md"] });
    await fillLimit(fx.admin, OPERATION_LIMITS.sharePreview, w.daveId);
    const limited = [
      await preview(w.dave, id, { paths: ["keep.md"] }),
      await w.dave.get("/v1/projects/from-folder/preview?path=private&kind=folder"),
    ];
    expect(limited.map(code)).toEqual([429, 429].map((s) => [s, "rate_limited"]));
    expect((await add(w.dave, id, { paths: ["keep.md"], files_sha256 })).status).toBe(200);
  });

  it("names hidden files before they are shared", async () => {
    const { w, id } = await start();
    await upload(w.dave, "private/docs/.env", "S");
    await upload(w.dave, "private/docs/.git/config", "S");
    const told = await preview(w.dave, id, { paths: ["private/docs"] });
    expect(told.json).toMatchObject({
      files: 4,
      hidden: ["docs/.env", "docs/.git/"],
      hidden_count: 2,
    });
  });
});
