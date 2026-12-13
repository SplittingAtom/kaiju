import { listTeamChoices, type KaijuDb } from "@kaiju/db";
import { listUserRules, type MemberRuleView, type RuleJudge } from "./user-rules.js";

/** A remembered approval on My Approvals, with the Workspace it applies in (KOBE-1005). */
export interface MyRuleAcrossView extends MemberRuleView {
  readonly team_id: string;
  readonly team_name: string;
}

/**
 * The member's own live remembered approvals in every Workspace they belong to now (KOBE-1005,
 * My Approvals). The Workspaces come from the member's own memberships; Workspaces pending
 * deletion are left out (MA-4). Each Workspace is read in its own `withTeam()` transaction, one
 * after another, at most 1000 rules each, so no new tenancy exception is needed.
 */
export async function listMyRulesAcrossTeams(
  db: KaijuDb,
  userId: string,
  judge: RuleJudge,
  now: Date = new Date(),
): Promise<MyRuleAcrossView[]> {
  const teams = (await listTeamChoices(db, userId)).filter((t) => t.state === "active");
  const perTeam: MyRuleAcrossView[][] = [];
  for (const team of teams) {
    const rules = await listUserRules(db, team.teamId, userId, judge, now);
    perTeam.push(rules.map((r) => ({ ...r, team_id: team.teamId, team_name: team.name })));
  }
  return perTeam.flat();
}
