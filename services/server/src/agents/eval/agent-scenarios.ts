import type { KaijuDb } from "@kaiju/db";
import { listScenarios } from "../scenarios/store.js";
import { inLocation, type AgentLocation } from "../store.js";

/**
 * The agent's own test scenarios as an Orbit suite (KOBE-1038, Agent builder 5.7, 5.9, AB-21,
 * §11 choice 7): every Orbit run of the agent runs them as extra cases, and the scenario suite
 * passes when its pass rate x 100 reaches the same Site minimum as the shared-case suite.
 *
 * - Only scenarios with an expected behaviour run: the judge grades a reply against it, so one
 *   without has nothing to pass or fail.
 * - They are frozen into the eval when it starts (`orbit_evals.scenario_ids`) and the result must
 *   cover exactly those (`judge.ts`), as with shared cases.
 * - Their text travels in the eval's ConfigMap next to the exported agent, unlike shared cases
 *   (KOBE-276 review S2): a scenario is part of the agent's own definition (written by its
 *   editors, exported and adopted with it), not a member's conversation.
 * - Scenarios belong to the agent, not a version (AB-21): an `assign` run of an existing version
 *   uses the agent's scenarios of today.
 */

/** `images/orbit-eval/kaiju_orbit_eval/agent_scenarios.py` SUITE_ID and SCHEMA_VERSION. */
export const SCENARIO_SUITE = { id: "agent-scenarios", schemaVersion: 1 } as const;
/** The ConfigMap key and the file the Job reads (`--scenarios`). */
export const EVAL_SCENARIOS_FILE = "scenarios.json";

export interface OrbitScenario {
  readonly id: string;
  readonly prompt: string;
  readonly expected: string;
}

/** The agent's gradeable scenarios in list order (inside the agent's location). */
export async function orbitScenarios(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
): Promise<OrbitScenario[]> {
  const all = await inLocation(db, location, (tx) => listScenarios(tx, location, agentId));
  return all.flatMap((s) =>
    s.expected !== null && s.expected.trim() !== ""
      ? [{ id: s.id, prompt: s.prompt, expected: s.expected }]
      : [],
  );
}

/** The `scenarios.json` text for `scenarios` (null: none). Ids, prompts and expectations only. */
export function scenariosFile(scenarios: readonly OrbitScenario[]): string | null {
  if (scenarios.length === 0) return null;
  return `${JSON.stringify({
    schema_version: SCENARIO_SUITE.schemaVersion,
    suite: SCENARIO_SUITE.id,
    scenarios: scenarios.map((s) => ({ id: s.id, prompt: s.prompt, expected: s.expected })),
  })}\n`;
}
