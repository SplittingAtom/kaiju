import {
  CONNECTOR_RESOURCE_TEMPLATES_MAX,
  SYSTEM_ACTOR,
  and,
  connectors,
  eq,
  isNotNull,
  isNull,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import type { ConnectorProbe, ProbeCredentialKind, ResourceProbeAnswer } from "./probe.js";
import { loadTemplates, writeTemplateDrift } from "./resource-store.js";
import { applyTemplateDrift, liveTemplates, type LiveTemplates } from "./resource-templates.js";

/**
 * The resources part of a connector refresh or Re-probe (KOBE-1119, RS-1; spec
 * connector-resources §4.1): after the tools and prompts were checked, the resource count and
 * `resources/templates/list` through the proxy with the same probe credential, then
 * {@link applyTemplateDrift} under the connector's row lock. Runs whether or not the Site switch
 * is on, so a Site admin sees what the connector offers before turning it on. A listing that
 * fails leaves the stored templates as they were (`resources_skipped`, audited when the skip
 * starts or its reason changes); an upstream without resources (method not found) lists none.
 */
export interface ResourceRefresh {
  readonly listed: number | null;
  readonly changed: number;
  readonly added: number;
  readonly removed: number;
  /** Why the templates were not listed (the stored ones stay). */
  readonly skipped?: string;
}

const METHOD_NOT_FOUND = -32601;
const REASON = /^[a-z_]{1,32}$/;

const noResources = (a: ResourceProbeAnswer) =>
  !a.ok && a.failure === "rpc_error" && a.code === METHOD_NOT_FOUND;

const skipReason = (a: ResourceProbeAnswer) =>
  !a.ok && REASON.test(a.failure) ? a.failure : "proxy_unavailable";

export async function refreshResources(
  db: KaijuDb,
  prober: ConnectorProbe,
  connector: { readonly id: string; readonly name: string; readonly url: string },
  secret: { readonly value: string; readonly kind: ProbeCredentialKind } | undefined,
): Promise<ResourceRefresh | undefined> {
  const ask = prober.resources?.bind(prober);
  if (ask === undefined) return undefined;
  const ask1 = (method: "resources/list" | "resources/templates/list") =>
    ask(connector.url, secret?.value, connector.id, secret?.kind ?? "api_key", { method });
  const counted = await ask1("resources/list");
  const listedAnswer = await ask1("resources/templates/list");
  const listed = counted.ok ? (counted.count ?? 0) : noResources(counted) ? 0 : null;
  let live: LiveTemplates | undefined;
  let skipped: string | undefined;
  if (listedAnswer.ok) {
    live = liveTemplates(
      listedAnswer.templates ?? [],
      listedAnswer.invalid ?? 0,
      listedAnswer.truncated === true,
      CONNECTOR_RESOURCE_TEMPLATES_MAX,
    );
  } else if (noResources(listedAnswer)) {
    live = { templates: [], invalid: 0, truncated: false };
  } else {
    skipped = skipReason(listedAnswer);
  }
  try {
    return await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ url: connectors.url, before: connectors.resourcesSkipped })
        .from(connectors)
        .where(
          and(
            eq(connectors.id, connector.id),
            eq(connectors.status, "active"),
            isNull(connectors.deletedAt),
            isNotNull(connectors.toolsHash),
          ),
        )
        .for("update");
      if (!locked || locked.url !== connector.url) return undefined;
      const target = { connectorId: connector.id, name: connector.name };
      if (listed !== null) {
        await tx
          .update(connectors)
          .set({ resourcesListed: listed })
          .where(eq(connectors.id, connector.id));
      }
      if (live === undefined) {
        const reason = skipped ?? "proxy_unavailable";
        if (locked.before !== reason) {
          await tx
            .update(connectors)
            .set({ resourcesSkipped: reason })
            .where(eq(connectors.id, connector.id));
          await recordAudit(tx, {
            action: "mcp.connector.resource_templates_skipped",
            actor: SYSTEM_ACTOR,
            target: { ...target, reason },
          });
        }
        return { listed, changed: 0, added: 0, removed: 0, skipped: reason };
      }
      const stored = await loadTemplates(tx, connector.id, { forUpdate: true });
      const drift = applyTemplateDrift(stored, live);
      await writeTemplateDrift(tx, connector.id, drift);
      if (locked.before !== null) {
        await tx
          .update(connectors)
          .set({ resourcesSkipped: null, updatedAt: sql`now()` })
          .where(eq(connectors.id, connector.id));
      }
      const first = stored.length === 0;
      if (first && live.templates.length + live.invalid > 0) {
        await recordAudit(tx, {
          action: "mcp.connector.resource_templates_pinned",
          actor: SYSTEM_ACTOR,
          target: {
            ...target,
            listed: live.templates.length,
            invalid: live.invalid,
            truncated: live.truncated,
          },
        });
        return { listed, changed: 0, added: 0, removed: 0 };
      }
      if (!first && drift.changed + drift.added + drift.removed > 0) {
        await recordAudit(tx, {
          action: "mcp.connector.resource_templates_drift",
          actor: SYSTEM_ACTOR,
          target: { ...target, changed: drift.changed, added: drift.added, removed: drift.removed },
        });
      }
      return { listed, changed: drift.changed, added: drift.added, removed: drift.removed };
    });
  } catch (err) {
    logger.warn({ err, connectorId: connector.id }, "connector resources refresh failed");
    return { listed, changed: 0, added: 0, removed: 0, skipped: "write_failed" };
  }
}
