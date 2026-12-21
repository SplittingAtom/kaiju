import { teams, eq, type KaijuDb } from "@kaiju/db";
import type { OrbitTools } from "../drafts/agent-tools/index.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "../drafts/agent-tools/authorize.js";
import { teamNameOf } from "../orbit-gate/host-team.js";
import { estimateFor, orbitView, planPublish } from "./gate.js";
import { orbitBudgetBlock } from "./estimate.js";
import type { EvalRunner } from "./service.js";

/**
 * `run_agent_orbit` (KOBE-1038, spec agent-builder 5.6, 5.9, 5.15, AB-6, AB-20): the agent only
 * asks. It answers whether the next version needs an Orbit run and what one would cost
 * (`≈ $X, ≈ N min`, charged to the member's budget in this Workspace); the conversation shows
 * that as a card, and the member starts the run from Publish… in the builder. Nothing runs here.
 */
export function createOrbitAgentTools(db: KaijuDb, runner: EvalRunner | undefined): OrbitTools {
  return {
    async estimate(ctx: AgentToolContext, agentId: string): Promise<AgentToolOutcome> {
      const found = await editableAgent(ctx, agentId);
      if (!found) return refused("not_found", AGENT_NOT_FOUND);
      const [team] = await db
        .select({ id: teams.id, slug: teams.slug })
        .from(teams)
        .where(eq(teams.id, ctx.teamId));
      if (!team) return refused("not_found", AGENT_NOT_FOUND);
      const input = {
        db,
        runner,
        // Read-only: nothing is started from here.
        background: { run: () => undefined } as never,
        team,
        userId: ctx.userId,
        agent: found.agent,
        location: found.location,
        expectedRevision: undefined,
        teamName: (teamId: string) => teamNameOf(db, teamId),
      };
      const planned = await planPublish(input);
      if (!planned.ok) return refused(planned.error, "The draft can't be published as it is.");
      const orbit = await orbitView(input, planned.plan);
      // Always the cost of a run when the site can run Orbit, so the card can show it even when
      // this version needs none (a fresh pass, or not required).
      const estimate =
        orbit.estimate ??
        (orbit.available ? await estimateFor({ ...input }, planned.plan.definition) : null);
      const blocked = estimate
        ? await orbitBudgetBlock(db, ctx.teamId, ctx.userId, estimate)
        : null;
      return {
        ok: true,
        result: {
          agent_id: found.agent.id,
          rev: found.agent.revision,
          next_version: (found.agent.currentVersion ?? 0) + 1,
          orbit: {
            required: orbit.required,
            status: orbit.status,
            available: orbit.available,
            minimum_score: orbit.minimumScore,
          },
          estimate: estimate
            ? {
                samples: estimate.samples,
                scenarios: estimate.scenarios,
                cases: estimate.cases,
                cost_usd: estimate.costUsd,
                minutes: estimate.minutes,
                basis: estimate.basis,
              }
            : null,
          blocked,
          note: "Nothing has run. The member sees this as a card; an Orbit run starts only when they confirm it from Publish… in the builder, charged to their budget in this Workspace.",
        },
      };
    },
  };
}
