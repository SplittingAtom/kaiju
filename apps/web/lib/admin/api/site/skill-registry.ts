/**
 * Site console: Registry settings (`/v1/site/skills/registry/settings`,
 * site.skills.catalog.manage; KOBE-330, SK20, SK21). Responses arrive camelized.
 */
import type {
  RegistrySettings,
  RegistrySettingsUpdate,
  RegistryTeamCreate,
  BackedUpSkills,
  SkillBackupUpdate,
  SkillRestoreResult,
  SkillMirrorStatus,
} from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";

export type { RegistrySettings, RegistrySettingsUpdate };

const PATH = "/v1/site/skills/registry/settings";

export function getRegistrySettings(): Promise<ApiResult<RegistrySettings>> {
  return apiRequest(PATH);
}

export function putRegistrySettings(
  update: RegistrySettingsUpdate,
): Promise<ApiResult<RegistrySettings>> {
  return apiRequest(PATH, { method: "PUT", json: update });
}

/** Kaiju creates the dedicated Registry team (never an existing team; KOBE-330 review). */
export function createRegistryTeam(
  input: RegistryTeamCreate,
): Promise<ApiResult<RegistrySettings>> {
  return apiRequest("/v1/site/skills/registry/team", { method: "POST", json: input });
}

export type { SkillMirrorStatus } from "@kaiju/protocol";

const MIRROR_PATH = "/v1/site/skills/registry/mirror";

/** The Catalog's backup to git (KOBE-343): pushed, pending, failing, and what blocks it. */
export function getSkillMirrorStatus(): Promise<ApiResult<SkillMirrorStatus>> {
  return apiRequest(MIRROR_PATH);
}

/** Saves the backup's repository, switch and token together (KOBE-1193); the token is write-only. */
export function putSkillBackup(backup: SkillBackupUpdate): Promise<ApiResult<{ saved: true }>> {
  return apiRequest(MIRROR_PATH, { method: "PUT", json: backup });
}

/** Says that a public repository is fine, before the first push to it. */
export function confirmPublicBackup(url: string): Promise<ApiResult<{ confirmed: true }>> {
  return apiRequest(`${MIRROR_PATH}/confirm-public`, { method: "POST", json: { url } });
}

/** Makes every failed version due now (audited). */
export function retrySkillMirror(): Promise<ApiResult<{ versions: number }>> {
  return apiRequest(`${MIRROR_PATH}/retry`, { method: "POST", json: {} });
}

/** The skills in the Catalog's backup, and the chosen ones as the caller's drafts (KOBE-1195). */
export function listCatalogBackupSkills(): Promise<ApiResult<BackedUpSkills>> {
  return apiRequest("/v1/site/skills/registry/mirror/skills");
}

export function restoreCatalogBackupSkills(
  teamId: string,
  names: readonly string[],
): Promise<ApiResult<SkillRestoreResult>> {
  return apiRequest("/v1/site/skills/registry/mirror/restore", {
    method: "POST",
    json: { names },
    teamId,
  });
}
