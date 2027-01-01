import type { TeamSkillBackup, TeamSkillBackupSet } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";

/** A Workspace's backup of its own skills to git (`/v1/team/skill-backup`, KOBE-1194). */
const PATH = "/v1/team/skill-backup";

export type { TeamSkillBackup };
export interface TeamSkillBackupAnswer {
  readonly backup: TeamSkillBackup | null;
}

export function getTeamSkillBackup(teamId: string): Promise<ApiResult<TeamSkillBackupAnswer>> {
  return apiRequest(PATH, { teamId });
}

export function putTeamSkillBackup(
  teamId: string,
  backup: TeamSkillBackupSet,
): Promise<ApiResult<TeamSkillBackupAnswer>> {
  return apiRequest(PATH, { method: "PUT", json: backup, teamId });
}

export function removeTeamSkillBackup(teamId: string): Promise<ApiResult<undefined>> {
  return apiRequest(PATH, { method: "DELETE", teamId });
}

export function retryTeamSkillBackup(teamId: string): Promise<ApiResult<TeamSkillBackupAnswer>> {
  return apiRequest(`${PATH}/retry`, { method: "POST", json: {}, teamId });
}
