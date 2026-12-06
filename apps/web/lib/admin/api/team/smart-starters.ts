/**
 * Smart Starters (spec docs/specs/smart-starters.md): the Workspace switch, the admin's preview and
 * curation (KOBE-896; read and change: team.models.manage), and each member's own opt-out (any
 * member). Responses arrive camelized.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

export interface SmartStartersSettings {
  readonly enabled: boolean;
  /** The Site allows Smart Starters (a Site admin's setting; allowed by default). */
  readonly siteAllowed: boolean;
  /** Both on: chips are served and the nightly refresh runs. */
  readonly active: boolean;
}

export type RefreshFailureReason =
  | "inactive"
  | "busy"
  | "no_carrier"
  | "no_model"
  | "budget"
  | "unavailable"
  | "call_failed"
  | "unreadable_reply";

export interface LastRefresh {
  readonly trigger: "nightly" | "on_demand";
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly ok: boolean;
  readonly reason?: RefreshFailureReason;
  readonly starters?: number;
  readonly resources?: number;
}

export interface PreviewStarter {
  readonly id: string;
  readonly origin: "generated" | "admin";
  readonly label: string;
  readonly prompt: string;
  readonly memberCount: number | null;
  readonly pinned: boolean;
  readonly hidden: boolean;
  readonly generatedAt: string | null;
  readonly createdAt: string;
}

export interface PreviewResource {
  readonly id: string;
  readonly kind: "project" | "project_file" | "connector";
  readonly name: string | null;
  readonly detail: string | null;
  readonly useCount: number;
  readonly memberCount: number;
  readonly lastUsedAt: string;
}

export interface SmartStartersPreview {
  readonly settings: SmartStartersSettings;
  readonly lastRefresh: LastRefresh | null;
  readonly starters: readonly PreviewStarter[];
  readonly resources: readonly PreviewResource[];
}

export interface RefreshCounts {
  readonly topics: number;
  readonly starters: number;
  readonly dropped: number;
  readonly hidden: number;
  readonly removed: number;
  readonly resources: number;
}

const BASE = "/v1/team/smart-starters";

export const getSmartStartersPreview = (teamId: string): Promise<ApiResult<SmartStartersPreview>> =>
  apiRequest(`${BASE}/preview`, { teamId });

export const putSmartStartersEnabled = (
  teamId: string,
  enabled: boolean,
): Promise<ApiResult<SmartStartersSettings>> =>
  apiRequest(BASE, { method: "PUT", json: { enabled }, teamId });

export const refreshSmartStarters = (teamId: string): Promise<ApiResult<RefreshCounts>> =>
  apiRequest(`${BASE}/refresh`, { method: "POST", teamId });

export const setSmartStarterHidden = (
  teamId: string,
  id: string,
  hidden: boolean,
): Promise<ApiResult<PreviewStarter>> =>
  apiRequest(`${BASE}/starters/${encodeURIComponent(id)}/hidden`, {
    method: "PUT",
    json: { hidden },
    teamId,
  });

export const createSmartStarter = (
  teamId: string,
  text: { readonly label: string; readonly prompt?: string },
): Promise<ApiResult<PreviewStarter>> =>
  apiRequest(`${BASE}/starters`, {
    method: "POST",
    json: text.prompt ? { label: text.label, prompt: text.prompt } : { label: text.label },
    teamId,
  });

export const deleteSmartStarter = (
  teamId: string,
  id: string,
): Promise<ApiResult<PreviewStarter>> =>
  apiRequest(`${BASE}/starters/${encodeURIComponent(id)}`, { method: "DELETE", teamId });

export const getSmartStartersOptOut = (
  teamId: string,
): Promise<ApiResult<{ readonly optedOut: boolean }>> => apiRequest(`${BASE}/opt-out`, { teamId });

export const putSmartStartersOptOut = (
  teamId: string,
  optedOut: boolean,
): Promise<ApiResult<{ readonly optedOut: boolean }>> =>
  apiRequest(`${BASE}/opt-out`, { method: "PUT", json: { opted_out: optedOut }, teamId });

/** The workspace switch with the Site setting (any member may read it). */
export const getSmartStartersSettings = (
  teamId: string,
): Promise<ApiResult<SmartStartersSettings>> => apiRequest(BASE, { teamId });
