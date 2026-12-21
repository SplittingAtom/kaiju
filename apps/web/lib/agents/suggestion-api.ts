/**
 * Agent suggestions from the member's own memory (KOBE-1036, Agent builder 5.13, AB-17) over the
 * shared API client: `/v1/me/agent-suggestions` in the active Workspace. The server decides
 * everything (which turns, memory switches, the weekly cap, the signal); the web only asks after a
 * turn on screen ends and shows what it answers.
 */
import { apiRequest, type ApiResult } from "../api/client";
import { IN_THREAD_AGENT_PROMPT } from "./from-conversation";

export type SuggestionAnswer = "build" | "not_now" | "never";

export interface AgentSuggestionOffer {
  /** The one-line offer ("You set up jira the same way often. Build an agent for it?"). */
  readonly text: string;
  /** The skill, connector or tool the setup shares. */
  readonly topic: string;
  readonly topicKind: "skill" | "connector" | "tool";
  /** The member's own memories behind it (ids only; Build it fetches their text). */
  readonly itemIds: readonly string[];
}

export interface AgentSuggestionApi {
  check(runId: string): Promise<ApiResult<{ readonly offer: AgentSuggestionOffer | null }>>;
  answer(
    answer: SuggestionAnswer,
    itemIds?: readonly string[],
  ): Promise<ApiResult<{ readonly notes: readonly string[] }>>;
  setting(): Promise<ApiResult<{ readonly enabled: boolean }>>;
  setSetting(enabled: boolean): Promise<ApiResult<{ readonly enabled: boolean }>>;
}

const BASE = "/v1/me/agent-suggestions";

export function createAgentSuggestionApi(
  teamId: string,
  fetchFn?: typeof fetch,
): AgentSuggestionApi {
  return {
    check: (runId) =>
      apiRequest(`${BASE}/check`, { method: "POST", json: { runId }, teamId, fetchFn }),
    answer: (answer, itemIds = []) =>
      apiRequest(`${BASE}/answer`, {
        method: "POST",
        json: { answer, itemIds },
        teamId,
        fetchFn,
      }),
    setting: () => apiRequest(`${BASE}/settings`, { teamId, fetchFn }),
    setSetting: (enabled) =>
      apiRequest(`${BASE}/settings`, { method: "PUT", json: { enabled }, teamId, fetchFn }),
  };
}

/**
 * **Build it**: the `/agent` interview request (5.4 entry 4) with the member's own notes behind the
 * suggestion, for the composer. Nothing is sent: the member reads and sends it.
 */
export function suggestedAgentPrompt(topic: string, notes: readonly string[]): string {
  if (notes.length === 0) return IN_THREAD_AGENT_PROMPT;
  return [
    IN_THREAD_AGENT_PROMPT,
    "",
    `It is for how I set up ${topic}. My own notes about it:`,
    ...notes.map((n) => `- ${n.replace(/\s+/g, " ").trim()}`),
  ].join("\n");
}
