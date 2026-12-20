import type { AgentScenarioInput } from "@kaiju/agent-file";
import type { KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import type { AgentLocation } from "../store.js";
import { listScenarios, replaceScenarios, scenarioInput } from "./store.js";

// Scenarios travel with the agent (KOBE-1032, spec agent-builder 5.7, AB-21): export writes them
// into the agent file's `kaiju.scenarios`, import reads them back, and fork and adopt copy the
// source's into the new agent in the same transaction as its creation. Copies are new rows (new
// ids) by whoever made the copy; every change is audited without its text.

interface AgentRef {
  readonly id: string;
  readonly scope: "team" | "personal" | "gallery";
  readonly slug: string;
}

/**
 * Replaces `agent`'s scenarios with `items` (an import or a copy) and audits it. `tx` is the
 * agent's location transaction.
 */
export async function addScenarios(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRef,
  items: readonly AgentScenarioInput[],
  by: string,
  audit: { readonly change: "imported" | "copied"; readonly teamId: string | null },
): Promise<void> {
  const rows = await replaceScenarios(tx, location, agent.id, items, by);
  await recordAudit(tx, {
    action: "agent.scenarios.changed",
    teamId: audit.teamId,
    target: {
      agentId: agent.id,
      scope: agent.scope,
      slug: agent.slug,
      change: audit.change,
      scenarioIds: rows.map((r) => r.id),
    },
  });
}

/** An agent's scenarios as the agent file carries them (export, and the source of a copy). */
export async function scenarioInputsOf(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
): Promise<AgentScenarioInput[]> {
  return (await listScenarios(tx, location, agentId)).map(scenarioInput);
}
