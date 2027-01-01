import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import {
  createTestDatabase,
  migrationsBefore,
  testServerUrl,
  type TestDatabase,
} from "./test-support/database.js";

/**
 * KOBE-1199's migration as an upgrade runs it (the owner role) over a populated database: history
 * stored as a whole tree per commit becomes rows with a range of commits, and every commit's files
 * read back exactly as they were. The history has what real ones have: files that stay, change,
 * change back, go and come back, a mode or type change alone, an imported object key that became a
 * content-addressed one, commits with no files, gaps where commits were pruned, a second project
 * and a second Workspace under legal hold.
 */
const MARKER = `CREATE TABLE "project_tree_ranges"`;

type Row = {
  path: string;
  sha256: string;
  blob_ref: string;
  size_bytes: number;
  mime_type: string;
  executable: boolean;
};
type Trees = Record<string, Row[]>;

let db: TestDatabase | undefined;
let older = "";
let before: Trees = {};
const team = randomUUID();
const held = randomUUID();
const user = randomUUID();
const busy = randomUUID();
const quiet = randomUUID();
const heldProject = randomUUID();

async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>, url = db?.adminUrl): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const file = (path: string, content: string, more: Partial<Row> = {}): Row => ({
  path,
  sha256: content.repeat(64),
  blob_ref: `blobs/${content}`,
  size_bytes: content.charCodeAt(0),
  mime_type: "text/plain",
  executable: false,
  ...more,
});

/** The project's commits by seq; a seq left out was pruned. */
const HISTORY: Record<number, Row[]> = {
  3: [file("stays.md", "a"), file("back.md", "b"), file("mode.sh", "c"), file("key.md", "d")],
  4: [file("stays.md", "a"), file("back.md", "e"), file("mode.sh", "c", { executable: true })],
  5: [],
  9: [file("stays.md", "a"), file("back.md", "b"), file("type.txt", "f")],
  10: [
    file("stays.md", "a"),
    file("back.md", "b"),
    file("type.txt", "f", { mime_type: "text/csv" }),
    file("key.md", "d"),
  ],
  14: [
    file("stays.md", "a"),
    file("back.md", "b"),
    file("type.txt", "f", { mime_type: "text/csv" }),
    file("key.md", "d", { blob_ref: "files/old" }),
  ],
};

async function history(c: pg.Client, t: string, project: string, commits: Record<number, Row[]>) {
  await c.query(
    `INSERT INTO projects (team_id, id, slug, name, created_by) VALUES ($1, $2, $3, 'P', $4)`,
    [t, project, `p-${project.slice(0, 8)}`, user],
  );
  for (const [seq, files] of Object.entries(commits)) {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO project_commits (team_id, project_id, seq, author_user_id, author_kind, message,
                                    file_count, bytes)
       VALUES ($1, $2, $3, $4, 'user', 'c', $5, 0) RETURNING id`,
      [t, project, Number(seq), user, files.length],
    );
    for (const f of files) {
      await c.query(
        `INSERT INTO project_tree_entries (team_id, commit_id, path, sha256, blob_ref, size_bytes,
                                           mime_type, executable)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [t, rows[0]?.id, f.path, f.sha256, f.blob_ref, f.size_bytes, f.mime_type, f.executable],
      );
    }
    await c.query(`UPDATE projects SET head_commit_id = $3 WHERE team_id = $1 AND id = $2`, [
      t,
      project,
      rows[0]?.id,
    ]);
  }
}

/** Every commit's files, `<project>#<seq>` -> rows by path. */
async function trees(c: pg.Client, on: string): Promise<Trees> {
  const { rows } = await c.query<Row & { at: string }>(
    `SELECT c.project_id || '#' || c.seq AS at, e.path, e.sha256, e.blob_ref,
            e.size_bytes::int AS size_bytes, e.mime_type, e.executable
       FROM project_commits c LEFT JOIN project_tree_entries e ON ${on}
      ORDER BY c.project_id, c.seq, e.path COLLATE "C"`,
  );
  const out: Trees = {};
  for (const { at, ...row } of rows) (out[at] ??= []).push(row);
  return out;
}

beforeAll(async () => {
  older = migrationsBefore(MARKER);
  db = await createTestDatabase(testServerUrl(), { migrationsFolder: older });
  await asAdmin(async (c) => {
    await c.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
      user,
      `${user}@upgrade.test`,
    ]);
    for (const id of [team, held]) {
      await c.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
        id,
        `t-${id.slice(0, 8)}`,
      ]);
    }
    await history(c, team, busy, HISTORY);
    await history(c, team, quiet, { 1: [file("stays.md", "a")], 2: [] });
    await history(c, held, heldProject, { 1: [file("x.md", "a")], 2: [file("x.md", "a")] });
    await c.query("SET session_replication_role = replica");
    await c.query(
      `INSERT INTO legal_holds (team_id, user_id, reason, status, placed_by, approved_by, approved_at, self_approved)
       VALUES ($1, NULL, 'matter', 'active', $2, $2, now(), true)`,
      [held, user],
    );
    await c.query("SET session_replication_role = origin");
    before = await trees(c, "e.team_id = c.team_id AND e.commit_id = c.id");
  });
  await runMigrations({ databaseUrl: db.ownerUrl, appRole: db.appRole });
}, 120_000);

afterAll(async () => {
  await db?.drop();
  if (older) rmSync(older, { recursive: true, force: true });
});

describe("versions stored as changes, on upgrade (KOBE-1199 ac-3)", () => {
  it("reads every existing commit's files exactly as before", async () => {
    expect(Object.keys(before)).toHaveLength(10);
    expect(before[`${busy}#10`]).toHaveLength(4);
    const after = await asAdmin((c) =>
      trees(
        c,
        `e.team_id = c.team_id AND e.project_id = c.project_id AND e.from_seq <= c.seq
           AND (e.until_seq IS NULL OR e.until_seq > c.seq)`,
      ),
    );
    expect(after).toEqual(before);
  });

  it("keeps one row per content a path had, and the head's rows current", async () => {
    const { rows } = await asAdmin((c) =>
      c.query<{ path: string; from_seq: number; until_seq: number | null }>(
        `SELECT path, from_seq, until_seq FROM project_tree_entries WHERE project_id = $1
          ORDER BY path COLLATE "C", from_seq`,
        [busy],
      ),
    );
    expect(rows.map((r) => [r.path, r.from_seq, r.until_seq])).toEqual([
      ["back.md", 3, 4],
      ["back.md", 4, 5],
      ["back.md", 9, null],
      ["key.md", 3, 4],
      ["key.md", 10, 14],
      ["key.md", 14, null],
      ["mode.sh", 3, 4],
      ["mode.sh", 4, 5],
      ["stays.md", 3, 5],
      ["stays.md", 9, null],
      ["type.txt", 9, 10],
      ["type.txt", 10, null],
    ]);
    const { rows: one } = await asAdmin((c) =>
      c.query(`SELECT from_seq, until_seq FROM project_tree_entries WHERE project_id = $1`, [
        heldProject,
      ]),
    );
    expect(one).toEqual([{ from_seq: 1, until_seq: null }]);
  });

  it("leaves FORCE RLS on for the app role and the legal-hold guard in place", async () => {
    const seen = await asAdmin(async (c) => {
      await c.query("BEGIN");
      const none = await c.query(`SELECT 1 FROM project_tree_entries`);
      await c.query(`SELECT set_config('kobe.team_id', $1, true)`, [held]);
      const mine = await c.query(`SELECT team_id FROM project_tree_entries`);
      await c.query("ROLLBACK");
      return { none: none.rowCount, mine: mine.rows };
    }, db?.appUrl);
    expect(seen).toEqual({ none: 0, mine: [{ team_id: held }] });
    const { rows } = await asAdmin((c) =>
      c.query(
        `SELECT relname FROM pg_class WHERE relrowsecurity AND relforcerowsecurity
            AND relname IN ('project_commits', 'project_tree_entries', 'projects') ORDER BY relname`,
      ),
    );
    expect(rows.map((r) => r.relname)).toEqual([
      "project_commits",
      "project_tree_entries",
      "projects",
    ]);
    await expect(
      asAdmin((c) => c.query(`DELETE FROM project_tree_entries WHERE team_id = $1`, [held])),
    ).rejects.toMatchObject({ code: "KH001" });
  });
});
