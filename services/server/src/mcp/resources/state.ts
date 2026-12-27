import {
  and,
  connectorProtocolOf,
  connectors,
  eq,
  isNotNull,
  isNull,
  sql,
  teamConnectors,
  withTeam,
  type ConnectorAuthKind,
  type ConnectorExposureKind,
  type ConnectorProtocol,
  type KaijuDb,
} from "@kaiju/db";

/**
 * KOBE-1119 (RS-1): the connectors whose resources a team's agents may reach (spec
 * connector-resources §4.2): active, registered (not built in), pinned, enabled in the team, with
 * the Site switch on (CR-1) and the Workspace's switch on (CR-3). Read fresh for every decision:
 * a switch turned off applies to the very next list or read.
 */
export interface ResourceConnector {
  readonly id: string;
  /** Its run-config name: what Pi calls the server (`server` in the tools' input). */
  readonly name: string;
  readonly url: string;
  readonly authKind: ConnectorAuthKind;
  readonly exposure: ConnectorExposureKind;
  readonly protocol?: ConnectorProtocol;
}

export async function loadResourceConnectors(
  db: KaijuDb,
  teamId: string,
  /** Only this connector (the proxy's decision names one). */
  connectorId?: string,
): Promise<ResourceConnector[]> {
  const rows = await withTeam(db, teamId, (tx) =>
    tx
      .select({
        id: connectors.id,
        name: connectors.name,
        url: connectors.url,
        authKind: connectors.authKind,
        exposure: teamConnectors.exposure,
        protocolEra: connectors.protocolEra,
        protocolVersion: connectors.protocolVersion,
        protocolDiscover: connectors.protocolDiscover,
      })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .where(
        and(
          eq(teamConnectors.teamId, teamId),
          ...(connectorId === undefined ? [] : [eq(teamConnectors.connectorId, connectorId)]),
          eq(teamConnectors.resourcesEnabled, true),
          eq(connectors.resourcesEnabled, true),
          eq(connectors.status, "active"),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
          isNotNull(connectors.toolsHash),
        ),
      )
      .orderBy(connectors.name),
  );
  return rows.map((r) => {
    const protocol = connectorProtocolOf(r);
    return {
      id: r.id,
      name: r.name,
      url: r.url,
      authKind: r.authKind,
      exposure: r.exposure,
      ...(protocol === undefined ? {} : { protocol }),
    };
  });
}

/** The 2026-07-28 era sends a read's URI as the `Mcp-Name` header (CR-5). */
export const sendsUriAsHeader = (c: Pick<ResourceConnector, "protocol">): boolean =>
  c.protocol?.era === "modern";

/** A run's `run.start.mcp` connectors and its thread's off set (as `runHasConnector` reads them). */
export async function loadRunConnectors(
  db: KaijuDb,
  teamId: string,
  runId: string,
): Promise<
  | {
      readonly mcpConnectorIds: readonly string[] | null;
      readonly connectorsOff: readonly string[];
    }
  | undefined
> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute<{ mcp_connector_ids: string[] | null; connectors_off: string[] }>(sql`
      SELECT r.mcp_connector_ids,
             ARRAY(SELECT o.connector_id FROM thread_connectors_off o
                    WHERE o.team_id = r.team_id AND o.thread_id = r.thread_id) AS connectors_off
        FROM runs r
       WHERE r.team_id = ${teamId} AND r.id = ${runId}`),
  );
  const row = res.rows[0];
  return row === undefined
    ? undefined
    : { mcpConnectorIds: row.mcp_connector_ids, connectorsOff: row.connectors_off };
}
