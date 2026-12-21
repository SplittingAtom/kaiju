import type { AgentDraftProposal, AgentDraftSavedPayload } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";
import type { Camelized } from "../api/casing";
import { createTeamAgent, saveTeamAgent, type AgentDetail } from "../admin/api/team/agent-builder";

/**
 * The agent drafts and proposals `edit_agent_draft` saved in a conversation (KOBE-1035), as the
 * server recorded them (`agent.draft_saved`, `GET /v1/agents/draft-saves`): the Agent draft card
 * is built from these only, never from the tool result the sandbox relays.
 */
export type RecordedAgentDraftSave = Camelized<AgentDraftSavedPayload>;

export const EDIT_AGENT_DRAFT_TOOL = "edit_agent_draft";

export async function recordedAgentDraftSaves(
  teamId: string,
  threadId: string,
): Promise<ApiResult<readonly RecordedAgentDraftSave[]>> {
  const res = await apiRequest<{ saves: RecordedAgentDraftSave[] }>(
    `/v1/agents/draft-saves?threadId=${encodeURIComponent(threadId)}`,
    { teamId },
  );
  return res.ok ? { ...res, data: res.data.saves } : res;
}

/**
 * **Save draft** on a proposal (5.10, AB-16): the member creates their personal draft from what
 * they reviewed (the member's own action, so every setting in it is theirs), then its memory
 * setting when the proposal has one.
 */
export async function saveProposal(
  teamId: string,
  proposal: Camelized<AgentDraftProposal>,
): Promise<ApiResult<{ readonly agent: AgentDetail; readonly memoryFailed: boolean }>> {
  const body = { frontmatter: proposal.frontmatter, prompt: proposal.prompt };
  const made = await createTeamAgent(
    teamId,
    { ...body, ...(proposal.slug ? { slug: proposal.slug } : {}) },
    "personal",
  );
  if (!made.ok) return made;
  const agent = made.data.agent;
  if (proposal.memory === null) return { ...made, data: { agent, memoryFailed: false } };
  const saved = await saveTeamAgent(teamId, agent, { ...body, memory: proposal.memory });
  return saved.ok
    ? { ...saved, data: { agent: saved.data.agent, memoryFailed: false } }
    : { ...made, data: { agent, memoryFailed: true } };
}

/** What became of a proposal in this browser: saved as an agent, or discarded. */
export type ProposalOutcome = { readonly saved: string } | { readonly discarded: true };

const key = (toolCallId: string, threadId: string) =>
  `kaiju.agentProposal:${threadId}:${toolCallId}`;

export function readProposalOutcome(threadId: string, toolCallId: string): ProposalOutcome | null {
  try {
    const raw = localStorage.getItem(key(toolCallId, threadId));
    if (raw === null) return null;
    const v = JSON.parse(raw) as Partial<{ saved: unknown; discarded: unknown }>;
    if (typeof v.saved === "string") return { saved: v.saved };
    return v.discarded === true ? { discarded: true } : null;
  } catch {
    return null;
  }
}

export function writeProposalOutcome(
  threadId: string,
  toolCallId: string,
  outcome: ProposalOutcome,
): void {
  try {
    localStorage.setItem(key(toolCallId, threadId), JSON.stringify(outcome));
  } catch {
    // Storage blocked: the outcome lasts for this page only.
  }
}
