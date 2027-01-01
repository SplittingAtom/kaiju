import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { WORKSPACE_SYNC_WAIT_MS, type WorkspaceSyncStatus } from "@kaiju/protocol";

/**
 * Edits in a working copy that the server cannot see (KOBE-1201, SV5). An agent edits files in its
 * sandbox and they reach the server with the next push; once the checkout ends, the sandbox takes
 * the folder back to the head, over any edit not pushed yet. So before the switch to saving
 * directly ends the checkouts, each holder's running sandbox pushes and vouches for the folder
 * ({@link confirmCheckouts}, which waits and so runs outside any transaction), and the switch
 * then refuses every holder it cannot rule out ({@link unconfirmedHolders}, under the locks).
 */

/** Asks the member's running sandbox to push and vouch for one project's checkout. */
export type CheckoutSyncer = (
  target: { readonly teamId: string; readonly userId: string },
  timeoutMs: number,
  projectId: string,
) => Promise<WorkspaceSyncStatus>;

/** The holders whose sandbox just confirmed; everyone is asked at once, each wait is bounded. */
export async function confirmCheckouts(
  db: KaijuDb,
  sync: CheckoutSyncer,
  teamId: string,
  projectId: string,
  waitMs: number = WORKSPACE_SYNC_WAIT_MS,
): Promise<ReadonlySet<string>> {
  const held = await withTeam(db, teamId, (tx) => holdersOf(tx, teamId, projectId));
  const answers = await Promise.all(
    held.map(async (userId) => ({
      userId,
      status: await sync({ teamId, userId }, waitMs, projectId),
    })),
  );
  return new Set(answers.filter((a) => a.status === "synced").map((a) => a.userId));
}

export async function holdersOf(tx: KaijuTx, teamId: string, projectId: string): Promise<string[]> {
  const res = await tx.execute<{ user_id: string }>(sql`
    SELECT user_id FROM project_checkouts
     WHERE team_id = ${teamId} AND project_id = ${projectId} ORDER BY user_id`);
  return res.rows.map((r) => r.user_id);
}

/**
 * The holders whose sandbox may hold an edit the server has not got. Ruled out are: a member
 * without a sandbox volume, a hibernated one whose agent proved at shutdown that nothing was left
 * to push (`volume_synced_at`, KOBE-733), and one that just `confirmed`. Anyone else counts: asleep
 * without that proof, disconnected, silent, an older agent. So does a member whose agent is in a
 * run now, confirmed or not: it may have edited since.
 */
export async function unconfirmedHolders(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  confirmed: ReadonlySet<string>,
): Promise<string[]> {
  const res = await tx.execute<{ user_id: string; busy: boolean; local: boolean }>(sql`
    SELECT c.user_id,
           EXISTS (SELECT 1 FROM runs r
                     JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
                    WHERE t.team_id = c.team_id AND t.owner_user_id = c.user_id
                      AND NOT t.skill_eval AND r.status IN ('running', 'waiting_approval')) AS busy,
           (EXISTS (SELECT 1 FROM sandboxes s
                     WHERE s.team_id = c.team_id AND s.user_id = c.user_id
                       AND s.sandbox_id IS NOT NULL AND s.volume_synced_at IS NULL)
            OR EXISTS (SELECT 1 FROM sandbox_connections k
                        WHERE k.team_id = c.team_id AND k.user_id = c.user_id
                          AND k.closed_at IS NULL)) AS local
      FROM project_checkouts c
     WHERE c.team_id = ${teamId} AND c.project_id = ${projectId} ORDER BY c.user_id`);
  return res.rows
    .filter((r) => r.busy || (r.local && !confirmed.has(r.user_id)))
    .map((r) => r.user_id);
}
