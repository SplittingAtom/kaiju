import {
  and,
  connectorResourceTemplates,
  connectors,
  eq,
  isNotNull,
  isNull,
  sql,
  teamConnectors,
  type KaijuTx,
} from "@kaiju/db";

/**
 * KOBE-1121 (RS-3, spec connector-resources §4.3): which of a team's connectors have their
 * resources on for its runs, read in the run resolve's own team transaction. The same conditions
 * as the decisions' `loadResourceConnectors` (mcp/resources/state.ts): active, registered, pinned,
 * Site switch (CR-1) and Workspace switch (CR-3) on; plus whether the connector has approved
 * templates (CR-2), so Pi is offered the template listing only where it can list something. This
 * only decides what Pi is told: every list and read is decided again at kaiju-policy and at
 * mcp-proxy, from fresh state.
 */
export interface RunResourceFacts {
  /** The connector has at least one approved resource template. */
  readonly templates: boolean;
}

export async function loadRunResourceFacts(
  tx: KaijuTx,
  teamId: string,
): Promise<ReadonlyMap<string, RunResourceFacts>> {
  const rows = await tx
    .select({
      id: connectors.id,
      templates: sql<boolean>`EXISTS (SELECT 1 FROM ${connectorResourceTemplates} t
        WHERE t.connector_id = ${connectors.id} AND t.state = 'approved')`,
    })
    .from(teamConnectors)
    .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
    .where(
      and(
        eq(teamConnectors.teamId, teamId),
        eq(teamConnectors.resourcesEnabled, true),
        eq(connectors.resourcesEnabled, true),
        eq(connectors.status, "active"),
        isNull(connectors.deletedAt),
        isNull(connectors.builtin),
        isNotNull(connectors.toolsHash),
      ),
    );
  return new Map(rows.map((r) => [r.id, { templates: r.templates === true }]));
}
