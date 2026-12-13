import type { MyRule } from "../../lib/admin/api/remember";

/** One Workspace's remembered approvals on My Approvals (KOBE-1005). */
export interface RuleGroup {
  readonly teamId: string;
  readonly teamName: string;
  /** The session's active Workspace: listed first. */
  readonly current: boolean;
  /** By tool, then newest first. */
  readonly rules: readonly MyRule[];
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

function byTool(a: MyRule, b: MyRule): number {
  return byName(a.toolGlob, b.toolGlob) || b.createdAt.localeCompare(a.createdAt);
}

/**
 * Groups rules by Workspace (MA-1): the current Workspace first, then the others A-Z by name;
 * within each, by tool. Never changes `rules`.
 */
export function groupMyRules(rules: readonly MyRule[], currentTeamId: string): RuleGroup[] {
  const teams = new Map<string, MyRule[]>();
  for (const rule of rules) teams.set(rule.teamId, [...(teams.get(rule.teamId) ?? []), rule]);
  return [...teams.values()]
    .map((list) => {
      const first = list[0] as MyRule;
      return {
        teamId: first.teamId,
        teamName: first.teamName,
        current: first.teamId === currentTeamId,
        rules: [...list].sort(byTool),
      };
    })
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        byName(a.teamName, b.teamName) ||
        a.teamId.localeCompare(b.teamId),
    );
}

/** "1 remembered approval", "2 remembered approvals". */
export function approvalsCount(n: number): string {
  return `${n} remembered approval${n === 1 ? "" : "s"}`;
}
