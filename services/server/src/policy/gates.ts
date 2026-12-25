import type { JsonObject, PolicyInput, PolicyReason, ToolDescriptor } from "@kaiju/protocol";
import { allowListLimits } from "./agent-allow.js";
import { matchAgentToolEntry } from "./patterns.js";

export type ConnectorExposure = "read_only" | "all" | "custom";

/**
 * A connector's state in the active team (D27), from the server's own records (KOBE-58/59 own the
 * tables). The engine never takes enablement or exposure from the sandbox.
 */
export interface ConnectorPolicyState {
  readonly enabled: boolean;
  readonly exposure: ConnectorExposure;
  /** Pi tool names enabled under `custom` exposure. */
  readonly enabled_tools: readonly string[];
  /** Pi tool names whose pinned snapshot changed and await re-approval (D27). */
  readonly drifted_tools: readonly string[];
}

/**
 * Pi's MCP resource tools (`list_mcp_resources`, `list_mcp_resource_templates`,
 * `read_mcp_resource`) name a connector only in their input (`server`), so they are not MCP
 * tools to the engine. KOBE-1119 (connector resources, CR-4): with a resource gate
 * (`resourceGate`, mcp/resources/gate.ts: the connector `server` names has resources on in the
 * team, and a read's URI passes CR-5) its reasons decide; without one they are not available.
 */
export const RESOURCE_TOOLS: ReadonlySet<string> = new Set([
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

/** One of Pi's resource tools, by the server's own descriptor (never by its name alone). */
export function isResourceTool(tool: Pick<ToolDescriptor, "source" | "name">): boolean {
  return tool.source === "pi" && RESOURCE_TOOLS.has(tool.name);
}

export function checkAvailable(
  tool: ToolDescriptor,
  /** The resource gate's reasons for a resource tool (KOBE-1119); undefined: no gate. */
  resourceGate?: readonly PolicyReason[],
): PolicyReason[] {
  if (!isResourceTool(tool)) return [];
  if (resourceGate !== undefined) return [...resourceGate];
  return [
    {
      code: "not_available",
      stage: "team_deny",
      message: `${tool.name} is not available: MCP resources are not supported in this version.`,
    },
  ];
}

/**
 * Agent frontmatter `tools.deny` / `tools.allow` (D19), part of the team-deny stage. `tools.deny`
 * entries deny; `tools.allow` restricts the agent to the listed tools where it limits them
 * (`allowListLimits`: connector tools whenever it is not empty, built-ins only when it names one;
 * KOBE-776). Neither ever removes a prompt: an agent file is written by a builder, not the user.
 */
export function checkAgentTools(
  agent: PolicyInput["agent"],
  tool: ToolDescriptor,
  input: JsonObject,
  /** Names the tool had before a rename (KOBE-826): `tools.deny` also matches them, never allow. */
  previousNames: readonly string[] = [],
  /** The input under the sandbox folder's other name (KOBE-827): `tools.deny` only, never allow. */
  folderViews: readonly JsonObject[] = [],
): PolicyReason[] {
  const names = [tool, ...previousNames.map((name) => ({ ...tool, name }))];
  const inputs = [input, ...folderViews];
  const denied = agent.tools_deny.find((e) =>
    names.some((t) => inputs.some((i) => matchAgentToolEntry(e, t, i, "restrict"))),
  );
  if (denied !== undefined) {
    return [
      {
        code: "agent_tool_deny",
        stage: "team_deny",
        message: `This agent may not use ${tool.name} (tools.deny: ${denied.slice(0, 200)}).`,
      },
    ];
  }
  if (
    allowListLimits(agent.tools_allow, tool) &&
    !agent.tools_allow.some((e) => matchAgentToolEntry(e, tool, input, "loosen"))
  ) {
    return [
      {
        code: "agent_tool_deny",
        stage: "team_deny",
        message: `${tool.name} is not in this agent's tools.allow list.`,
      },
    ];
  }
  return [];
}

function exposureAllows(
  exposure: ConnectorExposure,
  tool: ToolDescriptor,
  state: ConnectorPolicyState,
): boolean {
  if (exposure === "all") return true;
  if (exposure === "read_only") return tool.risk === "read";
  return state.enabled_tools.includes(tool.name);
}

/**
 * MCP tools only (D27): the connector must be enabled in the team, the tool must not have drifted,
 * and the team's exposure must include it. The exposure in the input (filled by the caller) and
 * the server's state must both allow the call.
 */
export function checkConnector(
  input: PolicyInput,
  tool: ToolDescriptor,
  state: ConnectorPolicyState | undefined,
): PolicyReason[] {
  if (tool.source !== "mcp") return [];
  if (state === undefined || !state.enabled || tool.connector_id === undefined) {
    return [
      {
        code: "connector_not_enabled",
        stage: "team_deny",
        message: "This connector is not enabled in your team.",
      },
    ];
  }
  if (state.drifted_tools.includes(tool.name)) {
    return [
      {
        code: "tool_drifted",
        stage: "team_deny",
        message: `${tool.name} changed since it was approved and is disabled until an admin re-approves it.`,
      },
    ];
  }
  const claimed = input.context.connector_exposure ?? "read_only";
  const allowed = [state.exposure, claimed].every((e) => exposureAllows(e, tool, state));
  if (!allowed) {
    return [
      {
        code: "connector_exposure",
        stage: "team_deny",
        message: `${tool.name} is not exposed to agents in your team (${state.exposure.replace("_", "-")}).`,
      },
    ];
  }
  return [];
}
