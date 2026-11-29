import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEAM_TABLES, quoteIdent, withTeam, type KaijuTx } from "@kaiju/db";
import { metrics } from "@kaiju/telemetry";
import type { BlobStore } from "../retention/blobs.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { openHarness, type Harness } from "../testing/harness.js";
import type { DeleteOptions } from "../workspace-sync/object-store.js";
import { runDeletionPass, type DeletionJobDeps } from "./deletion-job.js";
import { objectStorageStep, teamRoots } from "./object-storage.js";
import { parseProgress, type ObjectsProgress } from "./progress.js";

/**
 * KOBE-794 (DW-7, spec delete-workspace §5.8): the object storage step of the deletion job
 * against a real Postgres and one in-memory bucket shared by every Workspace of the site, with a
 * key prefix (KAIJU_S3_PREFIX) and keys outside it.
 */
const PREFIX = "kaiju/";
const hex = (s: string) => createHash("sha256").update(s).digest("hex");

/** Records each delete call's size and whether the legal-hold lock was held during it. */
class RecordingObjects extends MemoryObjects {
  readonly calls: { readonly n: number; readonly locked: boolean }[] = [];
  override async delete(keys: readonly string[], options?: DeleteOptions): Promise<void> {
    const { rows } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND mode = 'ShareLock' AND granted`,
    );
    this.calls.push({ n: keys.length, locked: (rows[0]?.n ?? 0) > 0 });
    return super.delete(keys, options);
  }
}

let h: Harness;
const objects = new RecordingObjects();
const store: BlobStore = { objects, prefix: PREFIX };
let adminId = "";
let live = "";
let liveBefore: Record<string, number> = {};
let liveKeys: string[] = [];
let outside: string[] = [];

type Fixture = (tx: KaijuTx, teamId: string) => Promise<void>;
let fixtures: Readonly<Record<string, Fixture>> = {};

async function probeFixtures(): Promise<Readonly<Record<string, Fixture>>> {
  const path = fileURLToPath(
    new URL("../../../../packages/db/src/testing/probe-fixtures/index.ts", import.meta.url),
  );
  const mod = (await import(path)) as { PROBE_FIXTURES: Readonly<Record<string, Fixture>> };
  return mod.PROBE_FIXTURES;
}

async function asReplica(text: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

async function seed(name: string): Promise<string> {
  const id = randomUUID();
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [
    id,
    `os-${id.slice(0, 8)}`,
    name,
  ]);
  for (const table of TEAM_TABLES) {
    const fixture = fixtures[table];
    if (!fixture) throw new Error(`no probe fixture for ${table}`);
    await withTeam(h.deps.database.db, id, (tx) => fixture(tx, id));
  }
  return id;
}

async function makeDue(id: string): Promise<void> {
  await asReplica(
    `UPDATE teams SET state = 'pending_deletion', deletion_requested_by = $2,
            deletion_requested_at = now() - interval '31 days', deletion_reason = 'probe reason',
            deletion_rule = 'two_admins', deletion_approved_by = $2, deletion_self_approved = true,
            deletion_approved_at = now() - interval '30 days',
            delete_after = now() - interval '1 minute'
      WHERE id = $1`,
    [id, adminId],
  );
}

async function counts(teamId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TEAM_TABLES) {
    const { rows } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${quoteIdent(t)} WHERE team_id = $1`,
      [teamId],
    );
    out[t] = rows[0]?.n ?? 0;
  }
  return out;
}

async function teamRow(id: string) {
  const { rows } = await h.admin.query<{ state: string; deletion_progress: unknown }>(
    `SELECT state, deletion_progress FROM teams WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new Error("no team");
  return { state: row.state, progress: parseProgress(row.deletion_progress) };
}

const put = (key: string): string => {
  objects.objects.set(key, Buffer.from("x"));
  return key;
};

/** The Workspace's objects of every kind the two prefixes hold; returns their keys. */
function teamObjects(teamId: string, uploads: number): string[] {
  const user = randomUUID();
  const keys = [
    `${PREFIX}teams/${teamId}/threads/${randomUUID()}/entries/${hex("e")}`,
    `${PREFIX}teams/${teamId}/memory/${randomUUID()}/1`, // memory_doc_versions (review L3)
    `${PREFIX}teams/${teamId}/projects/${randomUUID()}/files/${randomUUID()}`,
    `${PREFIX}teams/${teamId}/users/${user}/workspace/${hex("w")}`,
    `${PREFIX}teams/${teamId}/skill-evals/${randomUUID()}/bundle-${hex("b")}.zip`,
    ...Array.from({ length: 3 }, (_, i) => `${PREFIX}skills/teams/${teamId}/${hex(`s${i}`)}/a`),
    // Files outside a thread (review L3): not queued, only the sweep removes them.
    ...Array.from(
      { length: uploads },
      () => `${PREFIX}teams/${teamId}/users/${user}/uploads/${randomUUID()}`,
    ),
  ];
  return keys.map(put);
}

/** Test bundles of the team's draft (the probe fixture seeds one per team). */
async function draftBundles(teamId: string, n: number): Promise<string[]> {
  const { rows } = await h.admin.query<{ id: string }>(
    `SELECT id FROM skill_drafts WHERE team_id = $1 LIMIT 1`,
    [teamId],
  );
  const draft = rows[0]?.id;
  if (!draft) throw new Error("no draft");
  return Array.from({ length: n }, (_, i) =>
    put(`${PREFIX}skills/drafts/${teamId}/${draft}/${hex(`d${i}`)}.r1`),
  );
}

const listAll = (teamId: string) => teamRoots(PREFIX, teamId).flatMap((root) => objects.keys(root));

let clock = Date.now();
function deps(
  more: Partial<DeletionJobDeps> = {},
  beforeCommit?: (o: ObjectsProgress) => void,
): DeletionJobDeps & { warnings: string[] } {
  const warnings: string[] = [];
  const log = {
    info: () => undefined,
    warn: (_o: unknown, msg?: string) => void warnings.push(msg ?? ""),
    error: () => undefined,
  };
  return {
    db: h.deps.database.db,
    runs: h.deps.runs,
    hibernator: h.deps.teamHibernator,
    log: log as unknown as DeletionJobDeps["log"],
    now: () => new Date(clock),
    laterSteps: {
      "object-storage": objectStorageStep({
        db: h.deps.database.db,
        blobs: store,
        log: log as unknown as DeletionJobDeps["log"],
        ...(beforeCommit ? { beforeCommit } : {}),
      }),
    },
    warnings,
    ...more,
  };
}

beforeAll(async () => {
  h = await openHarness({ blobs: store });
  adminId = await h.createUser("admin@dw7.test", "admin");
  fixtures = await probeFixtures();
  live = await seed("Live workspace");
  await asReplica(
    `UPDATE runs SET status = 'completed', ended_at = now(), started_at = COALESCE(started_at, now()),
            queue_pos = NULL, stop_mode = NULL, stop_requested_at = NULL
      WHERE team_id = $1 AND ended_at IS NULL`,
    [live],
  );
  liveBefore = await counts(live);
  liveKeys = [...teamObjects(live, 5), ...(await draftBundles(live, 3))];
}, 300_000);

afterAll(async () => {
  // ac-5: the other Workspace of the shared bucket kept its rows and every object.
  expect(await counts(live)).toEqual(liveBefore);
  expect(liveKeys.filter((k) => !objects.objects.has(k))).toEqual([]);
  await h?.close();
});

describe("the object storage step of a Workspace's deletion (KOBE-794)", () => {
  it("drains the queue and empties both prefixes in batches of 100 under the legal-hold lock, leaving every other key (ac-1, ac-3, ac-5)", async () => {
    const going = await seed("Object Falcon");
    await makeDue(going);
    const keys = teamObjects(going, 230);
    // Draft test bundles (a folder spec §2.3 missed), of its draft and of one whose row went
    // before the job (orphaned: review g165 M1).
    const drafts = [
      ...(await draftBundles(going, 120)),
      put(`${PREFIX}skills/drafts/${going}/${randomUUID()}/${hex("orphan")}.r1`),
    ];
    // A queued key in a thread's tree, as steps 3-5 leave them.
    const thread = randomUUID();
    const queued = put(`${PREFIX}teams/${going}/threads/${thread}/uploads/${randomUUID()}`);
    await h.admin.query(
      `INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id)
       VALUES ($1, $2, $3, $4)`,
      [going, queued, thread, adminId],
    );
    // Not listed by the prefixes: no prefix, another prefix, team ids that share the start, the
    // folder name itself, personal skills, draft bundles, another Workspace's skills.
    outside = [
      `teams/${going}/users/x/uploads/a`,
      `other/teams/${going}/a`,
      `${PREFIX}teams/${going}`,
      `${PREFIX}teams/${going}x/a`,
      `${PREFIX}teams/${going.slice(0, 35)}/a`,
      `${PREFIX}skills/teams/${going}-old/a`,
      `${PREFIX}skills/users/${adminId}/${hex("p")}/a`,
      `${PREFIX}skills/drafts/${going}x/${randomUUID()}/${hex("d")}.r1`,
      `${PREFIX}skills/catalog/${hex("c")}`,
    ].map(put);
    objects.calls.length = 0;
    const deletedBefore = await metrics.value("kaiju_workspace_deletion_objects_total", {
      outcome: "deleted",
    });

    const d = deps();
    await runDeletionPass(d);

    const row = await teamRow(going);
    expect(row.state).toBe("deleting");
    expect(row.progress).toMatchObject({ unit: "step:kubernetes", waiting: "kubernetes" });
    expect(row.progress.objects).toMatchObject({ phase: "done", kept: 0 });
    expect((await counts(going)).retention_blob_deletions).toBe(0);
    // ac-1: both prefixes list empty; nothing outside them was deleted.
    expect(listAll(going)).toEqual([]);
    expect([...keys, ...drafts, queued].filter((k) => objects.objects.has(k))).toEqual([]);
    expect(outside.filter((k) => !objects.objects.has(k))).toEqual([]);
    const roots = teamRoots(PREFIX, going);
    expect(objects.deleted.filter((k) => !roots.some((r) => k.startsWith(r)))).toEqual([]);
    // ac-3: batches of at most 100, every one under the shared legal-hold lock.
    expect(objects.calls.length).toBeGreaterThanOrEqual(3);
    expect(objects.calls.every((c) => c.n <= 100 && c.locked)).toBe(true);
    const o = row.progress.objects;
    const total = (o?.drained ?? 0) + (o?.deleted ?? 0);
    expect(total).toBe(keys.length + drafts.length + 1);
    expect(
      await metrics.value("kaiju_workspace_deletion_objects_total", { outcome: "deleted" }),
    ).toBe(deletedBefore + total);

    const { rows: audit } = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1
          AND action = 'governance.workspace_deletion.step_completed'
          AND target->>'step' = 'object_storage'`,
      [going],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target).toMatchObject({ objects: total });
    expect(JSON.stringify(d.warnings)).not.toMatch(/Falcon/);
  }, 300_000);

  it("leaves and reports a key a site-wide blob column references, and odd keys (ac-2, review L1)", async () => {
    const going = await seed("Site key");
    await makeDue(going);
    teamObjects(going, 3);
    // A console's folder marker and a key with an empty segment: never deleted, reported. More
    // than a page of them in the drafts folder must not stall the sweep.
    const odd = [
      put(`${PREFIX}teams/${going}/folder/`),
      put(`${PREFIX}teams/${going}/a//b`),
      ...Array.from({ length: 105 }, (_, i) =>
        put(`${PREFIX}skills/drafts/${going}/${String(i).padStart(3, "0")}/`),
      ),
    ];
    const siteKey = put(`${PREFIX}skills/teams/${going}/${hex("site")}/${randomUUID()}`);
    const { rows } = await h.admin.query<{ id: string }>(
      `INSERT INTO personal_skills (owner_user_id, slug, description, latest_version)
       VALUES ($1, 'kept', 'd', 1) RETURNING id`,
      [adminId],
    );
    await h.admin.query(
      `INSERT INTO personal_skill_versions (skill_id, version, semver, seq, frontmatter, source,
         content_hash, storage_key, size_bytes, file_count, uncompressed_bytes, uploaded_by)
       VALUES ($1, 1, '0.1.0', 1, '{}', 'zip', $2, $3, 1, 1, 1, $4)`,
      [rows[0]?.id, hex("site"), siteKey, adminId],
    );
    const d = deps();
    await runDeletionPass(d);

    const row = await teamRow(going);
    expect(row.progress.unit).toBe("step:kubernetes");
    expect(row.progress.objects).toMatchObject({ phase: "done", kept: 1 + odd.length });
    expect(row.progress.objects?.keptKeys).toContain(siteKey);
    expect(listAll(going).sort()).toEqual([siteKey, ...odd].sort());
    expect(d.warnings).toContain(
      "workspace deletion left objects (referenced, or of an odd shape)",
    );
  }, 300_000);

  it("keeps its cursor and counts in deletion_progress and resumes after a stop and a crash (ac-4)", async () => {
    const going = await seed("Resume objects");
    await makeDue(going);
    const keys = teamObjects(going, 320);
    let batches = 0;
    // First leader: stops after one sweep batch.
    await runDeletionPass(
      deps({}, () => void (batches += 1)),
      { stop: () => batches >= 1 },
    );
    const stopped = (await teamRow(going)).progress;
    expect(stopped.unit).toBe("step:object-storage");
    expect(stopped.objects).toMatchObject({ phase: "sweep", root: 0, deleted: 100 });
    expect(stopped.objects?.cursor).not.toBeNull();
    expect(listAll(going)).toHaveLength(keys.length - 100);

    // Second leader: killed inside a batch, after its delete and before its commit.
    await runDeletionPass(
      deps({}, () => {
        throw new Error("leader killed");
      }),
    );
    const killed = (await teamRow(going)).progress;
    expect(killed.objects).toEqual(stopped.objects);
    expect(killed.failures).toBe(1);

    // A new leader after the backoff resumes at the stored cursor and empties both prefixes.
    clock += 2 * 60_000;
    await runDeletionPass(deps());
    const done = (await teamRow(going)).progress;
    expect(done).toMatchObject({ unit: "step:kubernetes", failures: 0 });
    expect(done.objects?.phase).toBe("done");
    expect(listAll(going)).toEqual([]);
  }, 300_000);

  it("halts on a hold placed between batches and deletes nothing more", async () => {
    const going = await seed("Held objects");
    await makeDue(going);
    teamObjects(going, 250);
    let batches = 0;
    await runDeletionPass(
      deps({}, () => void (batches += 1)),
      { stop: () => batches >= 1 },
    );
    const left = listAll(going).length;
    await asReplica(
      `INSERT INTO legal_holds (id, team_id, reason, status, placed_by, approved_by, approved_at,
                                self_approved)
       VALUES ($1, $2, 'probe hold', 'active', $3, $3, now(), true)`,
      [randomUUID(), going, adminId],
    );
    await runDeletionPass(deps());
    const row = await teamRow(going);
    expect(row.progress).toMatchObject({ halted: "legal_hold", unit: "step:object-storage" });
    expect(listAll(going)).toHaveLength(left);
  }, 300_000);
});
