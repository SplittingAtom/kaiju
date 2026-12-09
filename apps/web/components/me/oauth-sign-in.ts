"use client";

import {
  browserNavigation,
  isAuthorizationUrl,
  startOauthConnect,
  type ConnectorGrant,
} from "../../lib/admin/api/team/connector-grants";
import type { ApiResult } from "../../lib/api/client";
import type { Mutation } from "../admin/use-resource";

/** A member's OAuth sign-in for one connector, as My connectors shows it (KOBE-835). */
export type OauthState = "not_connected" | "connected" | "expired";

/** The fields of a Workspace grant or a Site credential (KOBE-934) that say whether it works. */
type OauthFacts = Pick<ConnectorGrant, "kind" | "expiresAt" | "refreshable">;

export function oauthStateOf(grant: OauthFacts | null, now: Date = new Date()): OauthState {
  // A grant of another kind (an API key from before the connector moved to OAuth) is no sign-in.
  if (grant === null || (grant.kind !== undefined && grant.kind !== "oauth")) {
    return "not_connected";
  }
  // The access token running out is routine while Kaiju can renew it (refreshable): still connected.
  const ranOut = grant.expiresAt ? new Date(grant.expiresAt).getTime() <= now.getTime() : false;
  return ranOut && grant.refreshable !== true ? "expired" : "connected";
}

/**
 * Starts a sign-in flow and sends the browser to the authorization server; errors (422, 429, 502,
 * 503) show the server's own sentence through the shared mutation. False when it did not go.
 */
export async function startSignIn(
  mutation: Mutation,
  start: () => Promise<ApiResult<string>>,
): Promise<boolean> {
  let target: string | null = null;
  const done = await mutation.run(start, (url) => {
    target = isAuthorizationUrl(url) ? url : null;
    return target === null ? "The connector's sign-in page could not be opened." : null;
  });
  if (!done || target === null) return false;
  browserNavigation.assign(target);
  return true;
}

/** Connects the caller's own account in a Workspace (`/v1/connector-grants/{id}/oauth/start`). */
export const connectAccount = (
  mutation: Mutation,
  teamId: string,
  connectorId: string,
  returnTo: "me" | "site" = "me",
): Promise<boolean> =>
  startSignIn(mutation, () => startOauthConnect(teamId, connectorId, returnTo));
