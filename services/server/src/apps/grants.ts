import { createHash } from "node:crypto";
import {
  and,
  appToolGrants,
  connectorUiResources,
  eq,
  inArray,
  SYSTEM_ACTOR,
  withTeam,
  type AuditActor,
  type KaijuTx,
  type PinnedTool,
} from "@kaiju/db";
import { canonicalJson } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";

/**
 * App write grants (KOBE-642, APP-GRANT contract): a team admin lets ONE MCP App (a connector's
 * pinned `ui://` template) call ONE write tool of that connector. A grant holds what the admin
 * approved (the tool's input-schema hash and annotations, the template's pinned hash) and is void
 * the moment the pins say otherwise; a void grant is deleted (cleared, never suspended), here at
 * the first read that sees it and by {@link clearStaleAppGrants} after a re-approval or refresh.
 */
export type GrantRow = typeof appToolGrants.$inferSelect;

export type StaleReason = "tool_changed" | "tool_removed" | "template_changed";

/**
 * Why a grant was cleared: void against the pins ({@link StaleReason}), or removed with what it
 * hangs on before that row goes (the template, the connector's server, the team's enablement).
 */
export type ClearReason =
  StaleReason | "template_removed" | "connector_url_changed" | "connector_disabled";

/** SHA-256 (hex) of the canonical JSON of a tool's pinned input schema. */
export const inputSchemaSha256 = (tool: Pick<PinnedTool, "input_schema">): string =>
  createHash("sha256").update(canonicalJson(tool.input_schema), "utf8").digest("hex");

const sameAnnotations = (a: PinnedTool["annotations"], b: PinnedTool["annotations"]): boolean =>
  canonicalJson(a) === canonicalJson(b);

/**
 * Why a grant no longer matches the pins, or undefined while it does. `tools` is the connector's
 * snapshot; `templateHash` the template's pinned hash while it is approved (else undefined). A
 * tool that is new upstream (drifted with no approved definition) counts as removed.
 */
export function staleReason(
  grant: Pick<GrantRow, "toolName" | "inputSchemaSha256" | "annotations" | "templatePinnedHash">,
  tools: readonly PinnedTool[],
  templateHash: string | undefined,
): StaleReason | undefined {
  const tool = tools.find((t) => t.name === grant.toolName);
  if (!tool || (tool.status === "drifted" && !tool.proposed)) return "tool_removed";
  if (
    inputSchemaSha256(tool) !== grant.inputSchemaSha256 ||
    !sameAnnotations(tool.annotations, grant.annotations)
  ) {
    return "tool_changed";
  }
  if (templateHash === undefined || templateHash !== grant.templatePinnedHash) {
    return "template_changed";
  }
  return undefined;
}

/** The approved templates' pinned hashes of these connectors, keyed `connectorId uri`. */
export async function approvedTemplateHashes(
  tx: KaijuTx,
  connectorIds: readonly string[],
): Promise<Map<string, string>> {
  if (connectorIds.length === 0) return new Map();
  const rows = await tx
    .select({
      connectorId: connectorUiResources.connectorId,
      uri: connectorUiResources.uri,
      pinnedHash: connectorUiResources.pinnedHash,
    })
    .from(connectorUiResources)
    .where(
      and(
        inArray(connectorUiResources.connectorId, [...connectorIds]),
        eq(connectorUiResources.approved, true),
      ),
    );
  return new Map(rows.map((r) => [templateKey(r.connectorId, r.uri), r.pinnedHash]));
}

export const templateKey = (connectorId: string, uri: string): string => `${connectorId} ${uri}`;

/** Deletes void grants and audits each (system actor), inside the team's transaction. */
export async function clearGrants(
  tx: KaijuTx,
  teamId: string,
  stale: readonly { readonly grant: GrantRow; readonly reason: ClearReason }[],
  /** Who cleared them: the system, or `request` for the signed-in person's action. */
  actor: AuditActor | "request" = SYSTEM_ACTOR,
): Promise<void> {
  if (stale.length === 0) return;
  await tx.delete(appToolGrants).where(
    and(
      eq(appToolGrants.teamId, teamId),
      inArray(
        appToolGrants.id,
        stale.map((s) => s.grant.id),
      ),
    ),
  );
  for (const { grant, reason } of stale) {
    await recordAudit(tx, {
      action: "mcp.app_grant.cleared",
      teamId,
      ...(actor === "request" ? {} : { actor }),
      target: {
        grantId: grant.id,
        connectorId: grant.connectorId,
        templateUri: grant.templateUri,
        tool: grant.toolName,
        reason,
      },
    });
  }
}

/**
 * Splits a team's grants of connectors into the ones that still match and the void ones. `tools`
 * maps a connector id to its snapshot.
 */
export function partitionGrants(
  grants: readonly GrantRow[],
  tools: ReadonlyMap<string, readonly PinnedTool[]>,
  templates: ReadonlyMap<string, string>,
): { valid: GrantRow[]; stale: { grant: GrantRow; reason: StaleReason }[] } {
  const valid: GrantRow[] = [];
  const stale: { grant: GrantRow; reason: StaleReason }[] = [];
  for (const g of grants) {
    const reason = staleReason(
      g,
      tools.get(g.connectorId) ?? [],
      templates.get(templateKey(g.connectorId, g.templateUri)),
    );
    if (reason) stale.push({ grant: g, reason });
    else valid.push(g);
  }
  return { valid, stale };
}

/**
 * The write tools this app may call: tool name → grant id, for the app's template only (a grant
 * of another template of the connector does not count, ac-3). Void grants are cleared on the way.
 */
export async function appGrants(
  db: Parameters<typeof withTeam>[0],
  teamId: string,
  connectorId: string,
  uri: string,
  tools: readonly PinnedTool[],
): Promise<Map<string, string>> {
  return withTeam(db, teamId, async (tx) => {
    const rows = await tx
      .select()
      .from(appToolGrants)
      .where(
        and(
          eq(appToolGrants.teamId, teamId),
          eq(appToolGrants.connectorId, connectorId),
          eq(appToolGrants.templateUri, uri),
        ),
      );
    if (rows.length === 0) return new Map<string, string>();
    const templates = await approvedTemplateHashes(tx, [connectorId]);
    const { valid, stale } = partitionGrants(rows, new Map([[connectorId, tools]]), templates);
    await clearGrants(tx, teamId, stale);
    return new Map(valid.map((g) => [g.toolName, g.id]));
  });
}
