import { runAgentScenariosInputSchema } from "@kaiju/protocol";
import type { KaijuDb } from "@kaiju/db";
import type { ScenarioTools } from "../drafts/agent-tools/index.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "../drafts/agent-tools/authorize.js";
import { inLocation } from "../store.js";
import { estimateScenarioRun } from "./start.js";
import { listScenarios } from "./store.js";

/**
 * The agent's side of scenarios (KOBE-1039, spec agent-builder 5.6, 5.7, AB-20):
 * `run_agent_scenarios` answers the estimate only; the conversation shows it as a card with **Run**
 * and nothing is spent until the member clicks it. `read_agent_draft` with `scenarios` lists them.
 * `edit_agent_scenarios` is not built yet (an agent turn's scenario change is one revision with
 * the turn's other edits, which the scenario store does not do yet): it says to use the builder.
 */
export function createScenarioAgentTools(db: KaijuDb): ScenarioTools {
  return {
    edit: () =>
      Promise.resolve(
        refused(
          "unavailable",
          "Scenarios are not changed from the conversation yet. Suggest them in your reply; the member adds them in the builder's Test section, Scenarios.",
        ),
      ),

    async estimate(ctx: AgentToolContext, raw: unknown): Promise<AgentToolOutcome> {
      const input = runAgentScenariosInputSchema.safeParse(raw);
      if (!input.success)
        return refused("invalid_input", "Give agent_id (and optionally scenario_ids, compare).");
      const found = await editableAgent(ctx, input.data.agent_id);
      if (!found) return refused("not_found", AGENT_NOT_FOUND);
      const { agent, location } = found;
      const compare = input.data.compare === true ? (agent.currentVersion ?? undefined) : undefined;
      if (input.data.compare === true && compare === undefined)
        return refused("not_published", "The agent has no published version to compare with yet.");
      const out = await estimateScenarioRun(
        db,
        { teamId: ctx.teamId, userId: ctx.userId, role: ctx.role },
        agent,
        location,
        { scenarioIds: input.data.scenario_ids, compareVersion: compare },
      );
      if (!out.ok) return refused(out.refusal.code, out.refusal.message);
      const { estimate, revision, compareVersion, blocked } = out.value;
      return {
        ok: true,
        result: {
          agent_id: agent.id,
          rev: revision,
          compare_version: compareVersion,
          estimate: {
            executions: estimate.executions,
            cost_usd: estimate.costUsd,
            minutes: estimate.minutes,
            basis: estimate.basis,
          },
          blocked,
          note: "Nothing has run. The member sees this estimate as a card with Run in the conversation; the run starts only when they click it, and its results show in the builder's Test section.",
        },
      };
    },

    async list(ctx: AgentToolContext, agentId: string): Promise<unknown> {
      const found = await editableAgent(ctx, agentId);
      if (!found) return [];
      const rows = await inLocation(db, found.location, (tx) =>
        listScenarios(tx, found.location, agentId),
      );
      return rows.map((s) => ({
        scenario_id: s.id,
        title: s.title,
        prompt: s.prompt,
        expected: s.expected,
      }));
    },
  };
}
