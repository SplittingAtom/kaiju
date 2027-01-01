import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { lockLegalHolds, sql, withTeam, type KaijuTx } from "@kaiju/db";
import { deleteReleasedBlobs } from "../retention/blobs.js";
import { blobRecorder } from "../retention/job.js";
import {
  PREFIX,
  fx,
  objects,
  setHold,
  sha,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import { atVersion, currentTree, dropCommits, firstKeptSeq, loadTree } from "./file-versions.js";
import {
  projectBlobKey,
  queueProjectBlobs,
  refreshProjectStorage,
  writeCommit,
  type Tree,
  type TreeFile,
} from "./tree.js";

/**
 * KOBE-1199 (Shared Folders SV7): versions stored as changes. A random history is checked against
 * a plain copy of every version, before and after versions are dropped from the middle (as
 * KOBE-1200 will), down to the objects in the store; a save writes rows for its change only.
 */

function file(w: World, path: string, content: string, more: Partial<TreeFile> = {}): TreeFile {
  const digest = sha(content);
  return {
    path,
    sha256: digest,
    blobRef: projectBlobKey(PREFIX, w.team, w.project.id, digest),
    size: content.length,
    mime: "text/plain",
    executable: false,
    ...more,
  };
}

const commit = (w: World, tree: Tree) =>
  withTeam(fx.db, w.team, (tx) =>
    writeCommit(tx, {
      teamId: w.team,
      projectId: w.project.id,
      tree,
      author: { userId: w.people.alice.id, kind: "user" },
      message: "save",
    }),
  );

const plain = (t: Tree) => Object.fromEntries([...t].sort(([a], [b]) => (a < b ? -1 : 1)));
const at = (w: World, id: string | null) =>
  withTeam(fx.db, w.team, async (tx) => plain(await loadTree(tx, w.team, id)));

/** A seeded generator, so a failure repeats. */
function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s >>> 8) % n;
  };
}

interface Version {
  readonly id: string;
  readonly seq: number;
  readonly tree: Tree;
}

/** `n` versions of random edits: add, change, change back, mode, type, key, delete, several. */
async function randomHistory(w: World, n: number, seed: number): Promise<Version[]> {
  const pick = random(seed);
  const versions: Version[] = [];
  let tree: Tree = new Map();
  for (let i = 0; i < n; i += 1) {
    const next = new Map(tree);
    for (let edits = pick(4); edits >= 0; edits -= 1) {
      const path = `f${pick(8)}.md`;
      const had = next.get(path);
      const how = pick(7);
      if (how === 0) next.delete(path);
      else if (how === 1 && had) next.set(path, { ...had, executable: !had.executable });
      else if (how === 2 && had) next.set(path, { ...had, mime: `text/x-${pick(3)}` });
      else if (how === 3 && had) {
        // The same content under an imported file's own key.
        next.set(path, {
          ...had,
          blobRef: had.blobRef.replace(/[^/]+$/, `k${pick(3)}-${had.sha256.slice(0, 8)}`),
        });
      } else next.set(path, file(w, path, `content ${pick(12)}`));
    }
    if (pick(12) === 0) next.clear();
    for (const f of next.values()) objects.objects.set(f.blobRef, Buffer.from(f.sha256));
    const { commitId, seq } = await commit(w, next);
    versions.push({ id: commitId, seq, tree: next });
    tree = next;
  }
  return versions;
}

const keysOf = (versions: readonly Version[]) =>
  new Set(versions.flatMap((v) => [...v.tree.values()].map((f) => f.blobRef)));

async function counters(w: World) {
  const { rows } = await fx.admin.query(
    `SELECT live_objects, history_objects, live_bytes, history_bytes FROM projects WHERE id = $1`,
    [w.project.id],
  );
  return rows[0] as Record<"live_objects" | "history_objects", number>;
}

describe("versions stored as changes (KOBE-1199)", () => {
  it.each([7, 1199])(
    "reads every version as it was written, also after others are dropped (seed %i)",
    async (seed) => {
      const w = await world();
      const all = await randomHistory(w, 60, seed);
      for (const v of all) expect(await at(w, v.id), `#${v.seq}`).toEqual(plain(v.tree));
      const head = all.at(-1) as Version;
      const now = await withTeam(fx.db, w.team, (tx) => currentTree(tx, w.team, w.project.id));
      expect(plain(now)).toEqual(plain(head.tree));

      // Counted save by save, the storage counters are what counting everything gives (GV2).
      const counted = await counters(w);
      await withTeam(fx.db, w.team, (tx) => refreshProjectStorage(tx, w.team, w.project.id));
      expect(counted).toEqual(await counters(w));
      expect(counted.history_objects).toBeGreaterThan(0);

      // Thin the history out in three rounds, from anywhere but the head.
      const pick = random(seed + 1);
      let kept = all;
      for (let round = 0; round < 3; round += 1) {
        const doomed = kept.filter((v) => v !== head && pick(2) === 0);
        const before = keysOf(kept);
        kept = kept.filter((v) => !doomed.includes(v));
        const named = keysOf(kept);
        const gone = await withTeam(fx.db, w.team, async (tx) => {
          const res = await dropCommits(
            tx,
            w.team,
            w.project.id,
            doomed.map((v) => v.id),
          );
          await refreshProjectStorage(tx, w.team, w.project.id);
          await queueProjectBlobs(tx, w.team, w.project.id, w.people.alice.id, res.released);
          return res;
        });
        expect([...gone.commits].sort()).toEqual(doomed.map((v) => v.id).sort());
        expect([...gone.released].sort()).toEqual([...before].filter((k) => !named.has(k)).sort());
        for (const v of kept) expect(await at(w, v.id), `#${v.seq}`).toEqual(plain(v.tree));
      }

      // No row without a version, and the oldest kept version with a file is found.
      const { orphans, first } = await withTeam(fx.db, w.team, async (tx) => ({
        orphans: (
          await tx.execute(sql`
            SELECT e.path FROM project_tree_entries e
             WHERE e.team_id = ${w.team} AND e.project_id = ${w.project.id}
               AND NOT EXISTS (SELECT 1 FROM project_commits c WHERE ${atVersion("e", "c")})`)
        ).rows,
        first: (
          await tx.execute<{ path: string; seq: number }>(sql`
            SELECT e.path, min(${firstKeptSeq("e")}) AS seq FROM project_tree_entries e
             WHERE e.team_id = ${w.team} AND e.project_id = ${w.project.id} GROUP BY e.path`)
        ).rows,
      }));
      expect(orphans).toEqual([]);
      for (const f of first) {
        expect(Number(f.seq), f.path).toBe(kept.find((v) => v.tree.has(f.path))?.seq);
      }

      // The blob deleter takes what was released and nothing a kept version names (ac-5).
      await fx.admin.query(
        `UPDATE retention_blob_deletions SET enqueued_at = now() - interval '1 minute'
          WHERE team_id = $1`,
        [w.team],
      );
      await deleteReleasedBlobs(fx.db, w.team, { objects, prefix: PREFIX }, blobRecorder(w.team));
      const named = keysOf(kept);
      for (const key of keysOf(all)) expect(objects.objects.has(key), key).toBe(named.has(key));

      // A save after all that recounts live and history objects from what is left.
      const { commitId, seq } = await commit(w, head.tree);
      expect(await at(w, commitId)).toEqual(plain(head.tree));
      expect(seq).toBe(head.seq + 1);
      const live = keysOf([head]);
      expect(await counters(w)).toMatchObject({
        live_objects: live.size,
        history_objects: [...named].filter((k) => !live.has(k)).length,
      });
    },
  );

  it("keeps every kept version exact while writers and a pruner run at once (ac-5)", async () => {
    const w = await world();
    const { team, project } = w;
    const lockProject = (tx: KaijuTx) =>
      tx.execute(sql`SELECT 1 FROM projects WHERE team_id = ${team} AND id = ${project.id}
                        FOR UPDATE`);
    const written = new Map<string, Tree>();
    const dropped = new Set<string>();
    const writer = async (seed: number) => {
      const pick = random(seed);
      for (let i = 0; i < 30; i += 1) {
        const [id, tree] = await withTeam(fx.db, team, async (tx) => {
          await lockProject(tx);
          const next = new Map(await currentTree(tx, team, project.id));
          for (let edits = 0; edits < 3; edits += 1) {
            const path = `f${pick(20)}.md`;
            if (pick(4) === 0) next.delete(path);
            else next.set(path, file(w, path, `content ${pick(30)}`));
          }
          const { commitId } = await writeCommit(tx, {
            teamId: team,
            projectId: project.id,
            tree: next,
            author: { userId: w.people.alice.id, kind: "user" },
            message: "save",
          });
          return [commitId, next] as const;
        });
        written.set(id, tree);
      }
    };
    // As the retention job does: the hold lock, then the project, then any versions but the head.
    const prune = async (pick: (n: number) => number) => {
      const gone = await withTeam(fx.db, team, async (tx) => {
        await lockLegalHolds(tx);
        await lockProject(tx);
        const old = await tx.execute<{ id: string }>(sql`
          SELECT c.id FROM project_commits c JOIN projects p
              ON p.team_id = c.team_id AND p.id = c.project_id
           WHERE c.team_id = ${team} AND c.project_id = ${project.id} AND c.id <> p.head_commit_id
           ORDER BY c.seq`);
        const doomed = old.rows.map((r) => r.id).filter(() => pick(3) === 0);
        const res = await dropCommits(tx, team, project.id, doomed);
        await refreshProjectStorage(tx, team, project.id);
        await queueProjectBlobs(tx, team, project.id, w.people.alice.id, res.released);
        return res.commits;
      });
      for (const id of gone) dropped.add(id);
    };
    let writing = true;
    const pruner = async () => {
      const pick = random(99);
      while (writing) await prune(pick);
    };
    const writers = Promise.all([1, 2, 3].map(writer)).finally(() => {
      writing = false;
    });
    await Promise.all([writers, pruner()]);

    expect(written.size).toBe(90);
    expect(dropped.size).toBeGreaterThan(0);
    const kept = [...written].filter(([id]) => !dropped.has(id));
    const named = new Set<string>();
    for (const [id, tree] of kept) {
      expect(await at(w, id)).toEqual(plain(tree));
      for (const f of tree.values()) named.add(f.blobRef);
    }
    const queued = await fx.admin.query<{ key: string }>(
      `SELECT key FROM retention_blob_deletions WHERE team_id = $1`,
      [team],
    );
    expect(queued.rows.map((r) => r.key).filter((k) => named.has(k))).toEqual([]);
    const counted = await counters(w);
    await withTeam(fx.db, team, (tx) => refreshProjectStorage(tx, team, project.id));
    expect(counted).toEqual(await counters(w));
  });

  it("writes rows for the change, not the folder: one file of 1,000 (ac-1)", async () => {
    const w = await world();
    const tree = new Map(
      Array.from({ length: 1000 }, (_, i) => `d${i % 20}/f${i}.md`).map((p) => [p, file(w, p, p)]),
    );
    await commit(w, tree);
    const written = async (change: (t: Map<string, TreeFile>) => void) => {
      change(tree);
      return withTeam(fx.db, w.team, async (tx) => {
        await writeCommit(tx, {
          teamId: w.team,
          projectId: w.project.id,
          tree,
          author: { userId: w.people.alice.id, kind: "user" },
          message: "save",
        });
        // Every row version this transaction wrote, in the tables that hold files and versions.
        const res = await tx.execute<{ n: string }>(sql`
          SELECT (SELECT count(*) FROM project_tree_entries WHERE xmin = pg_current_xact_id()::xid)
               + (SELECT count(*) FROM project_files WHERE xmin = pg_current_xact_id()::xid)
               + (SELECT count(*) FROM project_commits WHERE xmin = pg_current_xact_id()::xid) AS n`);
        return Number(res.rows[0]?.n);
      });
    };
    // Changed: the old row ends, the new one starts, project_files and the commit.
    expect(await written((t) => t.set("d1/f1.md", file(w, "d1/f1.md", "new")))).toBe(4);
    expect(await written((t) => t.delete("d2/f2.md"))).toBe(2);
    expect(await written((t) => t.set("new.md", file(w, "new.md", "new")))).toBe(3);
    expect(await written(() => undefined)).toBe(1);
  });

  it("drops nothing of another project, and nothing under a legal hold (ac-5)", async () => {
    const w = await world();
    const [first] = await randomHistory(w, 3, 3);
    const ids = [first?.id ?? ""];
    const other = await withTeam(fx.db, w.team, (tx) => dropCommits(tx, w.team, randomUUID(), ids));
    expect(other).toEqual({ commits: [], entries: 0, released: [] });
    await setHold(w.team, w.admin.id, true);
    await expect(
      withTeam(fx.db, w.team, (tx) => dropCommits(tx, w.team, w.project.id, ids)),
    ).rejects.toMatchObject({ cause: { code: "KH001" } });
    expect(await at(w, first?.id ?? "")).toEqual(plain(first?.tree ?? new Map()));
  });
});
