/**
 * Workspace console: connector resources (KOBE-1119 server, KOBE-1122 UI; CR-3;
 * `/v1/connector-resources`). Each connector the Workspace enabled, with the Site switch (a Site
 * admin lets agents read its resources, CR-1) and the Workspace's own switch, on by default:
 * a Workspace admin (`team.connectors.manage`) can turn resources off for the Workspace.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/connector-resources";

export interface TeamConnectorResources {
  readonly connectorId: string;
  readonly connectorName: string;
  /** The Site switch: nothing is offered while it is off. */
  readonly siteEnabled: boolean;
  /** The Workspace's own switch (on by default). */
  readonly enabled: boolean;
}

export async function listTeamConnectorResources(
  teamId: string,
): Promise<ApiResult<readonly TeamConnectorResources[]>> {
  const res = await apiRequest<{ connectors: readonly TeamConnectorResources[] }>(BASE, {
    teamId,
  });
  return res.ok ? { ...res, data: res.data.connectors } : res;
}

export const setTeamConnectorResources = (
  teamId: string,
  connectorId: string,
  enabled: boolean,
): Promise<ApiResult<{ readonly enabled: boolean }>> =>
  apiRequest(`${BASE}/${encodeURIComponent(connectorId)}`, {
    method: "PUT",
    json: { enabled },
    teamId,
  });
