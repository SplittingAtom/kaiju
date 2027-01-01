import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import {
  audits,
  auth,
  fx,
  multipart,
  projectUpload,
  push,
  save,
  sha,
  workspaceUpload,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import { saveAll, stage, staged } from "../testing/direct-save-fixture.js";
import { AUDIT_LOCK, againstStorageLast, waitingFor } from "../testing/storage-lock-order.js";

/**
 * KOBE-1219: writes that store something take the audit log's lock before the Workspace's storage
 * lock, as a project save does (`lockMarkedSizes` has the whole order); the other way round the two
 * deadlock. Sharing, sending attachments and app results have their cases in their own suites.
 */

async function folder(w: World): Promise<string> {
  const made = await w.as.alice.post("/v1/projects", { name: "Shared", kind: "folder" });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return (made.json as { id: string }).id;
}

const composer = (w: World, name: string, content: string) => {
  const { body, bytes } = multipart(name, content);
  return w.as.alice.request("POST", "/v1/uploads", body, {
    "content-length": String(bytes.length),
  });
};

const newFolder = (w: World, name: string) =>
  w.as.alice.post("/v1/workspace/files/folder", { name });

const addFile = async (w: World, id: string, path: string, content: string) =>
  saveAll(w.as.alice, id, [
    { op: "put", path, base_sha256: null, content: await staged(w.as.alice, id, path, content) },
  ]);

const ordered = <T>(w: World, write: () => Promise<T>) =>
  againstStorageLast(fx.database.adminUrl, w.team, write);

describe("a project save and a write to My files at once, the order forced (ac-1)", () => {
  it("an upload and a save both succeed", async () => {
    const w = await world();
    const id = await folder(w);
    const content = await staged(w.as.alice, id, "a.md", "a");
    const lock = new pg.Client({ connectionString: fx.database.adminUrl });
    await lock.connect();
    try {
      // Both are stopped at the audit log's lock, the save first in line.
      await lock.query("BEGIN");
      await lock.query(AUDIT_LOCK);
      const saving = saveAll(w.as.alice, id, [
        { op: "put", path: "a.md", base_sha256: null, content },
      ]);
      await waitingFor(lock, 1);
      const uploading = workspaceUpload(w.as.bob, "", "b.md", "b");
      await waitingFor(lock, 2);
      await lock.query("COMMIT");
      expect([(await saving).status, (await uploading).status]).toEqual([200, 201]);
    } finally {
      await lock.end();
    }
  }, 20_000);

  it("an upload, an editor save and an upload to the composer", async () => {
    const w = await world();
    expect((await ordered(w, () => workspaceUpload(w.as.alice, "", "a.md", "a"))).status).toBe(201);
    expect((await ordered(w, () => save(w.as.alice, "a.md", sha("a"), "longer"))).status).toBe(200);
    expect((await ordered(w, () => composer(w, "c.md", "c"))).status).toBe(201);
    expect((await ordered(w, () => newFolder(w, "New"))).status).toBe(201);
  }, 20_000);
});

describe("a write the quota refuses (ac-3)", () => {
  it("answers as before, stores nothing and audits nothing but the refusal", async () => {
    const w = await world();
    expect((await workspaceUpload(w.as.alice, "", "a.md", "12345")).status).toBe(201);
    await fx.admin.query(
      `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, 10, $2)`,
      [w.team, w.admin.id],
    );
    const state = async () =>
      (
        await fx.admin.query(
          `SELECT (SELECT json_agg(f.path || f.rev ORDER BY path) FROM workspace_files f
                    WHERE team_id = $1) AS files,
                  (SELECT json_agg(s.live_bytes) FROM workspace_sync s WHERE team_id = $1) AS bytes,
                  (SELECT count(*) FROM files WHERE team_id = $1) AS uploads,
                  (SELECT json_agg(a.action ORDER BY seq) FROM audit_log a
                    WHERE team_id = $1 AND action <> 'workspace.upload_refused') AS audit`,
          [w.team],
        )
      ).rows[0] as unknown;
    const before = await state();
    const upload = await workspaceUpload(w.as.alice, "", "b.md", "123456");
    expect([upload.status, upload.json]).toEqual([
      507,
      { code: "quota_exceeded", message: "Your workspace has no room for this file." },
    ]);
    const saved = await save(w.as.alice, "a.md", sha("12345"), "12345678901");
    expect([saved.status, saved.json.code]).toEqual([507, "quota_exceeded"]);
    const sent = await composer(w, "c.md", "123456");
    expect([sent.status, sent.json.code]).toEqual([403, "quota_exceeded"]);
    expect(await state()).toEqual(before);
    expect(await audits(w.team, "workspace.upload_refused")).toHaveLength(1);
    // To the last byte: what just fits is taken.
    expect((await workspaceUpload(w.as.alice, "", "b.md", "54321")).status).toBe(201);
  });

  it("uploads that race take only what fits", async () => {
    const w = await world();
    await fx.admin.query(
      `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, 15, $2)`,
      [w.team, w.admin.id],
    );
    const all = await Promise.all([
      workspaceUpload(w.as.alice, "", "a.md", "aaaaaaaaaa"),
      workspaceUpload(w.as.bob, "", "b.md", "bbbbbbbbbb"),
      workspaceUpload(w.as.carol, "", "c.md", "cccccccccc"),
      composer(w, "d.md", "dddddddddd"),
    ]);
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
  });
});

describe("everything at once, no order forced", () => {
  it("uploads, saves, pushes, new folders and stored project files all succeed", async () => {
    const w = await world();
    const ids = [await folder(w), await folder(w)] as const;
    await workspaceUpload(w.as.bob, "", "edit.md", "0");
    const token = auth.issue({
      sandboxId: randomUUID(),
      teamId: w.team,
      userId: w.people.carol.id,
    });
    for (let i = 0; i < 20; i++) {
      const done = await Promise.all([
        workspaceUpload(w.as.alice, "", `a${i}.md`, `a${i}`),
        save(w.as.bob, "edit.md", sha(String(i)), String(i + 1)),
        composer(w, `c${i}.md`, `c${i}`),
        newFolder(w, `n${i}`),
        addFile(w, ids[0], `s${i}.md`, `s${i}`),
        addFile(w, ids[1], `t${i}.md`, `t${i}`),
        stage(w.as.alice, ids[0], "u.md", `u${i}`),
        projectUpload(w.as.alice, w.project.id, `p${i}.md`, `p${i}`).then(() => ({ status: 201 })),
        push(token, `push${i}.md`, `push${i}`).then((r) => ({ status: r?.status })),
      ]);
      expect(
        done.map((r) => r.status),
        `round ${i}`,
      ).toEqual([201, 200, 201, 201, 200, 200, 201, 201, "applied"]);
    }
  }, 60_000);
});
