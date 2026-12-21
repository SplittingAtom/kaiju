/**
 * The agent rosters (KOBE-566 server, spec agents-roster AR16): the Agents page's tab reads and
 * the assign, propose, withdraw and roster-admin writes. Every call names the active team. The
 * rows say what the viewer may do (`row.actions`); the server checks every write again.
 */
import type {
  AgentAdoptResponse,
  AgentRosterEntryResponse,
  AgentRosterPage,
  AgentRosterTab,
  AgentRosterTarget,
  AgentRosterUpdateResponse,
  AgentVersionRuleInput,
  ForkAgentRequest,
  TeamDefaultAgent,
  UpdateAgentRosterEntryRequest,
} from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";
import type { AgentSaved } from "../admin/api/agents";

const enc = encodeURIComponent;

/** One page of a tab, ordered by (name, id); `cursor` is the previous page's `nextCursor`. */
export function listRoster(
  teamId: string,
  tab: AgentRosterTab,
  cursor?: string | null,
): Promise<ApiResult<AgentRosterPage>> {
  const query = new URLSearchParams({ tab });
  if (cursor) query.set("cursor", cursor);
  return apiRequest<AgentRosterPage>(`/v1/agents/roster?${query.toString()}`, { teamId });
}

/** Assigns the agent (201, `active`) or proposes it (202, `proposed`): `res.status` tells which. */
export function assignAgent(
  teamId: string,
  agentId: string,
  target: AgentRosterTarget,
  versionRule?: AgentVersionRuleInput,
): Promise<ApiResult<AgentRosterEntryResponse>> {
  return apiRequest(`/v1/agents/${enc(agentId)}/assignments`, {
    method: "POST",
    json: versionRule === undefined ? { target } : { target, versionRule },
    teamId,
    // A 409 `orbit_check_required` names the version to run Orbit on (KOBE-1033, KOBE-1038).
    errorDetails: true,
  });
}

/**
 * The owner withdraws the agent (or its proposal) from a roster. `fromTeamId` names a team roster
 * other than the active team's (one the owner has left).
 */
export function withdrawAgent(
  teamId: string,
  agentId: string,
  target: AgentRosterTarget,
  fromTeamId?: string,
): Promise<ApiResult<AgentRosterEntryResponse>> {
  const query = fromTeamId ? `?teamId=${enc(fromTeamId)}` : "";
  return apiRequest(`/v1/agents/${enc(agentId)}/assignments/${target}${query}`, {
    method: "DELETE",
    teamId,
  });
}

/**
 * A roster admin's write: approve, decline, pin, update, remove, suspend or resume, on the team
 * roster (team admins) or the site roster (site admins).
 */
export function updateRosterEntry(
  teamId: string,
  roster: AgentRosterTarget,
  agentId: string,
  body: UpdateAgentRosterEntryRequest,
): Promise<ApiResult<AgentRosterUpdateResponse>> {
  return apiRequest(`/v1/${roster}/agent-roster/${enc(agentId)}`, {
    method: "PUT",
    json: body,
    teamId,
  });
}

/** What a fork answers: the copy (its draft) and the team it is bound to (AR8), or null. */
export interface ForkedAgent extends AgentSaved {
  readonly boundTeamId: string | null;
}

/**
 * Fork (KOBE-568 route, KOBE-571 dialog): the copy is always the forker's own personal agent (AR8),
 * bound to the team when the source is team content. `name` and `slug` are sent only when the
 * forker changed them (the server picks a free slug from the source's otherwise).
 */
export function forkAgent(
  teamId: string,
  agentId: string,
  body: Pick<ForkAgentRequest, "name" | "slug"> = {},
): Promise<ApiResult<ForkedAgent>> {
  return apiRequest(`/v1/agents/${enc(agentId)}/fork`, { method: "POST", json: body, teamId });
}

/** The team's default agent for new threads with the roster's choices (KOBE-571, §7.7). */
export function getTeamDefaultAgent(teamId: string): Promise<ApiResult<TeamDefaultAgent>> {
  return apiRequest("/v1/team/default-agent", { teamId });
}

/** Team admins: choose the default agent from the roster, or null for the site default. */
export function setTeamDefaultAgent(
  teamId: string,
  agentId: string | null,
): Promise<ApiResult<TeamDefaultAgent>> {
  return apiRequest("/v1/team/default-agent", { method: "PUT", json: { agentId }, teamId });
}

/**
 * A roster admin adopts an entry (KOBE-568, AR10): the published version becomes a team-owned
 * agent (team roster) or a site-owned gallery agent (site roster); the entry is removed.
 */
export function adoptRosterEntry(
  teamId: string,
  roster: AgentRosterTarget,
  agentId: string,
): Promise<ApiResult<AgentAdoptResponse>> {
  return apiRequest(`/v1/${roster}/agent-roster/${enc(agentId)}/adopt`, {
    method: "POST",
    teamId,
  });
}
