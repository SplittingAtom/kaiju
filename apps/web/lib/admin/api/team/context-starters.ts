/**
 * Suggestions for attachments (context-aware starters, KOBE-1002, spec smart-starters §7.3
 * "Settings and the member's hide"): the Workspace switch (on unless turned off; read by any
 * member, changed by Workspace admins with team.models.manage) and each member's own hide.
 * Responses arrive camelized.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

export interface ContextStartersSettings {
  readonly enabled: boolean;
  /** The Site allows them (a Site admin's setting; allowed by default). */
  readonly siteAllowed: boolean;
  /** Both on: members get the chips unless they hid them. */
  readonly active: boolean;
}

export interface ContextStartersHide {
  readonly hidden: boolean;
  /** The Site allows them and the Workspace has them on. */
  readonly active: boolean;
}

const BASE = "/v1/team/context-starters";

export const getContextStartersSettings = (
  teamId: string,
): Promise<ApiResult<ContextStartersSettings>> => apiRequest(BASE, { teamId });

export const putContextStartersEnabled = (
  teamId: string,
  enabled: boolean,
): Promise<ApiResult<ContextStartersSettings>> =>
  apiRequest(BASE, { method: "PUT", json: { enabled }, teamId });

export const getContextStartersHide = (teamId: string): Promise<ApiResult<ContextStartersHide>> =>
  apiRequest(`${BASE}/hide`, { teamId });

export const putContextStartersHide = (
  teamId: string,
  hidden: boolean,
): Promise<ApiResult<ContextStartersHide>> =>
  apiRequest(`${BASE}/hide`, { method: "PUT", json: { hidden }, teamId });
