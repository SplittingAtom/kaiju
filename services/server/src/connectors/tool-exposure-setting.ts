import { z } from "zod";
import { CONNECTOR_TOOL_EXPOSURES, type ConnectorToolExposure } from "@kaiju/protocol";
import { and, connectors, eq, isNull, sql, type AuditActor, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * KOBE-1067: how a connector's tools reach the model, set by a Site admin: `auto` (the default:
 * deferred when a run is offered more than `DEFERRED_TOOLS_THRESHOLD` of its tools, see
 * @kaiju/protocol `connector-tool-exposure.ts`), `direct` or `deferred`. Applies from each run's
 * next start (`run.start.mcp`); audited only on a change.
 */
export const toolExposureSettingSchema = z.strictObject({
  tool_exposure: z.enum(CONNECTOR_TOOL_EXPOSURES),
});

/** The setting as stored; undefined: no such registered connector. */
export async function setConnectorToolExposure(
  db: KaijuDb,
  connectorId: string,
  toolExposure: ConnectorToolExposure,
  /** The site admin; default: the signed-in user of the current request. */
  actor?: AuditActor,
): Promise<ConnectorToolExposure | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, previous: connectors.toolExposure })
      .from(connectors)
      .where(
        and(
          eq(connectors.id, connectorId),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
        ),
      )
      .for("update");
    if (!row) return undefined;
    if (row.previous !== toolExposure) {
      await tx
        .update(connectors)
        .set({ toolExposure, updatedAt: sql`now()` })
        .where(eq(connectors.id, connectorId));
      await recordAudit(tx, {
        action: "mcp.connector.tool_exposure_set",
        ...(actor === undefined ? {} : { actor }),
        target: { connectorId, name: row.name, previous: row.previous, toolExposure },
      });
    }
    return toolExposure;
  });
}
