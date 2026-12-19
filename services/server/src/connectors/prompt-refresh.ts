import { SYSTEM_ACTOR, and, connectors, eq, isNotNull, isNull, sql, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import type { ConnectorProbe, ProbeCredentialKind } from "./probe.js";
import { loadPrompts, writePromptDrift } from "./prompt-store.js";
import { applyPromptDrift, livePrompts, type LivePrompts } from "./prompts.js";

/**
 * The prompts part of a connector refresh or Re-probe (KOBE-988, MCP-6): after the tools were
 * checked, `prompts/list` through the proxy with the same probe credential, then
 * {@link applyPromptDrift} under the connector's row lock. A listing that fails leaves the stored
 * prompts as they were (`prompts_skipped`, audited when the skip starts or its reason changes);
 * an upstream without prompts (method not found) lists none.
 */
export interface PromptRefresh {
  readonly changed: number;
  readonly added: number;
  readonly removed: number;
  /** Why the prompts were not listed (the stored ones stay). */
  readonly skipped?: string;
}

const METHOD_NOT_FOUND = -32601;
const REASON = /^[a-z_]{1,32}$/;

export async function refreshPrompts(
  db: KaijuDb,
  prober: ConnectorProbe,
  connector: { readonly id: string; readonly name: string; readonly url: string },
  secret: { readonly value: string; readonly kind: ProbeCredentialKind } | undefined,
): Promise<PromptRefresh | undefined> {
  const ask = prober.prompts?.bind(prober);
  if (ask === undefined) return undefined;
  const answer = await ask(connector.url, secret?.value, connector.id, secret?.kind ?? "api_key", {
    method: "prompts/list",
  });
  let live: LivePrompts | undefined;
  let skipped: string | undefined;
  if (answer.ok) {
    live = livePrompts(answer.prompts ?? [], answer.invalid ?? 0, answer.truncated === true);
  } else if (answer.failure === "rpc_error" && answer.code === METHOD_NOT_FOUND) {
    live = { prompts: [], invalid: 0, truncated: false };
  } else {
    skipped = REASON.test(answer.failure) ? answer.failure : "proxy_unavailable";
  }
  try {
    return await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ url: connectors.url, before: connectors.promptsSkipped })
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
      if (live === undefined) {
        const reason = skipped ?? "proxy_unavailable";
        if (locked.before !== reason) {
          await tx
            .update(connectors)
            .set({ promptsSkipped: reason })
            .where(eq(connectors.id, connector.id));
          await recordAudit(tx, {
            action: "mcp.connector.prompts_skipped",
            actor: SYSTEM_ACTOR,
            target: { ...target, reason },
          });
        }
        return { changed: 0, added: 0, removed: 0, skipped: reason };
      }
      const stored = await loadPrompts(tx, connector.id, { forUpdate: true });
      const drift = applyPromptDrift(stored, live);
      await writePromptDrift(tx, connector.id, drift);
      if (locked.before !== null) {
        await tx
          .update(connectors)
          .set({ promptsSkipped: null, updatedAt: sql`now()` })
          .where(eq(connectors.id, connector.id));
      }
      const first = stored.length === 0;
      if (first && live.prompts.length + live.invalid > 0) {
        await recordAudit(tx, {
          action: "mcp.connector.prompts_pinned",
          actor: SYSTEM_ACTOR,
          target: {
            ...target,
            prompts: live.prompts.length,
            invalid: live.invalid,
            truncated: live.truncated,
          },
        });
      } else if (!first && drift.changed.length + drift.added.length + drift.removed.length > 0) {
        await recordAudit(tx, {
          action: "mcp.connector.prompts_drift",
          actor: SYSTEM_ACTOR,
          target: {
            ...target,
            changed: [...drift.changed],
            added: [...drift.added],
            removed: [...drift.removed],
          },
        });
      }
      return first
        ? { changed: 0, added: 0, removed: 0 }
        : {
            changed: drift.changed.length,
            added: drift.added.length,
            removed: drift.removed.length,
          };
    });
  } catch (err) {
    logger.warn({ err, connectorId: connector.id }, "connector prompts refresh failed");
    return { changed: 0, added: 0, removed: 0, skipped: "write_failed" };
  }
}
