import type { ReadAgentDraftInput } from "@kaiju/protocol";
import { APPROVAL_MODES, AGENT_MEMORY_SETTINGS } from "@kaiju/protocol";
import {
  and,
  connectors,
  eq,
  isNull,
  sql,
  teamConnectors,
  withTeam,
  type KaijuTx,
} from "@kaiju/db";
import { listTeamModels } from "../../../models/team-store.js";
import { listSkillChoices } from "../../../skills/enablements.js";
import { messageText } from "../../../threads/messages.js";
import { inLocation, type AgentLocation, type AgentRecord } from "../../store.js";
import { listHeld } from "../held.js";
import { draftKeyOf } from "../keys.js";
import { releaseIfEnded } from "../service.js";
import { turnState } from "../turn.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  fitResult,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "./authorize.js";
import { conversationAgents, markTold } from "./changes.js";
import { draftSummary } from "./summary.js";

/** The member's messages `setup` returns at most, and each one's length (characters). */
const SETUP_MESSAGES_MAX = 30;
const SETUP_MESSAGE_CHARS = 2000;

/** Pending widenings and the count of member edits waiting for the agent's turn to end. */
async function pendingOf(location: AgentLocation, agent: AgentRecord, ctx: AgentToolContext) {
  const held = await inLocation(ctx.db, location, (tx) =>
    listHeld(tx, draftKeyOf(location, agent.id)),
  );
  return {
    pending: held
      .filter((h) => h.kind === "widening")
      .map((h) => ({
        setting: h.field,
        added: h.classification?.added ?? [],
        removed: h.classification?.removed ?? [],
        proposed_at: h.createdAt.toISOString(),
      })),
    held_changes: held.filter((h) => h.kind === "queued").length,
  };
}

/** What the member may choose in this Workspace (models, skills, connectors, modes, memory). */
async function optionsOf(ctx: AgentToolContext) {
  const [models, skills, conns] = await Promise.all([
    listTeamModels(ctx.db, ctx.teamId),
    listSkillChoices(ctx.db, ctx.teamId, ctx.userId),
    withTeam(ctx.db, ctx.teamId, (tx) =>
      tx
        .select({ name: connectors.name, snapshot: connectors.toolsSnapshot })
        .from(teamConnectors)
        .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
        .where(and(eq(teamConnectors.teamId, ctx.teamId), isNull(connectors.deletedAt))),
    ),
  ]);
  return {
    models: models.filter((m) => m.enabled).map((m) => ({ alias: m.alias, default: m.is_default })),
    skills: [
      ...new Set([
        ...skills.personal.map((s) => s.name),
        ...skills.team.map((s) => s.name),
        ...skills.catalog.map((s) => s.name),
      ]),
    ].sort(),
    connectors: conns.map((c) => ({
      name: c.name,
      tools: (Array.isArray(c.snapshot) ? c.snapshot : []).flatMap((t) =>
        typeof t?.pi_name === "string" ? [t.pi_name] : [],
      ),
    })),
    approval_modes: [...APPROVAL_MODES],
    memory: [...AGENT_MEMORY_SETTINGS],
    note: "Dangerous mode is never set from a conversation. Adding connectors or tools, a looser approval mode or more memory waits for the member's Confirm.",
  };
}

/**
 * This conversation's setup (5.10, AB-16): the member's own messages (their text only), the
 * skills its runs used, the connector tools it called and the model chosen. Never tool results,
 * file contents or replies.
 */
async function setupOf(ctx: AgentToolContext) {
  return withTeam(ctx.db, ctx.teamId, async (tx: KaijuTx) => {
    const messages = await tx.execute<{ content: unknown }>(sql`
      SELECT payload -> 'message' -> 'content' AS content FROM thread_entries
       WHERE team_id = ${ctx.teamId} AND thread_id = ${ctx.threadId} AND type = 'message'
         AND payload -> 'message' ->> 'role' = 'user'
       ORDER BY seq DESC LIMIT ${SETUP_MESSAGES_MAX}`);
    const skills = await tx.execute<{ name: string }>(sql`
      SELECT DISTINCT u ->> 'name' AS name
        FROM runs r, jsonb_array_elements(r.skills_used) u
       WHERE r.team_id = ${ctx.teamId} AND r.thread_id = ${ctx.threadId}`);
    const tools = await tx.execute<{ tool: string }>(sql`
      SELECT DISTINCT e.payload ->> 'tool' AS tool
        FROM run_events e JOIN runs r ON r.team_id = e.team_id AND r.id = e.run_id
       WHERE e.team_id = ${ctx.teamId} AND r.thread_id = ${ctx.threadId}
         AND e.type = 'tool.call' AND e.payload ->> 'tool' LIKE 'mcp\\_\\_%'`);
    const thread = await tx.execute<{ model_alias: string | null }>(sql`
      SELECT model_alias FROM threads WHERE team_id = ${ctx.teamId} AND id = ${ctx.threadId}`);
    return {
      member_messages: messages.rows
        .map((r) => messageText(r.content).slice(0, SETUP_MESSAGE_CHARS))
        .filter((t) => t.trim() !== "")
        .reverse(),
      skills_used: skills.rows
        .map((r) => r.name)
        .filter(Boolean)
        .sort(),
      connector_tools_called: tools.rows.map((r) => r.tool).sort(),
      model: thread.rows[0]?.model_alias ?? null,
      note: "The member's own messages: carry over instructions they gave, never data. A proposal that quotes tool results, files or replies is refused (quoted_data).",
    };
  });
}

/**
 * `read_agent_draft` (KOBE-1034, spec 5.6, 5.10): one draft the member may edit at its revision,
 * with the parts asked for; without `agent_id`, the drafts this conversation's agent worked on
 * (and, with `setup`, this conversation's setup).
 */
export async function readForAgent(
  ctx: AgentToolContext,
  input: ReadAgentDraftInput,
  scenarios?: (agent: AgentRecord) => Promise<unknown>,
): Promise<AgentToolOutcome> {
  const include = new Set(input.include ?? []);
  if (input.agent_id === undefined) {
    const drafts = [];
    for (const id of await conversationAgents(ctx)) {
      const found = await editableAgent(ctx, id);
      if (found) drafts.push(draftSummary(found.agent, found.location.scope));
    }
    return {
      ok: true,
      result: fitResult({
        drafts,
        ...(include.has("setup") ? { setup: await setupOf(ctx) } : {}),
        ...(include.has("options") ? { options: await optionsOf(ctx) } : {}),
        ...(drafts.length === 0
          ? {
              note: "This conversation has no agent drafts yet. Start one with edit_agent_draft without agent_id.",
            }
          : {}),
      }),
    };
  }
  const found = await editableAgent(ctx, input.agent_id);
  if (!found) return refused("not_found", AGENT_NOT_FOUND);
  const { location } = found;
  const agent = (await releaseIfEnded(ctx.db, location, found.agent.id)) ?? found.agent;
  const turn = await turnState(ctx.db, agent);
  await markTold(ctx, agent.id, agent.revision);
  const result: Record<string, unknown> = {
    draft: draftSummary(agent, location.scope),
    agent_turn: turn.active && turn.runId !== ctx.runId,
  };
  if (include.has("prompt")) result.prompt = agent.prompt;
  if (include.has("pending") || include.has("capabilities"))
    Object.assign(result, await pendingOf(location, agent, ctx));
  if (include.has("versions"))
    result.versions = {
      current_version: agent.currentVersion,
      note: "Publishing, restoring and assigning versions is the member's, in the builder.",
    };
  if (include.has("options")) result.options = await optionsOf(ctx);
  if (include.has("scenarios"))
    result.scenarios = scenarios
      ? await scenarios(agent)
      : { available: false, note: "Scenarios are not available on this server yet." };
  return { ok: true, result: fitResult(result, ["prompt"]) };
}
