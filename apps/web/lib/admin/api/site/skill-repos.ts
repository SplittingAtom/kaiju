/** Site console: Skills Repos (`/v1/site/skill-repos`, site.skills.catalog.manage; KOBE-1190). */
import type {
  AddTopicRepo,
  RepoSkillFinding,
  ReviewRepoSkill,
  SkillRepoEntryView,
  SkillRepoList,
  SkillRepoUpdate,
  SkillRepoUpdateResult,
  SkillRepoView,
  TopicRepoChanges,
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

/** Gives a topic tag a repository (KOBE-1191); it decides the tag only once activated. */
export function addTopicRepo(body: AddTopicRepo): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(BASE, { method: "POST", json: body });
}

export function removeTopicRepo(repoId: string): Promise<ApiResult<void>> {
  return apiRequest(repoPath(repoId), { method: "DELETE" });
}

export function getTagChanges(repoId: string): Promise<ApiResult<TopicRepoChanges>> {
  return apiRequest(`${repoPath(repoId)}/tag-changes`);
}

/** Confirms exactly what `getTagChanges` showed, or nothing. */
export function activateTopicRepo(
  repoId: string,
  seen: { readonly commit: string; readonly lose: readonly string[] },
): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(`${repoPath(repoId)}/activate`, { method: "POST", json: seen });
}

export function checkSkillRepo(repoId: string): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(`${repoPath(repoId)}/check`, { method: "POST", json: {} });
}

/** The tag's skills may go to this address although anyone can read it (KOBE-1197). */
export function confirmPublicRepo(
  repoId: string,
  url: string,
): Promise<ApiResult<{ repo: SkillRepoView }>> {
  return apiRequest(`${repoPath(repoId)}/confirm-public`, { method: "POST", json: { url } });
}

/** Publishes the named packages, by hash: what the page showed, or nothing. */
export function updateFromSkillRepo(
  repoId: string,
  skills: readonly { readonly id: string; readonly packageHash: string }[],
): Promise<ApiResult<{ results: readonly SkillRepoUpdateResult[] }>> {
  return apiRequest(`${repoPath(repoId)}/update`, { method: "POST", json: { skills } });
}

/** The files against the Catalog's version, the commit they are from and what the scan flagged. */
export interface RepoSkillDiff extends VersionDiff {
  readonly commit: string;
  readonly findings: readonly RepoSkillFinding[];
}

/** Approves or rejects exactly the package and commit that were shown (KOBE-1192). */
export function reviewRepoSkill(
  repoId: string,
  entryId: string,
  verb: "approve" | "reject",
  seen: ReviewRepoSkill,
): Promise<ApiResult<{ skillId: string | null; repo: SkillRepoView }>> {
  return apiRequest(`${skillPath(repoId, entryId)}/${verb}`, { method: "POST", json: seen });
}

export function getRepoSkillDiff(
  repoId: string,
  entryId: string,
): Promise<ApiResult<RepoSkillDiff>> {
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
