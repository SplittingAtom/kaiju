import { previousToolNames, renamedBuiltinToolName, type KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { ApprovalService } from "../approvals/index.js";
import { createRenamesSource } from "../kaiju-mcp/renames.js";
import { logger } from "../logger.js";
import { createDbMcpCatalog } from "../mcp/catalog.js";
import { createResourceGate } from "../mcp/resources/gate.js";
import { createPolicyEngine } from "../policy/engine.js";
import { createToolRegistry } from "../policy/registry.js";
import { createDbRuleSource, createDbSettingsSource } from "../policy/rule-store.js";

export type PolicyParts = ReturnType<typeof createPolicyParts>;

/**
 * One policy engine for both enforcement points (D29): the sandbox's policy.check and the MCP
 * proxy's re-check. MCP tools resolve from the pinned connector snapshots (KOBE-58 catalog).
 * Approvals judge remember choices by the same registry (KOBE-289). KOBE-1109: from
 * createServerDeps, unchanged.
 */
export function createPolicyParts(options: ServerDepsOptions, db: KaijuDatabase["db"]) {
  const mcpCatalog = createDbMcpCatalog(db);
  const toolRegistry = createToolRegistry(mcpCatalog);
  const approvals = new ApprovalService({
    registry: toolRegistry,
    publicUrl: new URL(options.publicUrl).origin,
    ...(options.sandboxWire?.tuning?.runMaxEvents === undefined
      ? {}
      : { runMaxEvents: options.sandboxWire.tuning.runMaxEvents }),
    ...options.approvals,
    db,
    ...(options.approvalKeys ? { keys: options.approvalKeys } : {}),
  });
  const renames = createRenamesSource(db);
  const policySources = {
    rules: createDbRuleSource(db),
    settings: createDbSettingsSource(db),
    registry: toolRegistry,
    connectors: mcpCatalog,
    // KOBE-1119: Pi's MCP resource tools, for connectors with resources on.
    resources: createResourceGate(db),
    onError: (err: unknown) => logger.error({ err }, "policy engine error (denied)"),
    // KOBE-826: a built-in tool called by its pre-rename name is refused with its new name, and
    // deny and ask rules also match every tool's pre-rename names (never allow rules).
    renamed: async (name: string) => renamedBuiltinToolName(await renames.get(), name),
    previousNames: async (tool: { readonly name: string }) =>
      previousToolNames(await renames.get(), tool.name),
  };
  const policyEngine = createPolicyEngine(policySources);
  return { toolRegistry, policySources, policyEngine, approvals };
}
