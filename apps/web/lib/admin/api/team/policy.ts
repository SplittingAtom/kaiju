/** Team console: team tool policy (`/v1/team/policy`, team.policy.manage; KOBE-35). */
import { apiRequest, type ApiResult } from "../../../api/client";
import { visibleLine } from "../../../security/visible";
import { ruleBody, type NewRule, type PolicyRule } from "../policy";

const enc = encodeURIComponent;

export async function listTeamRules(teamId: string): Promise<ApiResult<readonly PolicyRule[]>> {
  const res = await apiRequest<{ rules: PolicyRule[] }>("/v1/team/policy/rules", { teamId });
  return res.ok ? { ...res, data: res.data.rules } : res;
}

export async function createTeamRule(
  teamId: string,
  rule: NewRule,
): Promise<ApiResult<PolicyRule>> {
  const res = await apiRequest<{ rule: PolicyRule }>("/v1/team/policy/rules", {
    method: "POST",
    json: ruleBody(rule),
    teamId,
  });
  return res.ok ? { ...res, data: res.data.rule } : res;
}

export function deleteTeamRule(teamId: string, id: string): Promise<ApiResult<void>> {
  return apiRequest(`/v1/team/policy/rules/${enc(id)}`, { method: "DELETE", teamId });
}

interface ListedPlace {
  readonly id: string;
  readonly name: string;
  readonly saveMode?: "review" | "direct" | undefined;
}

/** The shared folders, and the projects that save directly, an allow rule can name (KOBE-1212). */
export async function listSavePlaces(
  teamId: string,
): Promise<ApiResult<readonly { id: string; name: string; kind: "folder" | "project" }[]>> {
  const list = (query: string) =>
    apiRequest<{ projects: ListedPlace[] }>(`/v1/projects${query}`, { teamId });
  const [folders, projects] = await Promise.all([list("?kind=folder"), list("")]);
  if (!folders.ok) return folders;
  if (!projects.ok) return projects;
  const named = (kind: "folder" | "project") => (p: ListedPlace) => ({
    id: p.id,
    name: visibleLine(p.name),
    kind,
  });
  return {
    ...folders,
    data: [
      ...folders.data.projects.map(named("folder")),
      ...projects.data.projects.filter((p) => p.saveMode === "direct").map(named("project")),
    ],
  };
}
