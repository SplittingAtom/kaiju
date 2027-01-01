import { sql, type KaijuTx } from "@kaiju/db";
import type { Tree, TreeFile } from "./tree.js";

/**
 * How a project's versions are stored (KOBE-1199, Shared Folders SV7). `project_tree_entries` holds
 * one row per content a path had, with the range of commit seqs it was there for (`from_seq`
 * inclusive, `until_seq` exclusive, null = still current). So:
 *  - a commit writes rows for the paths it changed, however many files the project has;
 *  - the files at any version are one query (the rows whose range holds its seq), never a replay;
 *  - a range names seqs, not commits: dropping a version from anywhere in history leaves every
 *    other version as it was, and a row goes only when no kept version lies in its range.
 *
 * This module is the one place that knows the ranges. Read through {@link currentTree} (the files
 * now) and {@link loadTree} (the files at a version), or join with {@link isCurrent} and
 * {@link atVersion}; write only through `writeCommit` (`tree.ts`); drop versions only through
 * {@link dropCommits}. Every row's range holds at least one kept commit, so "some version names
 * this object" is "some row names it".
 */

type EntryRow = {
  path: string;
  sha256: string;
  blob_ref: string;
  size_bytes: string | number;
  mime_type: string;
  executable: boolean;
};

const toFile = (r: EntryRow): TreeFile => ({
  path: r.path,
  sha256: r.sha256,
  blobRef: r.blob_ref,
  size: Number(r.size_bytes),
  mime: r.mime_type,
  executable: r.executable,
});

const toTree = (rows: readonly EntryRow[]): Tree => new Map(rows.map((r) => [r.path, toFile(r)]));

/** SQL: entry `e` (an alias of `project_tree_entries`) is a file of its project now. */
export const isCurrent = (e: string) => sql`${sql.identifier(e)}.until_seq IS NULL`;

/**
 * SQL: entry `e` is a file of commit `c` (an alias with `project_commits`' `team_id`, `project_id`
 * and `seq`). Both bounds are plain comparisons with `seq`, so its index finds an entry's commits.
 */
export const atVersion = (e: string, c: string) => {
  const [entry, commit] = [sql.identifier(e), sql.identifier(c)];
  return sql`(${entry}.team_id = ${commit}.team_id AND ${entry}.project_id = ${commit}.project_id
    AND ${commit}.seq >= ${entry}.from_seq
    AND ${commit}.seq < COALESCE(${entry}.until_seq, 2147483647))`;
};

/**
 * SQL: the seq of the oldest kept commit that has entry `e` (`from_seq` itself may be pruned); null
 * when none has. One index lookup per entry, whatever the planner thinks of the range.
 */
export const firstKeptSeq = (e: string) =>
  sql`(SELECT min(k.seq) FROM project_commits k WHERE ${atVersion(e, "k")})`;

/** The project's files now: the head's tree (empty before the first commit). */
export async function currentTree(tx: KaijuTx, teamId: string, projectId: string): Promise<Tree> {
  const res = await tx.execute<EntryRow>(sql`
    SELECT e.path, e.sha256, e.blob_ref, e.size_bytes, e.mime_type, e.executable
      FROM project_tree_entries e
     WHERE e.team_id = ${teamId} AND e.project_id = ${projectId} AND ${isCurrent("e")}
     ORDER BY e.path`);
  return toTree(res.rows);
}

/** The files at a version, by commit (empty for null: a project with no commit yet). */
export async function loadTree(
  tx: KaijuTx,
  teamId: string,
  commitId: string | null,
): Promise<Tree> {
  if (commitId === null) return new Map();
  const res = await tx.execute<EntryRow>(sql`
    SELECT e.path, e.sha256, e.blob_ref, e.size_bytes, e.mime_type, e.executable
      FROM project_commits c
      JOIN project_tree_entries e ON ${atVersion("e", "c")}
     WHERE c.team_id = ${teamId} AND c.id = ${commitId}
     ORDER BY e.path`);
  return toTree(res.rows);
}

/** Every stored field, not only what a diff compares: a version keeps the exact row it was given. */
const sameRow = (a: TreeFile, b: TreeFile): boolean =>
  a.sha256 === b.sha256 &&
  a.blobRef === b.blobRef &&
  a.size === b.size &&
  a.mime === b.mime &&
  a.executable === b.executable;

/**
 * `writeCommit`'s storage half: version `seq` holds `tree`, the version before it `before` (the
 * current rows). Ends the ranges of files that changed or went, and starts one for each that
 * changed or came; files that stayed are not touched. The caller holds the project row lock.
 */
export async function recordVersion(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  seq: number,
  before: Tree,
  tree: Tree,
): Promise<void> {
  const stays = (f: TreeFile, other: Tree) => {
    const o = other.get(f.path);
    return o !== undefined && sameRow(f, o);
  };
  const ended = [...before.values()].filter((f) => !stays(f, tree)).map((f) => f.path);
  const started = [...tree.values()].filter((f) => !stays(f, before));
  if (ended.length > 0) {
    await tx.execute(sql`
      UPDATE project_tree_entries e SET until_seq = ${seq}
       WHERE e.team_id = ${teamId} AND e.project_id = ${projectId} AND ${isCurrent("e")}
         AND e.path IN ${ended}`);
  }
  for (let i = 0; i < started.length; i += 100) {
    await tx.execute(sql`
      INSERT INTO project_tree_entries
        (team_id, project_id, path, from_seq, sha256, blob_ref, size_bytes, mime_type, executable)
      VALUES ${sql.join(
        started
          .slice(i, i + 100)
          .map(
            (f) =>
              sql`(${teamId}, ${projectId}, ${f.path}, ${seq}, ${f.sha256}, ${f.blobRef}, ${f.size}, ${f.mime}, ${f.executable})`,
          ),
        sql`, `,
      )}`);
  }
}

/** Objects by key, with their size: what `projects.live_*` and `history_*` count. */
const objectsOf = (tree: Tree) => new Map([...tree.values()].map((f) => [f.blobRef, f.size]));

/**
 * The storage counters after version `seq` replaced `before` with `tree` (GV2), from the change
 * alone: `live_*` are the new tree's objects; an object that left the tree joins `history_*`, and
 * one that came leaves it if an older version had it. {@link refreshProjectStorage} (`tree.ts`)
 * counts the same from scratch, which takes time in proportion to the history. Call before
 * {@link recordVersion}.
 */
export async function countVersion(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  before: Tree,
  tree: Tree,
): Promise<void> {
  const [was, now] = [objectsOf(before), objectsOf(tree)];
  const came = [...now.keys()].filter((k) => !was.has(k));
  const left = [...was].filter(([k]) => !now.has(k));
  const returned =
    came.length === 0
      ? new Set<string>()
      : new Set(
          (
            await tx.execute<{ key: string }>(sql`
              SELECT DISTINCT blob_ref AS key FROM project_tree_entries
               WHERE team_id = ${teamId} AND project_id = ${projectId} AND blob_ref IN ${came}`)
          ).rows.map((r) => r.key),
        );
  const sum = (sizes: Iterable<number>) => [...sizes].reduce((n, s) => n + s, 0);
  const historyBytes =
    sum(left.map(([, size]) => size)) - sum([...returned].map((k) => now.get(k) ?? 0));
  await tx.execute(sql`
    UPDATE projects SET live_bytes = ${sum(now.values())}, live_objects = ${now.size},
           history_bytes = GREATEST(0, history_bytes + ${historyBytes}::bigint),
           history_objects = GREATEST(0, history_objects + ${left.length - returned.size}::integer)
     WHERE team_id = ${teamId} AND id = ${projectId}`);
}

export interface DroppedCommits {
  /** The commits that went. */
  readonly commits: readonly string[];
  /** File rows no kept version has any more. */
  readonly entries: number;
  /** Objects no kept version and no current file names any more: the caller queues them. */
  readonly released: readonly string[];
}

/**
 * Drops versions, from anywhere in the project's history, and the file rows only they had. Every
 * other version keeps exactly its files. The database refuses the head, a checkout's base
 * and anything under a legal hold; the caller holds the legal-hold lock and the project row lock.
 */
export async function dropCommits(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  commitIds: readonly string[],
): Promise<DroppedCommits> {
  if (commitIds.length === 0) return { commits: [], entries: 0, released: [] };
  const gone = await tx.execute<{ id: string; seq: number }>(sql`
    DELETE FROM project_commits
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND id IN ${commitIds}
     RETURNING id, seq`);
  if (gone.rows.length === 0) return { commits: [], entries: 0, released: [] };
  const seqs = gone.rows.map((r) => Number(r.seq));
  const [oldest, newest] = seqs.reduce(
    ([lo, hi], s) => [Math.min(lo, s), Math.max(hi, s)],
    [Infinity, -Infinity],
  );
  const dropped = await tx.execute<{ key: string }>(sql`
    DELETE FROM project_tree_entries e
     WHERE e.team_id = ${teamId} AND e.project_id = ${projectId} AND NOT (${isCurrent("e")})
       AND e.from_seq <= ${newest} AND e.until_seq > ${oldest}
       AND ${firstKeptSeq("e")} IS NULL
     RETURNING e.blob_ref AS key`);
  const keys = [...new Set(dropped.rows.map((r) => r.key))];
  const still = await referencedKeys(tx, teamId, projectId, keys);
  return {
    commits: gone.rows.map((r) => r.id),
    entries: dropped.rows.length,
    released: keys.filter((k) => !still.has(k)),
  };
}

/** Blob keys some version of the project (or its current files) references, of these. */
async function referencedKeys(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const res = await tx.execute<{ key: string }>(sql`
    SELECT blob_ref AS key FROM project_tree_entries
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND blob_ref IN ${keys}
    UNION
    SELECT blob_ref AS key FROM project_files
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND blob_ref IN ${keys}`);
  return new Set(res.rows.map((r) => r.key));
}

/** What became of a file that is not there now. */
export interface Whereabouts {
  /** Its path now, when it was renamed (also if it was edited or renamed again since). */
  readonly movedTo?: string;
}

/** Renames followed for one file; beyond it, where the file went counts as unknown. */
const MAX_RENAMES = 20;

/**
 * Where the files that used to be at these paths went (KOBE-1202). A rename is a version that took
 * a path's content away and brought it at another path. A path is left out when that can't be
 * known: it never had a file, or the version that removed it was dropped from the history. One
 * query per step for all paths together.
 */
export async function whereabouts(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  paths: readonly string[],
): Promise<Map<string, Whereabouts>> {
  const found = new Map<string, Whereabouts>();
  /** Each asked path with the path its file was last seen at. */
  let trail = new Map([...new Set(paths)].map((p) => [p, p]));
  for (let step = 0; step <= MAX_RENAMES && trail.size > 0; step++) {
    const at = [...new Set(trail.values())];
    const res = await tx.execute<{
      path: string;
      here: boolean;
      known: boolean;
      moved_to: string | null;
    }>(sql`
      WITH last AS MATERIALIZED (
        SELECT DISTINCT ON (e.path) e.path, e.sha256, e.until_seq FROM project_tree_entries e
         WHERE e.team_id = ${teamId} AND e.project_id = ${projectId} AND e.path IN ${at}
         ORDER BY e.path, e.from_seq DESC)
      SELECT l.path, l.until_seq IS NULL AS here,
             EXISTS (SELECT 1 FROM project_commits c
                      WHERE c.team_id = ${teamId} AND c.project_id = ${projectId}
                        AND c.seq = l.until_seq) AS known,
             m.moved_to
        FROM last l
        LEFT JOIN (
          SELECT o.path, min(n.path) AS moved_to FROM last o
            JOIN project_tree_entries n
              ON n.from_seq = o.until_seq AND n.sha256 = o.sha256 AND n.path <> o.path
           WHERE n.team_id = ${teamId} AND n.project_id = ${projectId}
           GROUP BY o.path) m ON m.path = l.path`);
    const rows = new Map(res.rows.map((r) => [r.path, r]));
    const further = new Map<string, string>();
    for (const [asked, path] of trail) {
      const row = rows.get(path);
      if (!row) continue;
      if (row.here) found.set(asked, asked === path ? {} : { movedTo: path });
      else if (row.moved_to !== null) further.set(asked, row.moved_to);
      else if (row.known) found.set(asked, {});
    }
    trail = further;
  }
  return found;
}
