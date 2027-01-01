/** Site console: Skills Repos (`/v1/site/skill-repos`, site.skills.catalog.manage; KOBE-1190). */
import type {
  SkillRepoEntryView,
  SkillRepoList,
  SkillRepoUpdate,
  SkillRepoUpdateResult,
  SkillRepoView,
} from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";
import type { FileDiff, RawFile, VersionDiff } from "./skill-review";

const BASE = "/v1/site/skill-repos";
const enc = encodeURIComponent;
const repoPath = (repoId: string) => `${BASE}/${enc(repoId)}`;
const skillPath = (repoId: string, entryId: string) => `${repoPath(repoId)}/skills/${enc(entryId)}`;

export type { SkillRepoEntryView, SkillRepoList, SkillRepoUpdateResult, SkillRepoView };

export function getSkillRepos(): Promise<ApiResult<SkillRepoList>> {
  return apiRequest(BASE);
}

export function changeSkillRepo(
  repoId: string,
  change: SkillRepoUpdate,
): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(repoPath(repoId), { method: "PATCH", json: change });
}

export function checkSkillRepo(repoId: string): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(`${repoPath(repoId)}/check`, { method: "POST", json: {} });
}

/** Publishes the named packages, by hash: what the page showed, or nothing. */
export function updateFromSkillRepo(
  repoId: string,
  skills: readonly { readonly id: string; readonly packageHash: string }[],
): Promise<ApiResult<{ results: readonly SkillRepoUpdateResult[] }>> {
  return apiRequest(`${repoPath(repoId)}/update`, { method: "POST", json: { skills } });
}

export function getRepoSkillDiff(repoId: string, entryId: string): Promise<ApiResult<VersionDiff>> {
  return apiRequest(`${skillPath(repoId, entryId)}/diff`);
}

export function getRepoFileDiff(
  repoId: string,
  entryId: string,
  path: string,
): Promise<ApiResult<FileDiff>> {
  return apiRequest(`${skillPath(repoId, entryId)}/diff?path=${enc(path)}`);
}

export function getRepoRawFile(
  repoId: string,
  entryId: string,
  path: string,
): Promise<ApiResult<RawFile>> {
  return apiRequest(`${skillPath(repoId, entryId)}/file?path=${enc(path)}`);
}
