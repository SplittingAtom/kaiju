import type { BackedUpSkills, SkillRestoreResult } from "@kaiju/protocol";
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

/** The skills in the backup, and the chosen ones as the caller's drafts (KOBE-1195). */
export function listTeamBackupSkills(teamId: string): Promise<ApiResult<BackedUpSkills>> {
  return apiRequest(`${PATH}/skills`, { teamId });
}

export function restoreTeamBackupSkills(
  teamId: string,
  names: readonly string[],
): Promise<ApiResult<SkillRestoreResult>> {
  return apiRequest(`${PATH}/restore`, { method: "POST", json: { names }, teamId });
}
