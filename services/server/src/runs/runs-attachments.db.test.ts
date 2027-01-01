import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { UPLOAD_ATTACHMENT_ROOT } from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import { storageUsed } from "../uploads/quota.js";
import type { Person } from "../testing/event-stream-fixture.js";
import { RawBody } from "../testing/browser.js";
import { appIdOf } from "../apps/app-id.js";
import { registerConnector } from "../testing/mcp-fixtures.js";
import { againstStorageLast } from "../testing/storage-lock-order.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { RunFixture } from "../testing/run-fixture.js";
import { blobRecorder } from "../retention/job.js";
import { deleteReleasedBlobs, purgeThreads } from "../retention/index.js";
import { createAttachmentStager } from "../uploads/attach.js";
import type { UploadSettings } from "../uploads/settings.js";
import { workspaceBlobKey } from "../workspace-sync/keys.js";
import { createWorkspaceSync } from "../workspace-sync/service.js";
import { logger } from "../logger.js";

/**
 * KOBE-144: message submit with file_ids: validation, copy into the thread's tree and the
 * workspace, the manifest write the sandbox pulls, `run.start.attachments`, retention.
 */
const f = new RunFixture();
const objects = new MemoryObjects();
const PREFIX = "kaiju/";
const blobs = { objects, prefix: PREFIX };
const settings: UploadSettings = {
  maxFileBytes: 1000,
  maxMessageBytes: 100,
  defaultQuotaBytes: 1_000_000,
  orphanHours: 24,
};

beforeAll(async () => {
  await f.setup({ blobs });
  for (let i = 0; i < f.fx.replicas.length; i += 1) {
    const sync = createWorkspaceSync({
      db: f.fx.db,
      objects,
      prefix: PREFIX,
      limits: { maxFileBytes: 1000, maxWorkspaceBytes: 100_000, maxFiles: 100 },
      log: logger,
    });
    f.fx.replica(i).deps.runWorkspace.use({
      attachments: createAttachmentStager({ db: f.fx.db, sync, settings }),
    });
  }
});
afterAll(() => f.teardown());

async function upload(
  p: Person,
  text: string | Uint8Array<ArrayBuffer>,
  name = "notes.txt",
  type = "text/plain",
): Promise<string> {
  const form = new FormData();
  form.append("file", new File([text], name, { type }));
  const req = new Request("http://x.test/", { method: "POST", body: form });
  const body = new RawBody(
    new Uint8Array(await req.arrayBuffer()),
    req.headers.get("content-type") ?? "",
  );
  const res = await p.browser.post("/v1/uploads", body);
  expect(res.status, res.text).toBe(201);
  return res.json.file_id as string;
}

const fileRow = async (team: string, id: string) =>
  (
    await f.fx.admin.query(
      `SELECT thread_id, run_id, blob_ref FROM files WHERE team_id = $1 AND id = $2`,
      [team, id],
    )
  ).rows[0];

const manifest = async (team: string, user: string) =>
  (
    await f.fx.admin.query<{ path: string; blob_key: string; deleted: boolean }>(
      `SELECT path, blob_key, deleted FROM workspace_files WHERE team_id = $1 AND user_id = $2 ORDER BY path`,
      [team, user],
    )
  ).rows;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** Site catalog + the team's default model, with or without image input (KOBE-191). */
async function defaultModel(team: string, ownerId: string, modalities: string[]) {
  const alias = `m-${randomUUID().slice(0, 8)}`;
  const admin = f.fx.admin;
  await admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed', $1) ON CONFLICT (id) DO NOTHING`,
    [ownerId],
  );
  await admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, input_modalities, created_by)
     VALUES ($1, 'openai', 'gpt-fake', $2, $3)`,
    [alias, modalities, ownerId],
  );
  await admin.query(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, $2, true, $3)`,
    [team, alias, ownerId],
  );
}

describe("native media (KOBE-191)", () => {
  const send = async (modalities: string[]) => {
    const w = await f.world();
    await defaultModel(w.team, w.owner.id, modalities);
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const files = [
      await upload(w.owner, PNG, "a.png", "image/png"),
      await upload(w.owner, JPEG, "b.jpg", "image/jpeg"),
      await upload(w.owner, "%PDF-1.7 x", "c.pdf", "application/pdf"),
      await upload(w.owner, "plain", "d.txt"),
    ];
    const res = await f.send(w.owner, threadId, "see", 0, { file_ids: files });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const start = await ws.started(res.json.run_id as string);
    return Object.fromEntries((start.attachments ?? []).map((a) => [a.name, a.native_media]));
  };

  it("marks images for a model that accepts them; PDFs and other files never", async () => {
    expect(await send(["text", "image"])).toEqual({
      "a.png": "image",
      "b.jpg": "image",
      "c.pdf": undefined,
      "d.txt": undefined,
    });
  });

  it("marks nothing for a text-only model", async () => {
    const marks = Object.values(await send(["text"]));
    expect(marks.every((m) => m === undefined)).toBe(true);
  });
});

describe("the run model's image input (KOBE-1144)", () => {
  const configOf = async (modalities: string[]) => {
    const w = await f.world();
    await defaultModel(w.team, w.owner.id, modalities);
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const res = await f.send(w.owner, threadId, "hi", 0);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await ws.started(res.json.run_id as string)).config;
  };

  it("tells the sandbox the catalog's answer: images for a vision model", async () => {
    expect((await configOf(["text", "image"]))?.model_accepts_images).toBe(true);
  });

  it("and text only for a model the catalog lists as text-only", async () => {
    expect((await configOf(["text"]))?.model_accepts_images).toBe(false);
  });
});

describe("message with file_ids", () => {
  it("counts an attached upload once toward the team quota (KOBE-190)", async () => {
    const w = await f.world();
    const used = () => withTeam(f.fx.db, w.team, (tx) => storageUsed(tx, w.team));
    const threadId = await f.thread(w.owner);
    const before = await used();
    const text = "a,b\n1,2\n";
    const id = await upload(w.owner, text);
    expect(await used()).toBe(before + text.length);
    const res = await f.send(w.owner, threadId, "look", 0, { file_ids: [id] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    // The files row is attached now; the workspace copy is what counts, so still +X, not +2X.
    expect(await used()).toBe(before + text.length);
  });

  it("takes the storage lock last: after the workspace and the audit log (KOBE-1219)", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const send = async (text: string, held?: string) => {
      const id = await upload(w.owner, text);
      const res = await againstStorageLast(
        f.fx.database.adminUrl,
        w.team,
        () => f.send(w.owner, threadId, "look", 0, { file_ids: [id] }),
        held,
      );
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      return res.json.run_id as string;
    };
    // An app card that waited too long is dropped, audited, in the transaction of the send.
    const connector = await registerConnector(f.fx.admin, { tools: [] });
    await f.fx.admin.query(
      `INSERT INTO thread_app_results
         (team_id, id, thread_id, entry_id, connector_id, tool, template_uri, template_sha256,
          app_id, input, storage, bytes, opened_by, card_text, queued_at)
       VALUES ($1, $2, $3, 'late', $4, 'open', 'ui://c/x', $5, $6, '{}', 'too_large', 0, $7, 'x',
               now() - interval '11 minutes')`,
      [
        w.team,
        randomUUID(),
        threadId,
        connector.id,
        "e".repeat(64),
        appIdOf(connector.id, "ui://c/x"),
        w.owner.id,
      ],
    );
    await send("one");
    const { rows } = await f.fx.admin.query(
      `SELECT 1 FROM audit_log WHERE team_id = $1 AND action = 'mcp.app_card_dropped'`,
      [w.team],
    );
    expect(rows).toHaveLength(1);
    await send(
      "two",
      `SELECT 1 FROM workspace_sync WHERE team_id = '${w.team}' AND user_id = '${w.owner.id}' FOR UPDATE`,
    );
  }, 20_000);

  it("refuses over the team's quota: no run, the upload can be sent again", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const id = await upload(w.owner, "12345678");
    const quota = (bytes: number) =>
      f.fx.admin.query(
        `INSERT INTO team_storage_quotas (team_id, max_bytes, updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (team_id) DO UPDATE SET max_bytes = $2`,
        [w.team, bytes, w.owner.id],
      );
    await quota(7);
    const over = await f.send(w.owner, threadId, "look", 0, { file_ids: [id] });
    expect(over.json.code).toBe("quota_exceeded");
    expect(await fileRow(w.team, id)).toMatchObject({ thread_id: null, run_id: null });
    expect(await manifest(w.team, w.owner.id)).toEqual([]);
    const { rows } = await f.fx.admin.query(`SELECT 1 FROM runs WHERE thread_id = $1`, [threadId]);
    expect(rows).toEqual([]);
    await quota(8);
    expect((await f.send(w.owner, threadId, "look", 0, { file_ids: [id] })).status).toBe(201);
  });

  it("syncs the upload into the workspace, moves it into the thread tree and sends the attachment", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const id = await upload(w.owner, "a,b\n1,2\n", "sales.csv");
    const userKey = `${PREFIX}teams/${w.team}/users/${w.owner.id}/uploads/${id}`;
    expect(objects.objects.has(userKey)).toBe(true);

    const res = await f.send(w.owner, threadId, "look at this", 0, { file_ids: [id] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const start = await ws.started(res.json.run_id as string);
    expect(start.attachments).toEqual([
      {
        path: `${UPLOAD_ATTACHMENT_ROOT}/${threadId}/sales.csv`,
        mime_type: "text/plain",
        name: "sales.csv",
        size_bytes: 8,
      },
    ]);

    const sha = createHash("sha256").update("a,b\n1,2\n").digest("hex");
    const rows = await manifest(w.team, w.owner.id);
    expect(rows).toEqual([
      {
        path: `uploads/${threadId}/sales.csv`,
        blob_key: workspaceBlobKey(PREFIX, { teamId: w.team, userId: w.owner.id }, sha),
        deleted: false,
      },
    ]);
    expect(objects.objects.get(must(rows[0]).blob_key)?.toString()).toBe("a,b\n1,2\n");

    // Attached to the thread and run, object moved into the thread's own tree, old one gone.
    const threadKey = `${PREFIX}teams/${w.team}/threads/${threadId}/uploads/${id}`;
    expect(await fileRow(w.team, id)).toMatchObject({
      thread_id: threadId,
      run_id: res.json.run_id,
      blob_ref: threadKey,
    });
    expect(objects.objects.has(threadKey)).toBe(true);
    expect(objects.objects.has(userKey)).toBe(false);
    const pending = await f.fx.admin.query(
      `SELECT 1 FROM retention_blob_deletions WHERE team_id = $1`,
      [w.team],
    );
    expect(pending.rows).toHaveLength(0);
    // KOBE-610: the message wrote the file into the workspace, so its thread links it (write).
    const links = await f.fx.admin.query(
      `SELECT owner_user_id, path, access, deleted_at FROM thread_file_links
        WHERE team_id = $1 AND thread_id = $2`,
      [w.team, threadId],
    );
    expect(links.rows).toEqual([
      {
        owner_user_id: w.owner.id,
        path: `uploads/${threadId}/sales.csv`,
        access: "write",
        deleted_at: null,
      },
    ]);
  });

  it("numbers repeated names and gives a queued run its files when it starts", async () => {
    const w = await f.world();
    const ws = await f.connect(w);
    const threadId = await f.thread(w.owner);
    const first = await f.message(w.owner, threadId, "go");
    const a = await upload(w.owner, "one");
    const b = await upload(w.owner, "two");
    const queued = await f.send(w.owner, threadId, "later", 0, { file_ids: [a, b] });
    expect(queued.json.queued).toBe(true);
    const start1 = await ws.started(first);
    ws.reply(start1, "done");
    await f.until(w.team, first, "completed");
    const start2 = await ws.started(queued.json.run_id as string);
    expect(start2.attachments?.map((x) => x.path)).toEqual([
      `${UPLOAD_ATTACHMENT_ROOT}/${threadId}/notes.txt`,
      `${UPLOAD_ATTACHMENT_ROOT}/${threadId}/notes-2.txt`,
    ]);
    expect((await manifest(w.team, w.owner.id)).map((r) => r.path)).toEqual([
      `uploads/${threadId}/notes-2.txt`,
      `uploads/${threadId}/notes.txt`,
    ]);
  });

  it("refuses unknown, foreign, other-thread and reused files, leaving nothing attached", async () => {
    const w = await f.world(1);
    const other = must(w.others[0]);
    await f.fx.activate(other, w.team);
    const threadId = await f.thread(w.owner);
    const otherThread = await f.thread(w.owner);
    const mine = await upload(w.owner, "mine");
    const theirs = await upload(other, "theirs");
    const bound = await upload(w.owner, "bound");
    await f.fx.admin.query(`UPDATE files SET thread_id = $3 WHERE team_id = $1 AND id = $2`, [
      w.team,
      bound,
      otherThread,
    ]);

    for (const ids of [[randomUUID()], [theirs], [bound], [mine, theirs]]) {
      const res = await f.send(w.owner, threadId, "x", 0, { file_ids: ids });
      expect(res.status, JSON.stringify(ids)).toBe(404);
      expect(res.json.code).toBe("file_not_found");
    }
    expect((await fileRow(w.team, mine))?.run_id).toBeNull();
    expect(await f.fx.admin.query(`SELECT 1 FROM runs WHERE team_id = $1`, [w.team])).toMatchObject(
      { rows: [] },
    );

    const ok = await f.send(w.owner, threadId, "x", 0, { file_ids: [mine] });
    expect(ok.status).toBe(201);
    const again = await f.send(w.owner, threadId, "y", 0, { file_ids: [mine] });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe("file_in_use");
  });

  it("enforces the per-message total", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const a = await upload(w.owner, "x".repeat(60));
    const b = await upload(w.owner, "y".repeat(60));
    const res = await f.send(w.owner, threadId, "x", 0, { file_ids: [a, b] });
    expect(res.status).toBe(413);
    expect(res.json.code).toBe("message_too_large");
    expect(objects.keys(`${PREFIX}teams/${w.team}/threads/`)).toEqual([]);
  });

  it("deletes the attached object with the thread", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const id = await upload(w.owner, "bye");
    const run = await f.send(w.owner, threadId, "x", 0, { file_ids: [id] });
    expect(run.status).toBe(201);
    const runId = run.json.run_id as string;
    await f.fx.complete(w.team, runId);
    // A purge skips a thread whose row is locked (the server may still be at its run-end work)
    // and leaves it to the next pass, so purge until the thread is gone (KOBE-415).
    await vi.waitFor(
      async () => {
        const outcome = await purgeThreads(
          f.fx.db,
          w.team,
          { kind: "user", userId: w.owner.id },
          async () => {},
        );
        expect(outcome).toMatchObject({ status: "done" });
        const left = await f.fx.admin.query(
          `SELECT 1 FROM threads WHERE team_id = $1 AND id = $2`,
          [w.team, threadId],
        );
        expect(left.rows).toEqual([]);
      },
      { timeout: 10_000, interval: 200 },
    );
    await deleteReleasedBlobs(f.fx.db, w.team, blobs, blobRecorder(w.team), { maxBatches: 5 });
    expect(objects.keys(`${PREFIX}teams/${w.team}/threads/`)).toEqual([]);
    expect(objects.keys(`${PREFIX}teams/${w.team}/users/${w.owner.id}/uploads/`)).toEqual([]);
  });
});

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("missing");
  return v;
}
