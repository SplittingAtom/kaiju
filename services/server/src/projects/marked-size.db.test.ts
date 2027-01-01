import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import pg from "pg";
import { markedFolderFullErrorSchema, type ProjectSaveChange } from "@kaiju/protocol";
import type { TestBrowser } from "../testing/browser.js";
import {
  fx,
  multipart,
  objects,
  seqs,
  sha,
  silent,
  workspaceUpload,
} from "../testing/project-commits-fixture.js";
import {
  filesOf,
  folderWorld,
  put,
  saveAll,
  staged,
  waitingFor,
  type FolderWorld,
} from "../testing/direct-save-fixture.js";
import { saveDirectly } from "./save.js";

/**
 * KOBE-1208: no write takes the folders marked Attach to new conversations past their limit
 * together. The limit here is 100 bytes: the marked folders are `folder` and `other`.
 */
const LIMIT = 100;
const mounts = () => fx.replica(0).deps.projectMounts as { markedFoldersMaxBytes: number };
const SITE_LIMIT = 2 * 1024 ** 3;
const limit = (bytes: number) => (mounts().markedFoldersMaxBytes = bytes);
afterEach(() => limit(SITE_LIMIT));

const text = (n: number, c = "x") => c.repeat(n);
const mark = async (b: TestBrowser, id: string) => {
  const res = await b.request("PUT", `/v1/projects/${id}/attach-to-new`, {});
  return res;
};
const unmark = (b: TestBrowser, id: string) =>
  b.request("DELETE", `/v1/projects/${id}/attach-to-new`);

interface Marked extends FolderWorld {
  readonly other: { readonly id: string };
}

/** `folder` holds 40 bytes now and held a 60 byte file at version 1; `other` holds 50. */
async function marked(): Promise<Marked> {
  const w = await folderWorld();
  const a = w.folder.id;
  const made = await w.as.alice.post("/v1/projects", { name: "Other", kind: "folder" });
  const other = made.json as { id: string };
  for (const [id, path, n] of [
    [a, "old.md", 60],
    [a, "a.md", 40],
    [other.id, "b.md", 50],
  ] as const) {
    const res = await put(w.as.alice, id, path, text(n));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }
  const gone = await saveAll(w.as.alice, a, [
    { op: "delete", path: "old.md", base_sha256: sha(text(60)) },
  ]);
  expect(gone.status).toBe(200);
  for (const id of [a, other.id]) expect((await mark(w.as.alice, id)).status).toBe(200);
  limit(LIMIT);
  return { ...w, other };
}

const refused = (res: { status: number; json: unknown }) => {
  expect(res.status, JSON.stringify(res.json)).toBe(409);
  const error = markedFolderFullErrorSchema.parse(res.json);
  expect(error.limit_bytes).toBe(LIMIT);
  expect(error.message).toContain("marked Attach to new conversations");
  expect(error.message).toContain("100 bytes");
};

describe("a write that takes the marked folders past their limit (KOBE-1208)", () => {
  it("is refused on every path that adds bytes, and nothing changes", async () => {
    const w = await marked();
    const id = w.folder.id;
    const before = await filesOf(w.as.alice, id);
    const versions = await seqs(id);
    expect((await workspaceUpload(w.as.alice, "", "mine.md", text(20))).status).toBe(201);
    const form = multipart("up.md", text(20));
    refused(await put(w.as.alice, id, "a.md", text(60), text(40)));
    refused(
      await w.as.alice.request("POST", `/v1/projects/${id}/files`, form.body, {
        "content-length": String(form.bytes.length),
      }),
    );
    refused(
      await w.as.alice.post(`/v1/projects/${id}/files/import`, {
        source: { kind: "workspace_file", path: "mine.md" },
      }),
    );
    refused(await w.as.alice.post(`/v1/projects/${id}/commits/1/restore`, { path: "old.md" }));
    refused(await w.as.alice.post(`/v1/projects/${id}/commits/1/revert`, {}));
    expect(await filesOf(w.as.alice, id)).toEqual(before);
    expect(await seqs(id)).toEqual(versions);

    // Without the mark there is no such limit.
    expect((await unmark(w.as.alice, id)).status).toBe(200);
    const back = await w.as.alice.post(`/v1/projects/${id}/commits/1/revert`, {});
    expect(back.status, JSON.stringify(back.json)).toBe(200);
  });

  /** No conversation is inside a folder today, so this one is put there (KOBE-1212 adds the way). */
  it("nor does an accepted proposal", async () => {
    const w = await marked();
    const id = w.folder.id;
    const made = await w.as.alice.post("/v1/threads", { project_id: w.project.id });
    const threadId = made.json.thread_id as string;
    await fx.admin.query(`UPDATE threads SET project_id = $1 WHERE id = $2`, [id, threadId]);
    const { rows: run } = await fx.admin.query<{ id: string }>(
      `INSERT INTO runs (team_id, thread_id, trigger, status, started_at)
       VALUES ($1, $2, 'user', 'running', now()) RETURNING id`,
      [w.team, threadId],
    );
    const runId = run[0]?.id as string;
    const proposalId = randomUUID();
    await fx.admin.query(
      `INSERT INTO run_events (team_id, run_id, type, payload)
       VALUES ($1, $2, 'file.edit_proposed', $3)`,
      [
        w.team,
        runId,
        {
          tool_call_id: "call_1",
          proposal_id: proposalId,
          path: `projects/${w.folder.slug}/new.md`,
          project_id: id,
          base_commit_seq: 3,
          content: text(20),
          summary: "New",
        },
      ],
    );
    const accept = () =>
      w.as.alice.post(`/v1/projects/${id}/commits/from-proposal`, {
        thread_id: threadId,
        proposal_id: proposalId,
      });
    refused(await accept());
    await unmark(w.as.alice, id);
    const done = await accept();
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  });

  it("a refused save keeps its uploads, and says so to a caller that is no route", async () => {
    const w = await marked();
    const id = w.folder.id;
    const content = await staged(w.as.alice, id, "new.md", text(20));
    const changes: ProjectSaveChange[] = [
      { op: "put", path: "new.md", base_sha256: null, content },
    ];
    const waiting = () => [...objects.objects.keys()].filter((k) => k.includes(content.upload_id));
    expect(waiting()).toHaveLength(1);
    const { deps } = fx.replica(0);
    const result = await saveDirectly(
      {
        db: fx.db,
        blobs: deps.blobs,
        mounts: deps.projectMounts,
        limits: { quotaDefaultBytes: 1e9, maxObjectsDefault: 1e6, maxFileBytes: 1e6 },
        log: silent,
      },
      { owner: { teamId: w.team, userId: w.people.alice.id }, projectId: id, changes },
    );
    expect(result).toEqual({
      status: "refused",
      error: "marked_folder_full",
      limitBytes: LIMIT,
    });
    refused(await saveAll(w.as.alice, id, changes));
    expect(waiting()).toHaveLength(1);
    await unmark(w.as.alice, w.other.id);
    const saved = await saveAll(w.as.alice, id, changes);
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  });

  it("but never one that leaves the folder as large or smaller", async () => {
    const w = await marked();
    const id = w.folder.id;
    limit(10); // already far past it
    const ok = async (res: Promise<{ status: number; json: unknown }>) => {
      const { status, json } = await res;
      expect(status, JSON.stringify(json)).toBe(200);
    };
    await ok(put(w.as.alice, id, "a.md", text(40, "y"), text(40)));
    await ok(put(w.as.alice, id, "a.md", text(30), text(40, "y")));
    await ok(
      saveAll(w.as.alice, id, [
        { op: "move", path: "a.md", base_sha256: sha(text(30)), to: "c.md" },
      ]),
    );
    expect((await put(w.as.alice, id, "c.md", text(31), text(30))).status).toBe(409);
    await ok(saveAll(w.as.alice, id, [{ op: "delete", path: "c.md", base_sha256: sha(text(30)) }]));
  });

  /** Both writes wait for the same lock, past their early checks; then they go on. */
  const together = <T>(w: Marked, writes: readonly (() => Promise<T>)[]) =>
    behind(`kaiju.marked-folder-bytes:${w.team}`, writes);

  /** Holds the advisory lock while the writes queue up in this order, then lets them go on. */
  async function behind<T>(key: string, writes: readonly (() => Promise<T>)[]): Promise<T[]> {
    const lock = new pg.Client({ connectionString: fx.database.adminUrl });
    await lock.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [key]);
      const running: Promise<T>[] = [];
      for (const write of writes) {
        running.push(write());
        await waitingFor(running.length);
      }
      await lock.query("COMMIT");
      return await Promise.all(running);
    } finally {
      await lock.end();
    }
  }

  it("two folders growing at once: only as much as there is room for", async () => {
    const w = await marked(); // 90 of 100
    const done = await together(w, [
      () => put(w.as.alice, w.folder.id, "1.md", text(8)),
      () => put(w.as.alice, w.other.id, "2.md", text(8)),
    ]);
    expect(done.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("one folder growing while another is marked: the same", async () => {
    const w = await marked();
    const made = await w.as.alice.post("/v1/projects", { name: "Third", kind: "folder" });
    const third = made.json as { id: string };
    await put(w.as.alice, third.id, "3.md", text(8));
    const done = await together(w, [
      () => put(w.as.alice, w.folder.id, "1.md", text(8)),
      () => mark(w.as.alice, third.id),
    ]);
    expect(done.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  const upload = (w: Marked, id: string, name: string, content: string) => {
    const form = multipart(name, content);
    return w.as.alice.request("POST", `/v1/projects/${id}/files`, form.body, {
      "content-length": String(form.bytes.length),
    });
  };

  it("an upload and a save or a mark never wait for each other (lock order)", async () => {
    const w = await marked();
    limit(SITE_LIMIT);
    const made = await w.as.alice.post("/v1/projects", { name: "Third", kind: "folder" });
    const third = (made.json as { id: string }).id;
    // Both are stopped at the audit log's lock. Whoever has it next must not need what the other holds.
    const audit = "kobe.audit_log";
    const first = await behind(audit, [
      () => upload(w, w.folder.id, "1.md", "a"),
      () => put(w.as.alice, w.other.id, "2.md", "b"),
    ]);
    expect(first.map((r) => r.status)).toEqual([201, 200]);
    const second = await behind(audit, [
      () => upload(w, w.folder.id, "3.md", "c"),
      () => mark(w.as.alice, third),
    ]);
    expect(second.map((r) => r.status)).toEqual([201, 200]);
  }, 20_000);

  it("uploads, saves, removals and marks in several marked folders at once all succeed", async () => {
    const w = await marked();
    limit(SITE_LIMIT);
    const ids = [w.folder.id, w.other.id];
    for (const name of ["Third", "Fourth", "Fifth"]) {
      const made = await w.as.alice.post("/v1/projects", { name, kind: "folder" });
      ids.push((made.json as { id: string }).id);
    }
    const [a, b, c, d, e] = ids as [string, string, string, string, string];
    for (const id of [c, d]) expect((await mark(w.as.alice, id)).status).toBe(200);
    for (let i = 0; i < 20; i++) {
      const gone = await upload(w, a, `gone${i}.md`, "x");
      const done = await Promise.all([
        upload(w, a, `a${i}.md`, "a"),
        put(w.as.alice, b, `b${i}.md`, "b"),
        upload(w, c, `c${i}.md`, "c"),
        put(w.as.alice, d, `d${i}.md`, "d"),
        i % 2 === 0 ? mark(w.as.alice, e) : unmark(w.as.alice, e),
        w.as.alice.request("DELETE", `/v1/projects/${a}/files/${(gone.json as { id: string }).id}`),
      ]);
      expect(
        done.map((r) => r.status),
        `round ${i}`,
      ).toEqual([201, 200, 201, 200, 200, 204]);
    }
  }, 60_000);
});
