import { sql, type KaijuTx } from "@kaiju/db";
import { ACTIVE_RUN_STATUSES } from "@kaiju/db";
import { MEMBER_FOLDERS_MAX } from "@kaiju/protocol";

/**
 * The shared folders a member has open (KOBE-1208, AT4, AT6): those attached to their own
 * conversations that are not in Trash, and to the projects of those conversations. Their sandbox
 * holds the first {@link MEMBER_FOLDERS_MAX}.
 *
 * Attaching one to a conversation is refused past that number. Marked folders and a project's
 * folders can still pass it, because other people decide those and must not learn, or be stopped
 * by, what a member has open. So the order says which ones stay: conversations with a run in
 * progress first (the longest running one ahead, so a second run never takes a folder from the
 * first), then the latest activity; within a conversation its own folders, its project's, then the
 * marked ones. The first two are at most 10 each, so the conversation in use always has them.
 */
const ACTIVE = sql.raw(ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(", "));

/** Every folder the member has open, the ones to keep first. Nothing once they left the team. */
export async function memberFolders(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<readonly string[]> {
  const res = await tx.execute<{ id: string }>(sql`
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
    SELECT u.folder_id AS id
      FROM used u
      JOIN projects f ON f.team_id = ${teamId} AND f.id = u.folder_id AND f.kind = 'folder'
     GROUP BY u.folder_id
     ORDER BY min(ARRAY[u.pos, u.tier]), u.folder_id`);
  return res.rows.map((r) => r.id);
}

/** The folders in the member's sandbox: {@link memberFolders}, at most the limit. */
export async function mountedFolders(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<ReadonlySet<string>> {
  return new Set((await memberFolders(tx, teamId, userId)).slice(0, MEMBER_FOLDERS_MAX));
}
