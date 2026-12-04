import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  FILE_VERSION_KEEP_DAYS_KEY,
  FILE_VERSION_KEEP_VERSIONS_KEY,
  readFileVersionRetention,
  withTeam,
} from "@kaiju/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventStreamFixture, type Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { collectWorkspace, workspaceBlobKey } from "../workspace-sync/index.js";
import type { CollectOptions } from "../workspace-sync/gc.js";
import { purgeDeparted } from "../offboarding/purge.js";
import type { OffboardingContext } from "../offboarding/types.js";
import { deleteBlobBatchInTx } from "./blobs.js";
import { purgeExpiredFileVersions } from "./file-versions.js";

/**
 * Workspace file versions (KOBE-876, HTML iteration HI4/HI5) in the jobs that delete content:
 * workspace collection keeps a blob a version names; the retention sweep keeps per file the newest
 * N versions or those younger than D days (Site settings), never a held member's; offboarding
 * deletes the departed member's versions with the workspace; the retention blob queue keeps a
 * project object a version names.
 */
const fx = new EventStreamFixture();
const silent = { error: () => {}, warn: () => {}, info: () => {} };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const OPTIONS: CollectOptions = {
  prefix: "",
  blobGraceMs: 60_000,
  tombstoneTtlMs: 1000,
  batch: 10,
  budgetMs: 5000,
};

beforeAll(() => fx.setup([{}]));
afterAll(() => fx.teardown());

async function setup() {
  const admin = await fx.person(`fa${randomBytes(2).toString("hex")}`);
  const ann = await fx.person(`fb${randomBytes(2).toString("hex")}`);
  const bob = await fx.person(`fc${randomBytes(2).toString("hex")}`);
  const teamId = await fx.team(`fv-${randomBytes(3).toString("hex")}`, admin, [ann, bob]);
  return { admin, ann, bob, teamId, objects: new MemoryObjects() };
}

/** A blob in the member's workspace, released two days ago (past any grace), object stored. */
async function blob(objects: MemoryObjects, teamId: string, person: Person, content: string) {
  const owner = { teamId, userId: person.id };
  const hash = sha(content);
  await fx.admin.query(
    `INSERT INTO workspace_sync (team_id, user_id, head_rev) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING`,
    [teamId, person.id],
  );
  await fx.admin.query(
    `INSERT INTO workspace_blobs (team_id, user_id, sha256, size, created_at, released_at)
     VALUES ($1, $2, $3, 1, now() - interval '3 days', now() - interval '2 days')`,
    [teamId, person.id, hash],
  );
  const key = workspaceBlobKey("", owner, hash);
  await objects.put(key, Readable.from([Buffer.from("x")]), 1);
  return { hash, key };
}

interface Version {
  readonly path?: string;
  readonly version: number;
  readonly hash: string;
  readonly key?: string;
  readonly ageDays?: number;
}

async function version(teamId: string, userId: string, v: Version): Promise<void> {
  await fx.admin.query(
    `INSERT INTO workspace_file_versions
       (team_id, user_id, path, version, sha256, blob_key, size, origin, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, 'member_save', now() - make_interval(days => $7))`,
    [
      teamId,
      userId,
      v.path ?? "page.html",
      v.version,
      v.hash,
      v.key ?? `teams/${teamId}/users/${userId}/workspace/${v.hash}`,
      v.ageDays ?? 0,
    ],
  );
}

async function versions(teamId: string, userId: string, path = "page.html"): Promise<number[]> {
  const { rows } = await fx.admin.query<{ version: number }>(
    `SELECT version FROM workspace_file_versions
      WHERE team_id = $1 AND user_id = $2 AND path = $3 ORDER BY version`,
    [teamId, userId, path],
  );
  return rows.map((r) => r.version);
}

async function hold(teamId: string, userId: string | null, by: string) {
  await fx.admin.query("SET session_replication_role = replica");
  try {
    await fx.admin.query(
      `INSERT INTO legal_holds (team_id, user_id, reason, status, placed_by, approved_by, approved_at, self_approved)
       VALUES ($1, $2, 'matter', 'active', $3, $3, now(), true)`,
      [teamId, userId, by],
    );
  } finally {
    await fx.admin.query("SET session_replication_role = DEFAULT");
  }
}

describe("workspace collection keeps versioned content (KOBE-876)", () => {
  it("keeps a blob a version names and collects one nothing names", async () => {
    const s = await setup();
    const kept = await blob(s.objects, s.teamId, s.ann, "kept");
    const free = await blob(s.objects, s.teamId, s.ann, "free");
    await version(s.teamId, s.ann.id, { version: 1, hash: kept.hash });
    const r = await collectWorkspace(
      fx.db,
      s.objects,
      { teamId: s.teamId, userId: s.ann.id },
      OPTIONS,
    );
    expect(r.blobs).toBe(1);
    expect(s.objects.objects.has(kept.key)).toBe(true);
    expect(s.objects.objects.has(free.key)).toBe(false);
  });

  it("only the member's own versions count (another member's version of the same content does not)", async () => {
    const s = await setup();
    const a = await blob(s.objects, s.teamId, s.ann, "same");
    await version(s.teamId, s.bob.id, { version: 1, hash: a.hash });
    await collectWorkspace(fx.db, s.objects, { teamId: s.teamId, userId: s.ann.id }, OPTIONS);
    expect(s.objects.objects.has(a.key)).toBe(false);
  });
});

describe("file version retention sweep (KOBE-876, HI5)", () => {
  it("keeps per file the newest N or those younger than D days, whichever keeps more", async () => {
    const s = await setup();
    const h = sha("v");
    // page.html: versions 1-6 are 40 days old, 7-8 are 5 days old.
    for (let v = 1; v <= 8; v++) {
      await version(s.teamId, s.ann.id, { version: v, hash: h, ageDays: v <= 6 ? 40 : 5 });
    }
    // notes.md: three versions, all 100 days old (within the newest N).
    for (let v = 1; v <= 3; v++) {
      await version(s.teamId, s.ann.id, { path: "notes.md", version: v, hash: h, ageDays: 100 });
    }
    // fresh.md: six versions, all a day old (within D days).
    for (let v = 1; v <= 6; v++) {
      await version(s.teamId, s.ann.id, { path: "fresh.md", version: v, hash: h, ageDays: 1 });
    }
    const r = await purgeExpiredFileVersions(fx.db, s.teamId, { keepVersions: 3, keepDays: 30 });
    // page.html newest 3 are 6, 7, 8; 7 and 8 are young anyway: 1-5 go.
    expect(r.rows).toBe(5);
    expect(await versions(s.teamId, s.ann.id)).toEqual([6, 7, 8]);
    expect(await versions(s.teamId, s.ann.id, "notes.md")).toEqual([1, 2, 3]);
    expect(await versions(s.teamId, s.ann.id, "fresh.md")).toEqual([1, 2, 3, 4, 5, 6]);
    const audit = await fx.admin.query<{ target: { rows: number } }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'retention.file_versions_purged'`,
      [s.teamId],
    );
    expect(audit.rows.map((a) => a.target.rows)).toEqual([5]);
  });

  it("goes on in batches", async () => {
    const s = await setup();
    for (let v = 1; v <= 7; v++) {
      await version(s.teamId, s.ann.id, { version: v, hash: sha("b"), ageDays: 60 });
    }
    const r = await purgeExpiredFileVersions(
      fx.db,
      s.teamId,
      { keepVersions: 1, keepDays: 30 },
      { batch: 2 },
    );
    expect(r.rows).toBe(6);
    expect(await versions(s.teamId, s.ann.id)).toEqual([7]);
  });

  it("keeps every version of a held member; a team-wide hold keeps everyone's", async () => {
    const s = await setup();
    for (const p of [s.ann, s.bob]) {
      for (let v = 1; v <= 3; v++) {
        await version(s.teamId, p.id, { version: v, hash: sha("h"), ageDays: 60 });
      }
    }
    await hold(s.teamId, s.ann.id, s.admin.id);
    await purgeExpiredFileVersions(fx.db, s.teamId, { keepVersions: 1, keepDays: 30 });
    expect(await versions(s.teamId, s.ann.id)).toEqual([1, 2, 3]);
    expect(await versions(s.teamId, s.bob.id)).toEqual([3]);

    const t = await setup();
    for (let v = 1; v <= 3; v++) {
      await version(t.teamId, t.bob.id, { version: v, hash: sha("h"), ageDays: 60 });
    }
    await hold(t.teamId, null, t.admin.id);
    expect(
      await purgeExpiredFileVersions(fx.db, t.teamId, { keepVersions: 1, keepDays: 30 }),
    ).toEqual({ rows: 0 });
    expect(await versions(t.teamId, t.bob.id)).toEqual([1, 2, 3]);
  });

  it("restarts the collection grace of content no version names any more", async () => {
    const s = await setup();
    const old = await blob(s.objects, s.teamId, s.ann, "old");
    await version(s.teamId, s.ann.id, { version: 1, hash: old.hash, ageDays: 60 });
    await version(s.teamId, s.ann.id, { version: 2, hash: sha("other"), ageDays: 60 });
    await purgeExpiredFileVersions(fx.db, s.teamId, { keepVersions: 1, keepDays: 30 });
    expect(await versions(s.teamId, s.ann.id)).toEqual([2]);
    // A reader that resolved the version just before still finds the object within the grace.
    await collectWorkspace(fx.db, s.objects, { teamId: s.teamId, userId: s.ann.id }, OPTIONS);
    expect(s.objects.objects.has(old.key)).toBe(true);
    await collectWorkspace(
      fx.db,
      s.objects,
      { teamId: s.teamId, userId: s.ann.id },
      { ...OPTIONS, blobGraceMs: 0 },
    );
    expect(s.objects.objects.has(old.key)).toBe(false);
  });

  it("reads the Site settings, defaulting to 50 versions or 30 days", async () => {
    expect(await readFileVersionRetention(fx.db)).toEqual({ keepVersions: 50, keepDays: 30 });
    await fx.admin.query(
      `INSERT INTO site_settings (key, value) VALUES ($1, '7'), ($2, '90')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [FILE_VERSION_KEEP_VERSIONS_KEY, FILE_VERSION_KEEP_DAYS_KEY],
    );
    try {
      expect(await readFileVersionRetention(fx.db)).toEqual({ keepVersions: 7, keepDays: 90 });
    } finally {
      await fx.admin.query(`DELETE FROM site_settings WHERE key IN ($1, $2)`, [
        FILE_VERSION_KEEP_VERSIONS_KEY,
        FILE_VERSION_KEEP_DAYS_KEY,
      ]);
    }
  });
});

describe("offboarding deletes the departed member's versions (KOBE-876)", () => {
  it("with the workspace; a held member's stay", async () => {
    const s = await setup();
    const ctx: OffboardingContext = {
      db: fx.db,
      provider: () => undefined,
      blobs: { objects: s.objects, prefix: "" },
      log: silent as unknown as OffboardingContext["log"],
    };
    for (const p of [s.ann, s.bob]) {
      await fx.admin.query(
        `INSERT INTO sandboxes (team_id, user_id, sandbox_id, state, retain_until)
         VALUES ($1, $2, gen_random_uuid(), 'destroyed', now() - interval '1 minute')`,
        [s.teamId, p.id],
      );
      const b = await blob(s.objects, s.teamId, p, `off-${p.id}`);
      await version(s.teamId, p.id, { version: 1, hash: b.hash });
    }
    await hold(s.teamId, s.bob.id, s.admin.id);
    expect(await purgeDeparted(ctx, { teamId: s.teamId, userId: s.ann.id })).toBe("deleted");
    expect(await purgeDeparted(ctx, { teamId: s.teamId, userId: s.bob.id })).toBe("held");
    expect(await versions(s.teamId, s.ann.id)).toEqual([]);
    expect(await versions(s.teamId, s.bob.id)).toEqual([1]);
  });
});

async function queued(teamId: string, key: string) {
  const { rows } = await fx.admin.query<{ thread_id: string; due: boolean }>(
    `SELECT thread_id, enqueued_at > now() AS due FROM retention_blob_deletions
      WHERE team_id = $1 AND key = $2`,
    [teamId, key],
  );
  return rows.map((r) => ({ projectId: r.thread_id, later: r.due }));
}

/** Makes queued entries due now and runs one blob deleter batch. */
async function drainQueue(teamId: string, objects: MemoryObjects) {
  await fx.admin.query(
    `UPDATE retention_blob_deletions SET enqueued_at = now() - interval '1 second' WHERE team_id = $1`,
    [teamId],
  );
  return withTeam(fx.db, teamId, (tx) =>
    deleteBlobBatchInTx(tx, teamId, { objects, prefix: "" }, 10, async () => {}),
  );
}

describe("deleting a version frees the project object it named (KOBE-876)", () => {
  it("the retention sweep queues it again; the deleter then frees it", async () => {
    const s = await setup();
    const projectId = randomUUID();
    const key = `teams/${s.teamId}/projects/${projectId}/blobs/${sha("sweep")}`;
    await s.objects.put(key, Readable.from([Buffer.from("x")]), 1);
    await version(s.teamId, s.ann.id, { version: 1, hash: sha("sweep"), key, ageDays: 60 });
    await version(s.teamId, s.ann.id, { version: 2, hash: sha("newer"), ageDays: 60 });
    // The object was released while the version named it: its queue entry was dropped.
    await fx.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
       VALUES ($1, $2, $3, $4)`,
      [s.teamId, key, projectId, s.ann.id],
    );
    expect(await drainQueue(s.teamId, s.objects)).toMatchObject({ blobs: 0, kept: 1 });
    expect(await queued(s.teamId, key)).toEqual([]);

    await purgeExpiredFileVersions(fx.db, s.teamId, { keepVersions: 1, keepDays: 30 });
    expect(await versions(s.teamId, s.ann.id)).toEqual([2]);
    expect(await queued(s.teamId, key)).toEqual([{ projectId, later: true }]); // after the grace
    expect(await drainQueue(s.teamId, s.objects)).toMatchObject({ blobs: 1, kept: 0 });
    expect(s.objects.objects.has(key)).toBe(false);
  });

  it("an object another version still names stays", async () => {
    const s = await setup();
    const projectId = randomUUID();
    const key = `teams/${s.teamId}/projects/${projectId}/blobs/${sha("shared")}`;
    await s.objects.put(key, Readable.from([Buffer.from("x")]), 1);
    await version(s.teamId, s.ann.id, { version: 1, hash: sha("shared"), key, ageDays: 60 });
    await version(s.teamId, s.ann.id, { version: 2, hash: sha("shared"), key, ageDays: 60 });
    await purgeExpiredFileVersions(fx.db, s.teamId, { keepVersions: 1, keepDays: 30 });
    expect(await drainQueue(s.teamId, s.objects)).toMatchObject({ blobs: 0, kept: 1 });
    expect(s.objects.objects.has(key)).toBe(true);
  });

  it("offboarding queues it again with the member's versions", async () => {
    const s = await setup();
    const ctx: OffboardingContext = {
      db: fx.db,
      provider: () => undefined,
      blobs: { objects: s.objects, prefix: "" },
      log: silent as unknown as OffboardingContext["log"],
    };
    await fx.admin.query(
      `INSERT INTO sandboxes (team_id, user_id, sandbox_id, state, retain_until)
       VALUES ($1, $2, gen_random_uuid(), 'destroyed', now() - interval '1 minute')`,
      [s.teamId, s.ann.id],
    );
    const projectId = randomUUID();
    const key = `teams/${s.teamId}/projects/${projectId}/blobs/${sha("off")}`;
    await s.objects.put(key, Readable.from([Buffer.from("x")]), 1);
    await version(s.teamId, s.ann.id, { version: 1, hash: sha("off"), key });
    expect(await purgeDeparted(ctx, { teamId: s.teamId, userId: s.ann.id })).toBe("deleted");
    expect(await queued(s.teamId, key)).toEqual([{ projectId, later: true }]);
    expect(await drainQueue(s.teamId, s.objects)).toMatchObject({ blobs: 1 });
    expect(s.objects.objects.has(key)).toBe(false);
  });
});

describe("retention blob queue keeps a project object a version names (KOBE-876)", () => {
  it("drops the queue entry without deleting the object", async () => {
    const s = await setup();
    const projectId = randomUUID();
    const key = `teams/${s.teamId}/projects/${projectId}/blobs/${sha("p")}`;
    await s.objects.put(key, Readable.from([Buffer.from("x")]), 1);
    await version(s.teamId, s.ann.id, { version: 1, hash: sha("p"), key });
    await fx.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
       VALUES ($1, $2, $3, $4)`,
      [s.teamId, key, projectId, s.ann.id],
    );
    const r = await withTeam(fx.db, s.teamId, (tx) =>
      deleteBlobBatchInTx(tx, s.teamId, { objects: s.objects, prefix: "" }, 10, async () => {}),
    );
    expect(r).toMatchObject({ blobs: 0, kept: 1 });
    expect(s.objects.objects.has(key)).toBe(true);
  });
});
