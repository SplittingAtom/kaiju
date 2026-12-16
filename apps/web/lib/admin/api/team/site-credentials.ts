/**
 * A member's own Site credentials (`/v1/site-credentials`, KOBE-934): one API key or OAuth sign-in
 * per connector, used in every Workspace that enables the connector for them unless that Workspace
 * has its own credential for them (`/v1/connector-grants`) or forbids Site credentials. Secrets go
 * in on PUT and never come back; responses carry a masked hint and timestamps only. The Workspace
 * header goes with each call: the server checks the connector against the member's Workspaces, and
 * promote copies the credential of the active Workspace.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/site-credentials";
const enc = encodeURIComponent;

export interface SiteCredential {
  readonly connectorId: string;
  /** Masked: at most the last four characters of a long key. */
  readonly hint: string;
  readonly kind: "api_key" | "oauth";
  /** OAuth: when the access token runs out (Kaiju renews it when it can); null for API keys. */
  readonly expiresAt: string | null;
  /** OAuth: Kaiju holds a refresh token, so a past `expiresAt` is not an expired sign-in. */
  readonly refreshable: boolean;
  /** OAuth: a tool call needed permissions this sign-in lacks (KOBE-1014); older servers omit it. */
  readonly moreAccess?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export async function listSiteCredentials(
  teamId: string,
): Promise<ApiResult<readonly SiteCredential[]>> {
  const res = await apiRequest<{ credentials: readonly SiteCredential[] }>(BASE, { teamId });
  return res.ok ? { ...res, data: res.data.credentials } : res;
}

/** Sets or replaces the caller's Site key (201 new, 200 replaced); the result has the hint only. */
export async function saveSiteCredential(
  teamId: string,
  connectorId: string,
  apiKey: string,
): Promise<ApiResult<SiteCredential>> {
  const res = await apiRequest<{ credential: SiteCredential }>(`${BASE}/${enc(connectorId)}`, {
    method: "PUT",
    json: { api_key: apiKey },
    teamId,
  });
  return res.ok ? { ...res, data: res.data.credential } : res;
}

export const removeSiteCredential = (
  teamId: string,
  connectorId: string,
): Promise<ApiResult<unknown>> =>
  apiRequest(`${BASE}/${enc(connectorId)}`, { method: "DELETE", teamId });

/**
 * Copies the caller's API key in the active Workspace to Site level, re-sealed (spec §7); the
 * Workspace copy stays until the member removes it. An OAuth sign-in is moved: the server removes
 * the Workspace copy.
 */
export async function promoteToSite(
  teamId: string,
  connectorId: string,
): Promise<ApiResult<SiteCredential>> {
  const res = await apiRequest<{ credential: SiteCredential }>(
    `${BASE}/${enc(connectorId)}/promote`,
    { method: "POST", teamId },
  );
  return res.ok ? { ...res, data: res.data.credential } : res;
}

/** Starts a Site-level OAuth sign-in; the result is the authorization server's URL. */
export async function startSiteOauth(
  teamId: string,
  connectorId: string,
): Promise<ApiResult<string>> {
  const res = await apiRequest<{ authorizationUrl: string }>(
    `${BASE}/${enc(connectorId)}/oauth/start`,
    { method: "POST", json: {}, teamId },
  );
  return res.ok ? { ...res, data: res.data.authorizationUrl } : res;
}
