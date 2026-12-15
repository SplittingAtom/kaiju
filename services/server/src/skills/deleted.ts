import { sql, teamSkillReviews, type KaijuTx } from "@kaiju/db";

/**
 * Deleted Workspace skills (KOBE-992) are out of every run: a review row of one never resolves a
 * name (named, offered or frozen), so a new skill that takes the freed name is the only one that
 * answers to it. Personal skills' review rows have no team skill and always pass.
 */
export const reviewOfLiveSkill = sql`NOT EXISTS (
  SELECT 1 FROM team_skills d
   WHERE d.team_id = ${teamSkillReviews.teamId} AND d.id = ${teamSkillReviews.skillId}
     AND d.deleted_at IS NOT NULL)`;

/** How long a deleted Workspace skill can be restored (DS-2, as Trash): 30 days. */
export const RESTORE_DAYS = 30;

/**
 * Whether the team skill is live (not deleted), its row held FOR SHARE until commit: a promotion
 * written in this transaction then cannot interleave with a Delete, which updates the row.
 */
export async function lockLiveTeamSkill(
  tx: KaijuTx,
  teamId: string,
  skillId: string,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM team_skills
     WHERE team_id = ${teamId} AND id = ${skillId} AND deleted_at IS NULL FOR SHARE`);
  return rows.length > 0;
}
