import type { AgentDefinition } from "@kaiju/agent-file";
import { withTeam, type KaijuDb } from "@kaiju/db";
import { acceptedCases, caseReviewerPresent } from "../../eval-cases/review.js";
import type { TeamRef } from "../../sandbox/manifests.js";
import { gatewayModelId, listOrbitModelOptions, pickOrbitModel } from "../orbit/model.js";
import type { AgentLocation, AgentRecord } from "../store.js";
import { orbitScenarios, scenariosFile, type OrbitScenario } from "./agent-scenarios.js";
import { EVAL_CASES_MAX_BYTES, casesFile, type AcceptedCase } from "./cases.js";
import { estimateOrbit, type OrbitEstimate } from "./estimate.js";

/**
 * What one Orbit run of `definition` would run (KOBE-1038): the model, the agent's accepted
 * shared cases (KOBE-276), its scenarios (AB-21) and the estimate the member confirms (AB-20).
 * Shared by the start of a run and by the views that show "Run Orbit (≈ $X)" first, so the
 * estimate shown is the one for exactly what would run.
 */
export interface PreparedOrbitRun {
  readonly alias: string;
  /** `<gateway provider>/<model>`, what the Job asks the gateway for. */
  readonly model: string;
  readonly cases: readonly AcceptedCase[];
  readonly caseSkips: Readonly<Record<string, number>>;
  readonly casesJson: string | null;
  readonly scenarios: readonly OrbitScenario[];
  readonly scenariosJson: string | null;
  readonly estimate: OrbitEstimate;
}

export type PrepareRefusal = {
  readonly status: 409 | 422;
  readonly code: string;
  readonly message: string;
};

export async function prepareOrbitRun(input: {
  readonly db: KaijuDb;
  readonly team: TeamRef;
  readonly userId: string;
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  readonly definition: AgentDefinition;
}): Promise<{ ok: true; value: PreparedOrbitRun } | { ok: false; refusal: PrepareRefusal }> {
  const { db, team, agent, location } = input;
  const options = await listOrbitModelOptions(db, team.id);
  const picked = pickOrbitModel(input.definition.frontmatter.model, options);
  if (!picked) {
    return {
      ok: false,
      refusal: {
        status: 409,
        code: "model_not_resolvable",
        message:
          "The agent's model is not enabled for this team (or it pins none and there is no team " +
          "default), so the eval can't run. Nothing was published.",
      },
    };
  }
  // The agent's accepted shared cases (KOBE-276), frozen at the start: they run as an extra suite.
  // Only while someone can review them: a team agent whose owner left or can no longer build would
  // otherwise be blocked by cases nobody may dismiss (review S1); they run again if that changes.
  // The eval records how many were left out and why (re-review R4), never which.
  const scope = location.scope;
  const { cases, caseSkips } = await withTeam(db, team.id, async (tx) => {
    // Gallery agents have no shared cases (KOBE-276 is for team and personal agents).
    if (scope === "gallery") return { cases: [], caseSkips: {} };
    const accepted = await acceptedCases(tx, { teamId: team.id, agentId: agent.id, scope });
    return (await caseReviewerPresent(tx, team.id, agent))
      ? { cases: accepted, caseSkips: {} }
      : { cases: [], caseSkips: accepted.length > 0 ? { no_reviewer: accepted.length } : {} };
  });
  const casesJson = casesFile(cases);
  if (casesJson !== null && Buffer.byteLength(casesJson, "utf8") > EVAL_CASES_MAX_BYTES) {
    return {
      ok: false,
      refusal: {
        status: 422,
        code: "eval_cases_too_large",
        message:
          "The agent's accepted shared cases are too large to run together. Dismiss some and " +
          "publish again; nothing was published.",
      },
    };
  }
  const scenarios = await orbitScenarios(db, location, agent.id);
  const model = gatewayModelId(picked);
  const estimate = await estimateOrbit(db, {
    teamId: team.id,
    userId: input.userId,
    alias: picked.alias,
    model,
    cases: cases.length,
    scenarioPrompts: scenarios.map((s) => s.prompt),
  });
  return {
    ok: true,
    value: {
      alias: picked.alias,
      model,
      cases,
      caseSkips,
      casesJson,
      scenarios,
      scenariosJson: scenariosFile(scenarios),
      estimate,
    },
  };
}
