import { sql, type KaijuTx } from "@kaiju/db";
import type { AgentResolutionInput, RunAgentResolver } from "../../runs/seams.js";

/**
 * Agent scenario executions (KOBE-1032, spec agent-builder 5.7, 11 choice 8): a thread made for a
 * scenario run is an eval thread (its own ephemeral sandbox, no prompts, auto mode), but unlike a
 * skill eval it runs the agent as the agent is: the draft (a builder test thread) or the compared
 * published version, with the agent's own skills and connectors. As for every eval, the
 * requester's personal connector credentials are never read (only connectors needing no personal
 * key connect), and the run fails when its execution is not running (never an ordinary run).
 * Connector writes are skipped by the policy check and the MCP proxy (`isScenarioThread`).
 */
export function withAgentScenarios(base: RunAgentResolver): RunAgentResolver {
  return {
    ...base,
    async resolve(tx, input) {
      if (!input.skillEval) return base.resolve(tx, input);
      const scenario = await scenarioThreadOf(tx, input.teamId, input.threadId);
      if (!scenario) return base.resolve(tx, input);
      if (
        !scenario.running ||
        scenario.requestedBy !== input.ownerUserId ||
        input.agentId === null
      ) {
        return { ok: false, error: { code: "agent_scenario_unavailable", message: "" } };
      }
      const { skillEval: _eval, ...rest } = input;
      const strict: AgentResolutionInput = { ...rest, noPersonalGrants: true };
      return base.resolve(tx, strict);
    },
  };
}

/** The scenario run a thread executes for, and whether its execution is running now; or null. */
export async function scenarioThreadOf(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<{ readonly running: boolean; readonly requestedBy: string } | null> {
  const res = await tx.execute<{ requested_by: string; running: boolean }>(sql`
    SELECT r.requested_by,
           EXISTS (SELECT 1 FROM agent_scenario_results x
                    WHERE x.team_id = t.team_id AND x.thread_id = t.id
                      AND x.state IN ('starting', 'running', 'collecting'))
             AND r.status IN ('queued', 'running') AND r.cancel_requested_at IS NULL AS running
      FROM threads t
      JOIN agent_scenario_runs r ON r.team_id = t.team_id AND r.id = t.agent_scenario_run_id
     WHERE t.team_id = ${teamId} AND t.id = ${threadId} AND t.skill_eval`);
  const row = res.rows[0];
  return row ? { running: row.running, requestedBy: row.requested_by } : null;
}

/** Whether a thread is a scenario execution thread (its run may be gone). */
export async function isScenarioThread(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM threads
     WHERE team_id = ${teamId} AND id = ${threadId} AND skill_eval
       AND agent_scenario_run_id IS NOT NULL`);
  return res.rows.length > 0;
}

/**
 * Whether a scenario execution of `userId` runs on this eval thread now (the eval sandbox's
 * liveness, beside skill evals' `evalExecutionLive`).
 */
export async function scenarioExecutionLive(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  threadId: string,
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM threads t
      JOIN agent_scenario_results x ON x.team_id = t.team_id AND x.thread_id = t.id
      JOIN agent_scenario_runs r ON r.team_id = x.team_id AND r.id = x.scenario_run_id
     WHERE t.team_id = ${teamId} AND t.id = ${threadId} AND t.skill_eval
       AND t.owner_user_id = ${userId} AND r.requested_by = ${userId}
       AND x.state IN ('starting', 'running', 'collecting')
       AND r.status IN ('queued', 'running') AND r.cancel_requested_at IS NULL`);
  return res.rows.length > 0;
}
