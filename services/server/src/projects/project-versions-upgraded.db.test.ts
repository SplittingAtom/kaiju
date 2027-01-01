import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations, withTeam, type KaijuDatabase } from "@kaiju/db";
import {
  createTestDatabase,
  migrationsBefore,
  testServerUrl,
  type TestDatabase,
} from "@kaiju/db/testing";
import { currentTree, dropCommits, loadTree } from "./file-versions.js";
import { writeCommit, type Tree, type TreeFile } from "./tree.js";

/**
 * KOBE-1199 ac-2, ac-3: history written in the old format (a whole tree per commit), migrated, then
 * saved to and pruned by this release. Every version kept, old or new, holds exactly its files.
 * (The migration alone: `project-versions-upgrade.db.test.ts` in `@kaiju/db`.)
 */
const MARKER = `CREATE TABLE "project_tree_ranges"`;
const team = randomUUID();
const user = randomUUID();
const project = randomUUID();

let test: TestDatabase | undefined;
let database: KaijuDatabase | undefined;
let admin: pg.Client;
let older = "";

interface Version {
  readonly id: string;
  readonly tree: Tree;
}
const versions: Version[] = [];

const file = (path: string, content: string, more: Partial<TreeFile> = {}): TreeFile => {
  const sha256 = createHash("sha256").update(content).digest("hex");
  return {
    path,
    sha256,
    blobRef: `teams/${team}/projects/${project}/blobs/${sha256}`,
    size: content.length,
    mime: "text/plain",
    executable: false,
    ...more,
  };
};
const treeOf = (...files: TreeFile[]): Tree => new Map(files.map((f) => [f.path, f]));
const plain = (t: Tree) => Object.fromEntries([...t].sort(([a], [b]) => (a < b ? -1 : 1)));

const db = () => {
  if (!database) throw new Error("database not created");
  return database.db;
};
const read = (id: string) => withTeam(db(), team, (tx) => loadTree(tx, team, id));

async function oldCommit(seq: number, tree: Tree): Promise<void> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO project_commits (team_id, project_id, seq, parent_id, author_user_id, author_kind,
                                  message, file_count, bytes)
     VALUES ($1, $2, $3, $4, $5, 'user', 'old', $6, 0) RETURNING id`,
    [team, project, seq, versions.at(-1)?.id ?? null, user, tree.size],
  );
  const id = rows[0]?.id ?? "";
  for (const f of tree.values()) {
    await admin.query(
      `INSERT INTO project_tree_entries (team_id, commit_id, path, sha256, blob_ref, size_bytes,
                                         mime_type, executable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [team, id, f.path, f.sha256, f.blobRef, f.size, f.mime, f.executable],
    );
  }
  await admin.query(`UPDATE projects SET head_commit_id = $2 WHERE id = $1`, [project, id]);
  versions.push({ id, tree });
}

async function save(tree: Tree): Promise<void> {
  const { commitId } = await withTeam(db(), team, (tx) =>
    writeCommit(tx, {
      teamId: team,
      projectId: project,
      tree,
      author: { userId: user, kind: "user" },
      message: "new",
    }),
  );
  versions.push({ id: commitId, tree });
}

beforeAll(async () => {
  older = migrationsBefore(MARKER);
  test = await createTestDatabase(testServerUrl(), { migrationsFolder: older });
  admin = new pg.Client({ connectionString: test.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    user,
    `${user}@upgrade.test`,
  ]);
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'up', 'T')`, [team]);
  await admin.query(
    `INSERT INTO projects (team_id, id, slug, name, created_by) VALUES ($1, $2, 'p', 'P', $3)`,
    [team, project, user],
  );
  const stays = file("stays.md", "same");
  // Seqs 1 and 4 were pruned before the upgrade.
  await oldCommit(2, treeOf(stays, file("a.md", "a1"), file("only-old.md", "old")));
  await oldCommit(3, treeOf(stays, file("a.md", "a2")));
  await oldCommit(5, treeOf(stays, file("a.md", "a1"), file("run.sh", "x")));
  await oldCommit(6, treeOf(stays, file("a.md", "a1"), file("run.sh", "x", { executable: true })));
  for (const f of versions.at(-1)?.tree.values() ?? []) {
    await admin.query(
      `INSERT INTO project_files (team_id, project_id, path, size_bytes, sha256, mime_type,
                                  blob_ref, added_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [team, project, f.path, f.size, f.sha256, f.mime, f.blobRef, user],
    );
  }
  await runMigrations({ databaseUrl: test.ownerUrl, appRole: test.appRole });
  database = createDb(test.appUrl);
}, 120_000);

afterAll(async () => {
  await database?.close();
  await admin?.end();
  await test?.drop();
  if (older) rmSync(older, { recursive: true, force: true });
});

describe("saving to and pruning migrated history (KOBE-1199)", () => {
  it("keeps every kept version exact, old and new", async () => {
    const head = versions.at(-1)?.tree ?? new Map<string, TreeFile>();
    const now = await withTeam(db(), team, (tx) => currentTree(tx, team, project));
    expect(plain(now)).toEqual(plain(head));

    // Change a migrated file, bring an old content back, remove one that spans the upgrade.
    const changed = new Map(head).set("a.md", file("a.md", "a3"));
    await save(changed);
    const back = new Map(changed).set("a.md", file("a.md", "a2"));
    await save(back);
    const less = new Map(back);
    less.delete("stays.md");
    await save(less);
    for (const v of versions) expect(plain(await read(v.id))).toEqual(plain(v.tree));

    // Drop from the middle on both sides of the upgrade: old 3 and 6, the first new one.
    const doomed = [1, 3, 4].map((i) => versions[i]?.id ?? "");
    const first = await withTeam(db(), team, (tx) => dropCommits(tx, team, project, doomed));
    expect([...first.commits].sort()).toEqual([...doomed].sort());
    // "a2" is named again by a new version; only "a3" has no version left.
    expect(first.released).toEqual([file("a.md", "a3").blobRef]);
    const kept = versions.filter((v) => !doomed.includes(v.id));
    expect(kept).toHaveLength(4);
    for (const v of kept) expect(plain(await read(v.id))).toEqual(plain(v.tree));

    // Then the oldest migrated version, and the file only it had.
    const oldest = kept.shift();
    const second = await withTeam(db(), team, (tx) =>
      dropCommits(tx, team, project, [oldest?.id ?? ""]),
    );
    expect(second.released).toEqual([file("only-old.md", "old").blobRef]);
    for (const v of kept) expect(plain(await read(v.id))).toEqual(plain(v.tree));
  });
});
