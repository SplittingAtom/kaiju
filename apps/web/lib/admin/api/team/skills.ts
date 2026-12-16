/** Team console: skill bundles (`/v1/skills`, KOBE-78/83). Every call names the team. */
import { apiDownload, apiRequest, type ApiResult } from "../../../api/client";

const enc = encodeURIComponent;

export type SkillScope = "team" | "personal";

export interface SkillSummary {
  readonly id: string;
  readonly scope: SkillScope;
  readonly slug: string;
  readonly description: string;
  /** Sequence number of the latest version (paths and downloads use it). */
  readonly latestVersion: number;
  /** MAJOR.MINOR.PATCH of the latest version (KOBE-308): what the UI shows. */
  readonly latestSemver: string;
  readonly ownerUserId: string | null;
  /** Archived team skills (KOBE-996): hidden from new use. Absent from older servers. */
  readonly archivedAt?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SkillVersionInfo {
  readonly version: number;
  readonly semver: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly fileCount: number;
  readonly uploadedAt: string;
}

export interface SkillSaved {
  readonly skill: SkillSummary;
  readonly version: SkillVersionInfo;
}

/** Team and personal skills the caller can see, or only one scope. */
export async function listSkills(
  teamId: string,
  scope?: SkillScope,
): Promise<ApiResult<readonly SkillSummary[]>> {
  const res = await apiRequest<{ skills: SkillSummary[] }>(
    scope ? `/v1/skills?scope=${scope}` : "/v1/skills",
    { teamId },
  );
  return res.ok ? { ...res, data: res.data.skills } : res;
}

/** A saved version as the versions list serves it: who saved it (KOBE-459's history). */
export interface SkillVersionSaved {
  readonly seq: number;
  readonly semver: string;
  readonly uploadedBy: string;
}

/** A skill's saved versions (`GET /v1/skills/:id/versions`), newest first. */
export async function listSkillVersions(
  teamId: string,
  id: string,
): Promise<ApiResult<readonly SkillVersionSaved[]>> {
  const res = await apiRequest<{ versions: SkillVersionSaved[] }>(
    `/v1/skills/${enc(id)}/versions`,
    { teamId },
  );
  return res.ok ? { ...res, data: res.data.versions } : res;
}

export async function getSkill(teamId: string, id: string): Promise<ApiResult<SkillSummary>> {
  const res = await apiRequest<{ skill: SkillSummary }>(`/v1/skills/${enc(id)}`, { teamId });
  return res.ok ? { ...res, data: res.data.skill } : res;
}

export function downloadSkillBundle(
  teamId: string,
  id: string,
  version: number,
): Promise<ApiResult<Uint8Array>> {
  return apiDownload(`/v1/skills/${enc(id)}/versions/${version}/bundle`, { teamId });
}

/**
 * A version's portable export (KOBE-345): its SKILL.md and files under one `<name>/` folder,
 * with `evals/` when asked; for `.agents/skills/` or a Pi `--skill` folder.
 */
export function exportSkillVersion(
  teamId: string,
  id: string,
  version: number,
  evals: boolean,
): Promise<ApiResult<Uint8Array>> {
  return apiDownload(
    `/v1/skills/${enc(id)}/versions/${version}/export?format=${evals ? "portable_evals" : "portable"}`,
    { teamId },
  );
}

/** Uploads a zip as the next version of the skill its SKILL.md names. */
export function uploadSkillZip(
  teamId: string,
  scope: SkillScope,
  zip: Uint8Array,
): Promise<ApiResult<SkillSaved>> {
  return apiRequest(`/v1/skills?scope=${scope}`, {
    method: "POST",
    raw: { body: zip, contentType: "application/zip" },
    teamId,
  });
}

/** An agent a team skill reaches, or one the caller may add it to (KOBE-297). */
export interface SkillReachAgent {
  readonly id: string;
  readonly scope: "team" | "personal" | "gallery";
  readonly slug: string;
  readonly name: string;
  /** How its runs get the skill now: named by its current version, by the offer, or not. */
  readonly via: "named" | "offer" | null;
  readonly exclusive: boolean;
  /** Its draft names the skill (runs get it once that is published). */
  readonly inDraft: boolean;
  readonly canEdit: boolean;
}

/** A team skill's access mode (KOBE-316, SK25). */
export type SkillAccess = "available" | "default_on" | "required" | "hidden";

export interface SkillReach {
  readonly offerToAll: boolean;
  /** On by default and Required reach agents without naming; Required also exclusive ones. */
  readonly access: SkillAccess;
  /** A version is approved: without one no agent gets the skill. */
  readonly approved: boolean;
  readonly agents: readonly SkillReachAgent[];
}

/** Which agents a team skill reaches (`GET /v1/skills/{id}/reach`). */
export function getSkillReach(teamId: string, id: string): Promise<ApiResult<SkillReach>> {
  return apiRequest(`/v1/skills/${enc(id)}/reach`, { teamId });
}

export interface SkillAccessChange {
  readonly access: SkillAccess;
  /** Required team skills and installs now (the console warns from 5). */
  readonly requiredCount: number;
  readonly warning?: "many_required";
}

/** The access mode (Builders; Required is Team admins only). */
export function setSkillAccess(
  teamId: string,
  id: string,
  access: SkillAccess,
): Promise<ApiResult<SkillAccessChange>> {
  return apiRequest(`/v1/skills/${enc(id)}/access`, { method: "PUT", json: { access }, teamId });
}

export interface SkillUsage {
  readonly uses: number;
  readonly lastUsedAt: string | null;
  /** Null id and name: runs with no agent, or an agent the caller can't see. */
  readonly agents: readonly {
    readonly agentId: string | null;
    readonly scope: "team" | "personal" | "gallery" | null;
    readonly name: string | null;
    readonly uses: number;
  }[];
}

/** How often runs in this team used the skill (owners and team admins). */
export function getSkillUsage(teamId: string, id: string): Promise<ApiResult<SkillUsage>> {
  return apiRequest(`/v1/skills/${enc(id)}/usage`, { teamId });
}

/** A Catalog skill installed where a team skill's name was freed (KOBE-996). */
export interface DefaultSkillInstalled {
  readonly name: string;
  readonly semver: string;
}

export interface SkillLifecycleChange {
  readonly skill: SkillSummary;
  readonly defaultSkillInstalled?: DefaultSkillInstalled | null;
}

/** Archive a team skill (Workspace admins, KOBE-996). */
export function archiveSkill(teamId: string, id: string): Promise<ApiResult<SkillLifecycleChange>> {
  return apiRequest(`/v1/skills/${enc(id)}/archive`, { method: "POST", json: {}, teamId });
}

export function unarchiveSkill(
  teamId: string,
  id: string,
): Promise<ApiResult<SkillLifecycleChange>> {
  return apiRequest(`/v1/skills/${enc(id)}/unarchive`, { method: "POST", json: {}, teamId });
}

export function renameSkill(
  teamId: string,
  id: string,
  name: string,
): Promise<ApiResult<SkillLifecycleChange>> {
  return apiRequest(`/v1/skills/${enc(id)}/name`, { method: "PUT", json: { name }, teamId });
}

/** The Catalog skill an approved promotion of a team skill became, with its newest version. */
export interface CatalogCopy {
  readonly skillId: string;
  readonly name: string;
  readonly semver: string;
}

export interface SkillLifecycleView {
  readonly catalogCopy: CatalogCopy | null;
  /** The Default Catalog skill that takes this name if Archive or Rename frees it. */
  readonly freedNameDefault: DefaultSkillInstalled | null;
}

export function getSkillLifecycle(
  teamId: string,
  id: string,
): Promise<ApiResult<SkillLifecycleView>> {
  return apiRequest(`/v1/skills/${enc(id)}/catalog-copy`, { teamId });
}

export interface SkillReplaced {
  readonly skill: SkillSummary;
  readonly install: CatalogCopy & { readonly pinMode: "latest"; readonly access: SkillAccess };
}

/** Archive the team copy and install its Catalog version with the same access, tracking latest. */
export function replaceWithCatalog(teamId: string, id: string): Promise<ApiResult<SkillReplaced>> {
  return apiRequest(`/v1/skills/${enc(id)}/replace-with-catalog`, {
    method: "POST",
    json: {},
    teamId,
  });
}

/** What Delete's confirmation names (KOBE-992): the skill, its versions and who uses it. */
export interface SkillDeletePreview {
  readonly slug: string;
  readonly archived: boolean;
  readonly access: SkillAccess;
  /** Every saved version's semver, newest first; they are kept for history. */
  readonly versions: readonly string[];
  readonly membersOn: number;
  readonly membersOff: number;
  /** A promotion to the Site Catalog is open: Delete is refused until it is decided. */
  readonly promotionOpen: boolean;
  readonly agents: readonly {
    readonly id: string;
    readonly name: string;
    readonly via: "named" | "offer" | null;
    readonly inDraft: boolean;
  }[];
}

export function getSkillDeletePreview(
  teamId: string,
  id: string,
): Promise<ApiResult<SkillDeletePreview>> {
  return apiRequest(`/v1/skills/${enc(id)}/delete-preview`, { teamId });
}

/** Delete (retire) a team skill (Workspace admins, KOBE-992); restorable for 30 days. */
export function deleteSkill(
  teamId: string,
  id: string,
): Promise<ApiResult<{ readonly defaultSkillInstalled?: DefaultSkillInstalled | null }>> {
  return apiRequest(`/v1/skills/${enc(id)}`, { method: "DELETE", teamId });
}

/** A team skill deleted in the last 30 days (KOBE-992). */
export interface DeletedSkill {
  readonly id: string;
  readonly slug: string;
  readonly description: string;
  readonly latestSemver: string | null;
  readonly deletedAt: string;
  readonly restoreUntil: string;
  /** Another skill holds the name: Restore is refused until it is renamed or removed. */
  readonly nameTaken: boolean;
}

export async function listDeletedSkills(
  teamId: string,
): Promise<ApiResult<readonly DeletedSkill[]>> {
  const res = await apiRequest<{ skills: DeletedSkill[] }>("/v1/skills/deleted", { teamId });
  return res.ok ? { ...res, data: res.data.skills } : res;
}

/** Restore a deleted team skill: it comes back archived (KOBE-992). */
export function restoreSkill(
  teamId: string,
  id: string,
): Promise<ApiResult<{ readonly skill: SkillSummary | null }>> {
  return apiRequest(`/v1/skills/deleted/${enc(id)}/restore`, { method: "POST", json: {}, teamId });
}
