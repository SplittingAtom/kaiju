/** Skills QuickSetup (KOBE-993): Site admins only, while Setup mode is on. Responses arrive camelized. */
import { apiRequest, type ApiResult } from "../api/client";

const BASE = "/v1/site/skills/quick-setup";

export type Column = "catalog" | "team" | "mine";
export type Verdict = "pass" | "caution" | "block";
export type TeamAccess = "required" | "default_on" | "available" | "hidden";

export interface TileRef {
  readonly kind: "catalog" | "team_install" | "team_skill" | "personal";
  readonly skillId: string;
}

export interface Tile {
  readonly ref: TileRef;
  readonly name: string;
  readonly description: string;
  readonly semver: string | null;
  readonly verdict: Verdict | null;
  readonly access: TeamAccess | null;
  readonly pinMode: "pinned" | "within_major" | "latest" | null;
  readonly hasManifest: boolean;
  readonly state: "active" | "deprecated" | "pending_review" | null;
}

export interface QuickSetupStatus {
  readonly on: boolean;
  readonly until: string | null;
}

export interface QuickSetupTeam {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly member: boolean;
}

export interface Columns {
  readonly catalog: readonly Tile[];
  readonly team: readonly Tile[] | null;
  readonly mine: readonly Tile[];
}

export interface ManifestFields {
  readonly summary: string;
  readonly version: string;
  readonly license: string;
  readonly changelog: string;
}

export interface Change {
  readonly id: string;
  readonly op: "add" | "move" | "remove";
  readonly ref: TileRef;
  readonly to?: Column;
  readonly access?: TeamAccess;
  readonly acknowledged?: string;
  readonly manifest?: ManifestFields;
}

export interface Finding {
  readonly severity: "caution" | "block";
  readonly rule: string;
  readonly file: string;
  readonly line: number | null;
  readonly message: string;
}

export interface PreviewItem {
  readonly id: string;
  readonly op: Change["op"];
  readonly name: string;
  readonly from: Column;
  readonly to: Column | null;
  readonly verdict: Verdict | null;
  readonly findings: readonly Finding[];
  readonly findingsDigest: string | null;
  readonly manifest: { readonly generated: boolean; readonly fields: ManifestFields } | null;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

export interface ApplyResult {
  readonly id: string;
  readonly ok: boolean;
  readonly code: string;
  readonly message: string;
}

export interface ChangeBody {
  readonly teamId?: string;
  readonly changes: readonly Change[];
}

export function getQuickSetupStatus(): Promise<ApiResult<QuickSetupStatus>> {
  return apiRequest(`${BASE}/status`);
}

export function getQuickSetupTeams(): Promise<
  ApiResult<{ readonly teams: readonly QuickSetupTeam[] }>
> {
  return apiRequest(`${BASE}/teams`);
}

export function getQuickSetupColumns(teamId?: string): Promise<ApiResult<Columns>> {
  const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
  return apiRequest(`${BASE}/columns${query}`);
}

export function previewQuickSetup(
  body: ChangeBody,
  signal?: AbortSignal,
): Promise<ApiResult<{ readonly changes: readonly PreviewItem[] }>> {
  return apiRequest(`${BASE}/preview`, { method: "POST", json: body, signal });
}

export function applyQuickSetup(
  body: ChangeBody,
): Promise<ApiResult<{ readonly results: readonly ApplyResult[] }>> {
  return apiRequest(`${BASE}/apply`, { method: "POST", json: body });
}

/** Setup mode is off (409 `setup_mode_off`). */
export function isSetupModeOff(error: { readonly code: string }): boolean {
  return error.code === "setup_mode_off";
}
