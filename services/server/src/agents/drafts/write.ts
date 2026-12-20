import type { AgentDraftState } from "@kaiju/agent-file";
import { and, eq, siteAgents, sql, teamAgents, type KaijuTx } from "@kaiju/db";
import { SITE, TEAM, siteWhere, toRecord, type AgentLocation, type AgentRecord } from "../store.js";

/**
 * The agent row writes of the builder (KOBE-1030): the draft replaced (its revision moves on by
 * one) and the agent turn holding it set or cleared. Inside the caller's transaction holding the
 * row lock (`lockAgent`).
 */

export async function writeDraftRow(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
  state: AgentDraftState,
): Promise<AgentRecord> {
  const set = {
    frontmatter: state.frontmatter,
    prompt: state.prompt,
    draftMemory: state.memory,
    updatedAt: new Date(),
  };
  const [row] =
    location.scope === "team"
      ? await tx
          .update(teamAgents)
          .set({ ...set, revision: sql`${teamAgents.revision} + 1` })
          .where(and(eq(teamAgents.teamId, location.teamId), eq(teamAgents.id, agent.id)))
          .returning(TEAM)
      : await tx
          .update(siteAgents)
          .set({ ...set, revision: sql`${siteAgents.revision} + 1` })
          .where(and(siteWhere(location), eq(siteAgents.id, agent.id)))
          .returning(SITE);
  if (!row) throw new Error(`agent ${agent.id}: draft row vanished under its lock`);
  return toRecord(location.scope, row);
}

/** Marks `runId` (of `teamId`) as the turn holding the draft, or clears the hold (null). */
export async function setHolder(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
  hold: { readonly runId: string; readonly teamId: string } | null,
): Promise<AgentRecord> {
  if (location.scope === "team") {
    await tx
      .update(teamAgents)
      .set({ builderRunId: hold?.runId ?? null })
      .where(and(eq(teamAgents.teamId, location.teamId), eq(teamAgents.id, agent.id)));
    return {
      ...agent,
      builderRunId: hold?.runId ?? null,
      builderTeamId: hold ? location.teamId : null,
    };
  }
  await tx
    .update(siteAgents)
    .set({ builderRunId: hold?.runId ?? null, builderTeamId: hold?.teamId ?? null })
    .where(and(siteWhere(location), eq(siteAgents.id, agent.id)));
  return { ...agent, builderRunId: hold?.runId ?? null, builderTeamId: hold?.teamId ?? null };
}
