/** Site console: gallery agents (`/v1/site`, site.gallery.manage). Responses arrive camelized. */
import type { OrbitEstimate } from "../../../agents/orbit-api";
import type { AgentMemorySetting, GalleryMetricsResponse } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";
import { revisionTag, type AgentSummary } from "../agents";
import type { AgentDetail, DefinitionBody } from "../team/agent-builder";
import type { TeamConnector } from "../team/connectors";
import type { TeamModels } from "../team/models";
import type { MyTeams } from "../../../teams";

const enc = encodeURIComponent;

export const GALLERY_PATH = "/v1/site/gallery/agents";

/**
 * Where a gallery agent stands against the repository definition (KOBE-494): Customized after a
 * site admin's first edit; `updateAvailable` once the repository moved on since.
 */
export interface GalleryState {
  readonly key: string | null;
  readonly generation: number | null;
  readonly customized: boolean;
  readonly customizedAt: string | null;
  readonly customizedBy: string | null;
  readonly customizedFromGeneration: number | null;
  readonly updateAvailable: boolean;
}

export interface GalleryAgentSummary extends AgentSummary {
  /** Absent from servers before KOBE-494. */
  readonly gallery?: GalleryState | null;
}

export interface GalleryAgentDetail extends AgentDetail {
  readonly gallery?: GalleryState | null;
}

export interface GalleryAgentSaved {
  readonly agent: GalleryAgentDetail;
}

/** One side of Compare: a definition as its agent file. */
export interface ComparedDefinition {
  readonly frontmatter: Record<string, unknown>;
  readonly prompt: string;
  readonly file: string;
}

export interface GalleryComparison {
  readonly gallery: GalleryState;
  readonly repository: (ComparedDefinition & { readonly generation: number }) | null;
  readonly current: (ComparedDefinition & { readonly version: number }) | null;
}

/** A published gallery version (newest first); `publishedBy` null: the repository seed. */
export interface GalleryVersion {
  readonly version: number;
  readonly publishedBy: string | null;
  readonly publishedAt: string;
  /** For a rollback or a memory change: the version it republished. */
  readonly republishedFrom?: number | null;
  /** The version's memory setting (KOBE-646); absent from servers before it (= `all`). */
  readonly memory?: AgentMemorySetting;
}

/** The site's models and active connectors the gallery agent editor offers. */
export interface GalleryBuilderOptions {
  readonly models: TeamModels;
  readonly connectors: readonly TeamConnector[];
}

/**
 * Site-wide usage per gallery agent over the last 30 days (KOBE-891): totals across every
 * Workspace, counts and timestamps only; cached by the server for up to a minute.
 */
export const getGalleryMetrics = (): Promise<ApiResult<GalleryMetricsResponse>> =>
  apiRequest(`${GALLERY_PATH}/metrics`);

/** Gallery agents come from the repo's definitions (KOBE-87); site admins may edit them (KOBE-494). */
export async function listGalleryAgents(): Promise<ApiResult<readonly GalleryAgentSummary[]>> {
  const res = await apiRequest<{ agents: GalleryAgentSummary[] }>(GALLERY_PATH);
  return res.ok ? { ...res, data: res.data.agents } : res;
}

export const getGalleryAgent = (id: string): Promise<ApiResult<GalleryAgentSaved>> =>
  apiRequest(`${GALLERY_PATH}/${enc(id)}`);

/** Saves the draft (If-Match: the revision shown); the first save marks the agent Customized. */
export const saveGalleryAgent = (
  agent: Pick<AgentSummary, "id" | "revision">,
  body: DefinitionBody,
): Promise<ApiResult<GalleryAgentSaved>> =>
  apiRequest(`${GALLERY_PATH}/${enc(agent.id)}`, {
    method: "PUT",
    json: body,
    ifMatch: revisionTag(agent),
    // A stale save (409 `stale_revision`) carries the current draft (KOBE-1030, AB-15).
    errorDetails: true,
  });

/**
 * Publishes the saved draft as a new immutable version (D19). A gallery version reaches every
 * Workspace, so where the site runs Orbit it needs a passing run first (KOBE-1033): name the
 * Workspace to run it in (`orbitTeamId`, answered 202 while it runs), or publish anyway with a
 * reason. A refusal keeps its details (failing cases).
 */
export const publishGalleryAgent = (
  agent: Pick<AgentSummary, "id" | "revision">,
  choice: {
    readonly orbitTeamId?: string;
    readonly override?: { readonly reason: string };
    readonly rerun?: boolean;
    /** The Site admin saw the Orbit estimate and confirms the run (KOBE-1038, AB-20). */
    readonly confirmOrbit?: true;
  } = {},
): Promise<
  ApiResult<
    | { readonly agent: GalleryAgentDetail; readonly version: GalleryVersion }
    | { readonly eval: { readonly id: string; readonly status: string } }
  >
> =>
  apiRequest(`${GALLERY_PATH}/${enc(agent.id)}/publish`, {
    method: "POST",
    ifMatch: revisionTag(agent),
    ...(Object.keys(choice).length > 0 ? { json: choice } : {}),
    errorDetails: true,
  });

/**
 * What an Orbit run of the gallery draft in Workspace `teamId` would cost (KOBE-1038, AB-20):
 * Publish…'s plan for that Workspace, its `orbit.estimate` (null when no run would start).
 */
export async function getGalleryOrbitEstimate(
  agentId: string,
  teamId: string,
): Promise<ApiResult<OrbitEstimate | null>> {
  const res = await apiRequest<{ readonly orbit: { readonly estimate?: OrbitEstimate | null } }>(
    `${GALLERY_PATH}/${enc(agentId)}/publish-plan?orbitTeamId=${enc(teamId)}`,
  );
  return res.ok ? { ok: true, status: res.status, data: res.data.orbit.estimate ?? null } : res;
}

/** Codes of a gallery publish the Orbit dialog answers (KOBE-1033). */
export const GALLERY_ORBIT_CODES: ReadonlySet<string> = new Set([
  "orbit_team_required",
  "orbit_below_minimum",
  // No Orbit evaluator on the site (Chris 2026-12-20): only Publish anyway is offered.
  "orbit_unavailable",
]);

export async function listGalleryVersions(
  id: string,
): Promise<ApiResult<readonly GalleryVersion[]>> {
  const res = await apiRequest<{ versions: GalleryVersion[] }>(
    `${GALLERY_PATH}/${enc(id)}/versions`,
  );
  return res.ok ? { ...res, data: res.data.versions } : res;
}

/** One published version (`GET …/{id}/versions/{n}`), for its memory setting (KOBE-646). */
export const getGalleryVersion = (
  id: string,
  version: number,
): Promise<ApiResult<{ readonly version: GalleryVersion }>> =>
  apiRequest(`${GALLERY_PATH}/${enc(id)}/versions/${version}`);

/** Changes the memory setting: the current version republished with `memory` (KOBE-646). */
export const setGalleryAgentMemory = (
  id: string,
  memory: AgentMemorySetting,
): Promise<ApiResult<{ readonly agent: GalleryAgentDetail; readonly version: GalleryVersion }>> =>
  apiRequest(`${GALLERY_PATH}/${enc(id)}/memory`, { method: "POST", json: { memory } });

export const compareGalleryAgent = (id: string): Promise<ApiResult<GalleryComparison>> =>
  apiRequest(`${GALLERY_PATH}/${enc(id)}/compare`);

/** Re-attaches the agent to the repository definition, published as a new version. */
export const resetGalleryAgent = (id: string): Promise<ApiResult<GalleryAgentSaved>> =>
  apiRequest(`${GALLERY_PATH}/${enc(id)}/reset`, { method: "POST" });

export const getGalleryBuilderOptions = (): Promise<ApiResult<GalleryBuilderOptions>> =>
  apiRequest(`${GALLERY_PATH}/builder-options`);

export function galleryExportHref(id: string): string {
  return `${GALLERY_PATH}/${enc(id)}/export`;
}

/** Starts the eval of an agent's current version in `teamId` (a team the caller belongs to); 202. */
/**
 * Runs a gallery agent's score eval in `teamId`. Unconfirmed, the server answers 409
 * `orbit_confirm_required` with the `estimate` (KOBE-1038, AB-20); confirmed, it starts (202).
 */
export function runGalleryEval(
  id: string,
  teamId: string,
  confirmOrbit = false,
): Promise<ApiResult<{ message: string }>> {
  return apiRequest(`${GALLERY_PATH}/${enc(id)}/eval`, {
    method: "POST",
    json: confirmOrbit ? { teamId, confirmOrbit: true } : { teamId },
    errorDetails: true,
  });
}

/** The teams the caller may run an eval in. */
export function listMyTeamsForEval(): Promise<ApiResult<MyTeams>> {
  return apiRequest("/v1/me/teams");
}
