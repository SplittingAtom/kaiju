import type { AgentChangeUniverse } from "@kaiju/agent-file";
import { and, connectors, eq, isNull, teamConnectors, type KaijuTx } from "@kaiju/db";
import { readApprovalFloor, strictestApprovalMode } from "../../policy/approval-floor.js";

/**
 * The universe the widening classifier judges allowed tools over (Agent builder 5.5): the built-in
 * tools (the classifier's default) plus the pinned tools of every connector the team enables, and
 * the approval mode an agent without one runs in (the publish default, `ask-on-write`, under the
 * site floor). Read in the caller's `withTeam(teamId)` transaction.
 */
export const AGENT_DEFAULT_APPROVAL_MODE = "ask-on-write" as const;

export async function loadUniverse(tx: KaijuTx, teamId: string): Promise<AgentChangeUniverse> {
  const rows = await tx
    .select({ snapshot: connectors.toolsSnapshot })
    .from(teamConnectors)
    .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
    .where(and(eq(teamConnectors.teamId, teamId), isNull(connectors.deletedAt)));
  const connectorTools = [
    ...new Set(
      rows.flatMap((r) =>
        (Array.isArray(r.snapshot) ? r.snapshot : []).flatMap((t) =>
          typeof t?.pi_name === "string" ? [t.pi_name] : [],
        ),
      ),
    ),
  ].sort();
  const floor = await readApprovalFloor(tx);
  return {
    connectorTools,
    defaultApprovalMode: strictestApprovalMode(AGENT_DEFAULT_APPROVAL_MODE, floor),
  };
}
