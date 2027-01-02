import { isForeignKeyViolation, sql, type KaijuTx } from "@kaiju/db";
import {
  WORKSPACE_FOLDER_PLACEHOLDER,
  type FolderChangeCounts,
  type FolderChangesResponse,
  type FolderFileMark,
} from "@kaiju/protocol";
import { cameAfter, leftAfter } from "./file-versions.js";

/**
 * The New and Updated marks of shared folders (KOBE-1207, Shared Folders UI8): what changed since
 * the member last opened the folder. `folder_visits` is described in `packages/db`.
 *
 * When somebody opened a folder is personal. So this module is the only one that names the table
 * (`packages/db/src/folder-visits-callers.test.ts`), every query names the acting member ({@link Member}), nothing
 * here takes another member's id, and nothing is audited, logged or answered but the marks.
 *
 * The caller checks that the member may view the folder.
 */
export interface Member {
  readonly teamId: string;
  /** The acting member: whoever's session it is, never an id from a request. */
  readonly userId: string;
}

/**
 * How long a visit lasts from its start. Meanwhile the marks stay, on every page and after a
 * reload, so the member gets to read them; then they are gone without a write.
 */
export const FOLDER_VISIT_MINUTES = 30;

const visiting = sql`(opened_at > now() - make_interval(mins => ${FOLDER_VISIT_MINUTES}))`;

type Files = FolderChangesResponse["files"];

/**
 * The member opens the folder (on purpose: its page, its row in the rail, one of its files). The
 * first opening and the first of each later visit write one row; any other writes nothing.
 */
export async function openFolder(tx: KaijuTx, member: Member, folderId: string): Promise<void> {
  const { teamId, userId } = member;
  const open = await tx.execute(sql`
    SELECT 1 FROM folder_visits
     WHERE team_id = ${teamId} AND user_id = ${userId} AND folder_id = ${folderId} AND ${visiting}`);
  if (open.rows.length > 0) return;
  // Opened in two places at once: the second finds the visit started and changes nothing.
  await tx.execute(sql`
    INSERT INTO folder_visits AS v (team_id, user_id, folder_id, seen_seq, opened_seq)
    SELECT p.team_id, ${userId}, p.id, COALESCE(h.seq, 0), COALESCE(h.seq, 0)
      FROM projects p
      LEFT JOIN project_commits h ON h.team_id = p.team_id AND h.id = p.head_commit_id
     WHERE p.team_id = ${teamId} AND p.id = ${folderId} AND p.kind = 'folder'
    ON CONFLICT (team_id, user_id, folder_id) DO UPDATE
       SET seen_seq = v.opened_seq, opened_seq = GREATEST(v.opened_seq, EXCLUDED.opened_seq),
           opened_at = now()
     WHERE v.opened_at <= now() - make_interval(mins => ${FOLDER_VISIT_MINUTES})`);
}

/** The folder, the membership or the Workspace was deleted while {@link openFolder} wrote the visit. */
export const isGoneMeanwhile = (err: unknown): boolean =>
  ["folder_visits_folder_fk", "folder_visits_member_fk", "folder_visits_team_id_teams_id_fk"].some(
    (constraint) => isForeignKeyViolation(err, constraint),
  );

/** The folder's marked files, by path. Nothing for a folder the member never opened. */
export async function folderChanges(tx: KaijuTx, member: Member, folderId: string): Promise<Files> {
  return (await changesIn(tx, member, folderId)).get(folderId) ?? [];
}

/** How many files are marked, for every active folder that has any: three queries for the list. */
export async function folderChangeCounts(
  tx: KaijuTx,
  member: Member,
): Promise<ReadonlyMap<string, FolderChangeCounts>> {
  const marked = await changesIn(tx, member);
  return new Map(
    [...marked].map(([id, files]) => {
      const added = files.filter((f) => f.mark === "new").length;
      return [id, { new: added, updated: files.length - added }];
    }),
  );
}

interface Since {
  readonly folderId: string;
  /** What the member has seen; 0: the folder had no version then. */
  readonly seq: number;
  /** Retention dropped that version, so what it held may not be known. */
  readonly dropped: boolean;
}

/**
 * Two reads of the changed rows, each of one table and by number, matched here rather than joined:
 * right after a large change the planner would compare every file with every other (KOBE-1202,
 * `whereabouts`).
 */
async function changesIn(
  tx: KaijuTx,
  member: Member,
  folderId?: string,
): Promise<ReadonlyMap<string, Files>> {
  const since = await sinceOf(tx, member, folderId);
  if (since.length === 0) return new Map();
  const { teamId, userId } = member;
  const bases = sql`(VALUES ${sql.join(
    since.map((s) => sql`(${s.folderId}::uuid, ${s.seq}::integer)`),
    sql`, `,
  )}) AS b(folder_id, seq)`;
  /** The files that came or changed since, except by the member's own saves. */
  const now = await tx.execute<{ folder_id: string; path: string; sha256: string; own: boolean }>(
    sql`
    SELECT b.folder_id, e.path, e.sha256,
           -- Not once retention dropped the version: the file names the member for their agent too.
           EXISTS (SELECT 1 FROM project_commits c
                    WHERE c.team_id = e.team_id AND c.project_id = e.project_id
                      AND c.seq = e.from_seq
                      AND c.author_user_id = ${userId} AND c.author_kind = 'user') AS own
      FROM ${bases}
      JOIN project_tree_entries e ON e.team_id = ${teamId} AND e.project_id = b.folder_id
       AND ${cameAfter("e", sql`b.seq`)}
     ORDER BY e.path`,
  );
  /** The files as the member saw them that are not so any more. */
  const then = await tx.execute<{ folder_id: string; path: string; sha256: string }>(sql`
    SELECT b.folder_id, e.path, e.sha256
      FROM ${bases}
      JOIN project_tree_entries e ON e.team_id = ${teamId} AND e.project_id = b.folder_id
       AND ${leftAfter("e", sql`b.seq`)}`);
  const nowIn = byFolder(now.rows);
  const thenIn = byFolder(then.rows);
  const marks = new Map<string, Files>();
  for (const { folderId: id, dropped } of since) {
    const files = marked(nowIn.get(id) ?? [], thenIn.get(id) ?? [], dropped);
    if (files.length > 0) marks.set(id, files);
  }
  return marks;
}

function byFolder<R extends { readonly folder_id: string }>(rows: readonly R[]) {
  const folders = new Map<string, R[]>();
  for (const r of rows) {
    const same = folders.get(r.folder_id);
    if (same) same.push(r);
    else folders.set(r.folder_id, [r]);
  }
  return folders;
}

/** The folders that have newer versions than the member saw: one query for all of them. */
async function sinceOf(
  tx: KaijuTx,
  { teamId, userId }: Member,
  folderId: string | undefined,
): Promise<readonly Since[]> {
  const res = await tx.execute<{ folder_id: string; seq: number; dropped: boolean }>(sql`
    SELECT s.folder_id, s.seq,
           s.seq > 0 AND NOT EXISTS (
             SELECT 1 FROM project_commits c
              WHERE c.team_id = ${teamId} AND c.project_id = s.folder_id AND c.seq = s.seq) AS dropped
      FROM (SELECT folder_id, CASE WHEN ${visiting} THEN seen_seq ELSE opened_seq END AS seq
              FROM folder_visits
             WHERE team_id = ${teamId} AND user_id = ${userId}
               ${folderId === undefined ? sql`` : sql`AND folder_id = ${folderId}`}) s
      JOIN projects p ON p.team_id = ${teamId} AND p.id = s.folder_id
       ${folderId === undefined ? sql`AND p.archived_at IS NULL` : sql``}
      JOIN project_commits h ON h.team_id = p.team_id AND h.id = p.head_commit_id
     WHERE h.seq > s.seq`);
  return res.rows.map((r) => ({
    folderId: r.folder_id,
    seq: Number(r.seq),
    dropped: r.dropped,
  }));
}

/**
 * A file is New when its path had none, Updated when it had other contents. Not marked: contents
 * that are the same again, and a file that only moved (its contents left another path).
 */
function marked(
  now: readonly { readonly path: string; readonly sha256: string; readonly own: boolean }[],
  then: readonly { readonly path: string; readonly sha256: string }[],
  dropped: boolean,
): Files {
  const before = new Map(then.map((r) => [r.path, r.sha256]));
  const here = new Set(now.map((r) => r.path));
  /** Contents that left their path, and how many files had them: as many can have moved. */
  const left = new Map<string, number>();
  for (const r of then) if (!here.has(r.path)) left.set(r.sha256, (left.get(r.sha256) ?? 0) + 1);
  const files: { path: string; mark: FolderFileMark }[] = [];
  for (const { path, sha256, own } of now) {
    const was = before.get(path);
    if (was === sha256) continue;
    const moved = was === undefined ? (left.get(sha256) ?? 0) : 0;
    if (moved > 0) {
      left.set(sha256, moved - 1);
      continue;
    }
    if (own || path.split("/").at(-1) === WORKSPACE_FOLDER_PLACEHOLDER) continue;
    // Not known to be new when what the member saw was dropped: "updated" is true of both.
    files.push({ path, mark: was === undefined && !dropped ? "new" : "updated" });
  }
  return files;
}
