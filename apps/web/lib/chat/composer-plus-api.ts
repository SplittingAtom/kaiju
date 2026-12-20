import { apiRequest, type ApiResult } from "../api/client";

/**
 * The composer's + menu (KOBE-451): the member's connectors with this conversation's on/off and
 * the skills a run here loads, as the server decides them. A conversation not started yet has no
 * thread: its lists come from the team-level reads (connectors all on; skills of the picked agent).
 */
export interface ChatConnectorProblem {
  /**
   * The server's reason, e.g. `no_key`, `not_connected`, or (KOBE-934)
   * `workspace_credential_required`: the Workspace turned off members' Site credentials for this
   * connector and the member has no credential here. Shown with the server's message and fix.
   */
  readonly code: string;
  readonly message: string;
  readonly fix: { readonly href: string; readonly label: string } | null;
}

export interface ChatConnector {
  readonly connectorId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly problem: ChatConnectorProblem | null;
  /**
   * The built-in Kaiju connector (KOBE-623): always on (its docs tools are in every conversation),
   * so it has no toggle; `admin` is what the member's admin tools would be where the agent uses
   * it (the site's and team's switches and the member's role decide).
   */
  readonly builtin?: {
    /** `git`: the built-in git connector (KOBE-762); `admin` then says read or read and write. */
    readonly kind: "kaiju" | "git";
    readonly admin: "off" | "read" | "read_write";
  };
}

const enc = encodeURIComponent;

export function listChatConnectors(
  teamId: string,
  threadId: string | null,
): Promise<ApiResult<{ readonly connectors: readonly ChatConnector[] }>> {
  const path =
    threadId === null ? "/v1/threads/connectors" : `/v1/threads/${enc(threadId)}/connectors`;
  return apiRequest(path, { teamId });
}

export function setThreadConnector(
  teamId: string,
  threadId: string,
  connectorId: string,
  enabled: boolean,
): Promise<ApiResult<{ readonly connector: ChatConnector }>> {
  return apiRequest(`/v1/threads/${enc(threadId)}/connectors/${enc(connectorId)}`, {
    method: "PUT",
    json: { enabled },
    teamId,
  });
}

/**
 * KOBE-1019 (MS-8): a connector skill left out of runs here because its member cannot use the
 * connector (off here, turned off in the conversation, or no credential). Older servers omit it.
 */
export interface UnavailableChatSkill {
  readonly name: string;
  readonly reason: "connector_unusable";
  readonly connector: string;
}

export function listChatSkills(
  teamId: string,
  at: { readonly threadId: string } | { readonly agentId: string | null },
): Promise<
  ApiResult<{
    readonly skills: readonly { readonly name: string }[];
    readonly unavailable?: readonly UnavailableChatSkill[];
  }>
> {
  const path =
    "threadId" in at
      ? `/v1/threads/${enc(at.threadId)}/skills`
      : `/v1/threads/skills${at.agentId === null ? "" : `?agent_id=${enc(at.agentId)}`}`;
  return apiRequest(path, { teamId });
}
