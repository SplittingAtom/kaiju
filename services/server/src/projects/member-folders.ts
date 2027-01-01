import { sql, type KaijuTx } from "@kaiju/db";
import { ACTIVE_RUN_STATUSES } from "@kaiju/db";
import { MEMBER_FOLDERS_MAX, type FolderUnavailableReason } from "@kaiju/protocol";

/**
 * The shared folders a member has open (KOBE-1208, AT4, AT6): those attached to their own
 * conversations that are not in Trash, and to the projects of those conversations; and which of
 * them their sandbox holds.
 *
 * Nobody is refused anything because of what other people marked or attached to a project, so a
 * member can have more open than fits. Two rules then leave some out:
 *  - Size: folders that are open only because they were marked may hold `markedMaxBytes` together,
 *    since a mark puts a folder on every member's volume and it can grow afterwards. They are taken
 *    in a fixed order, those still marked first, then the oldest, so that what is mounted does not
 *    change with the conversation in use. One that does not fit is left out; a later one may fit.
 *    A folder the member or a project chose is not counted.
 *  - Number: the first {@link MEMBER_FOLDERS_MAX}, conversations with a run in progress first (the
 *    longest running one ahead, so a second run never takes a folder from the first), then the latest
 *    activity; within a conversation its own folders, its project's, then the marked ones. The first
 *    two are at most 10 each, so the conversation in use always has them.
 */
const ACTIVE = sql.raw(ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(", "));

interface OpenFolder {
  readonly id: string;
  /** Someone attached it to a conversation or a project: not only there by the mark. */
  readonly chosen: boolean;
  readonly marked: boolean;
  /** When the folder was made, in microseconds. */
  readonly created: string;
}

/** Every folder the member has open, the ones to keep first. Nothing once they left the team. */
async function memberFolders(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<readonly OpenFolder[]> {
  const res = await tx.execute<OpenFolder & Record<string, unknown>>(sql`
    WITH open AS (
      SELECT th.id, th.project_id,
             row_number() OVER (ORDER BY r.started_at ASC NULLS LAST,
                                         th.last_activity_at DESC, th.id) AS pos
        FROM threads th
        LEFT JOIN LATERAL (
          SELECT min(x.started_at) AS started_at FROM runs x
           WHERE th.status <> 'idle' AND x.team_id = ${teamId} AND x.thread_id = th.id
             AND x.status IN (${ACTIVE})) r ON true
       WHERE th.team_id = ${teamId} AND th.owner_user_id = ${userId} AND th.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM team_members m
                      WHERE m.team_id = ${teamId} AND m.user_id = ${userId})
         AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u.deactivated_at IS NULL)
    ), used AS (
      SELECT a.folder_id, o.pos, CASE a.source WHEN 'owner' THEN 0 ELSE 2 END AS tier
        FROM open o
        JOIN thread_attached_folders a ON a.team_id = ${teamId} AND a.thread_id = o.id
      UNION ALL
      SELECT a.folder_id, o.pos, 1
        FROM open o
        JOIN project_attached_folders a ON a.team_id = ${teamId} AND a.project_id = o.project_id
    )
    SELECT u.folder_id AS id, bool_or(u.tier < 2) AS chosen, f.attach_to_new AS marked,
           (extract(epoch FROM f.created_at) * 1000000)::bigint::text AS created
      FROM used u
      JOIN projects f ON f.team_id = ${teamId} AND f.id = u.folder_id AND f.kind = 'folder'
     GROUP BY u.folder_id, f.attach_to_new, f.created_at
     ORDER BY min(ARRAY[u.pos, u.tier]), u.folder_id`);
  return res.rows;
}

/**
 * The bytes each folder's files take on a volume: every file, also two with the same content, which
 * `projects.live_bytes` counts once.
 */
export async function folderSizes(
  tx: KaijuTx,
  teamId: string,
  folderIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (folderIds.length === 0) return new Map();
  const res = await tx.execute<{ id: string; bytes: string }>(sql`
    SELECT project_id AS id, sum(size_bytes)::text AS bytes FROM project_files
     WHERE team_id = ${teamId} AND project_id IN ${[...folderIds]} GROUP BY project_id`);
  return new Map(res.rows.map((r) => [r.id, Number(r.bytes)]));
}

export interface FolderMounts {
  readonly mounted: ReadonlySet<string>;
  /** The open folders that are not in the sandbox. */
  readonly left: ReadonlyMap<string, FolderUnavailableReason>;
}

/** Which of the member's open folders their sandbox holds. */
export async function folderMounts(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  markedMaxBytes: number,
): Promise<FolderMounts> {
  const open = await memberFolders(tx, teamId, userId);
  const left = new Map<string, FolderUnavailableReason>();
  const byMark = open
    .filter((f) => !f.chosen)
    .sort(
      (a, b) =>
        Number(b.marked) - Number(a.marked) ||
        Number(a.created) - Number(b.created) ||
        (a.id < b.id ? -1 : 1),
    );
  const sizes = await folderSizes(
    tx,
    teamId,
    byMark.map((f) => f.id),
  );
  let used = 0;
  for (const { id } of byMark) {
    const size = sizes.get(id) ?? 0;
    if (used + size > markedMaxBytes) left.set(id, "marked_size");
    else used += size;
  }
  const fitting = open.filter((f) => !left.has(f.id));
  for (const f of fitting.slice(MEMBER_FOLDERS_MAX)) left.set(f.id, "folder_limit");
  return { mounted: new Set(fitting.slice(0, MEMBER_FOLDERS_MAX).map((f) => f.id)), left };
}
