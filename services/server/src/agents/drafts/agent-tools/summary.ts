import type { AgentRecord } from "../../store.js";

/** A draft as the agent draft tools describe it (KOBE-1034): settings, never the prompt text. */
export const draftSummary = (agent: AgentRecord, scope: AgentRecord["scope"] = agent.scope) => ({
  agent_id: agent.id,
  scope,
  slug: agent.slug,
  rev: agent.revision,
  status: agent.archivedAt ? "archived" : agent.status,
  current_version: agent.currentVersion,
  frontmatter: agent.frontmatter,
  memory: agent.draftMemory,
  prompt_chars: agent.prompt.length,
  updated_at: agent.updatedAt.toISOString(),
});
