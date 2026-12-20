import { z } from "zod";
import { and, connectors, eq, isNull, sql, type AuditActor, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * KOBE-986 (EL-2): a connector's Site switch "Let this connector ask members for input" (on by
 * default). Off: the allow for its calls carries no `elicitation`, so mcp-proxy does not declare
 * the capability and its server cannot ask. Site admins; audited only on a change.
 */
export const elicitationSwitchSchema = z.strictObject({ enabled: z.boolean() });

/** The switch as set; undefined: no such registered connector. */
export async function setElicitationEnabled(
  db: KaijuDb,
  connectorId: string,
  enabled: boolean,
  /** The site admin; default: the signed-in user of the current request. */
  actor?: AuditActor,
): Promise<boolean | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, enabled: connectors.elicitationEnabled })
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
    if (row.enabled !== enabled) {
      await tx
        .update(connectors)
        .set({ elicitationEnabled: enabled, updatedAt: sql`now()` })
        .where(eq(connectors.id, connectorId));
      await recordAudit(tx, {
        action: "mcp.connector.elicitation_set",
        ...(actor === undefined ? {} : { actor }),
        target: { connectorId, name: row.name, enabled },
      });
    }
    return enabled;
  });
}
