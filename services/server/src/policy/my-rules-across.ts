import { WORKING_TEAM_STATES, eq, scanTeams, teamMembers, type KaijuDb } from "@kaiju/db";
import { listUserRules, type MemberRuleView, type RuleJudge } from "./user-rules.js";

/** A remembered approval on My Approvals, with the Workspace it applies in (KOBE-1005). */
export interface MyRuleAcrossView extends MemberRuleView {
  readonly team_id: string;
  readonly team_name: string;
}

/**
 * The member's own live remembered approvals in every Workspace they belong to now (KOBE-1005,
 * My Approvals). `team_members` has only its team RLS policy, so the member's Workspaces are
 * found the way the team switcher finds them: one `scanTeams()` transaction (the accepted
 * exception), visiting only `active` Workspaces (pending deletion left out, MA-4) with one
 * membership read each and nothing else. Then each of those Workspaces' rules is read in its
 * own `withTeam()` transaction, at most 1000 each.
 */
export async function listMyRulesAcrossTeams(
  db: KaijuDb,
  userId: string,
  judge: RuleJudge,
  now: Date = new Date(),
): Promise<MyRuleAcrossView[]> {
  const teams = await scanTeams(
    db,
    "listMyRulesAcrossTeams",
    WORKING_TEAM_STATES,
    async (tx, t) => {
      const [row] = await tx
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(eq(teamMembers.userId, userId));
      return row ? { id: t.id, name: t.name } : undefined;
    },
  );
  const perTeam: MyRuleAcrossView[][] = [];
  for (const team of teams) {
    const rules = await listUserRules(db, team.id, userId, judge, now);
    perTeam.push(rules.map((r) => ({ ...r, team_id: team.id, team_name: team.name })));
  }
  return perTeam.flat();
}
