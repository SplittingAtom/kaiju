import {
  RESOURCE_URI_FAULTS,
  resourceOpOfPiTool,
  resourceUriFault,
  type ConnectorResourceOp,
  type KaijuDb,
} from "@kaiju/db";
import type {
  JsonObject,
  PolicyDecision,
  PolicyInput,
  PolicyReason,
  ToolDescriptor,
} from "@kaiju/protocol";
import type { ResourceGateSource } from "../../policy/engine.js";
import { isResourceTool } from "../../policy/gates.js";
import { runHasConnector, type ActiveRunContext } from "../run-context.js";
import {
  loadResourceConnectors,
  loadRunConnectors,
  sendsUriAsHeader,
  type ResourceConnector,
} from "./state.js";

/**
 * The policy mapping of Pi's three MCP resource tools (KOBE-1119, RS-1; CR-4, CR-5). Pi names the
 * connector only in the input (`server`, its run-config name), so the server maps it to the team's
 * connector itself:
 *
 * - **Engine gate** (team-level, the same under every run, so sibling runs agree): the named
 *   connector has resources on (Site switch CR-1, Workspace switch CR-3, active, enabled in the
 *   team); a read names a server and a URI that passes CR-5. A listing without `server` (Pi fans
 *   it out) needs at least one such connector; mcp-proxy then decides each connector's listing.
 * - **Run guard** (sandbox `policy.check`): the connector is one of the run's own (`run.start.mcp`,
 *   not turned off for the conversation); a listing without `server` needs one in the run. The
 *   proxy's decision checks the same for the run the thread names (decide.ts).
 *
 * Reads are read-only (risk `read` in the registry), so they run without asking unless a rule asks.
 */

const deny = (
  code: "not_available" | "invalid_input" | "connector_not_in_run",
  message: string,
): PolicyReason => ({
  code,
  stage: code === "invalid_input" ? "site_deny" : "team_deny",
  message,
});

const serverOf = (input: JsonObject): string | undefined | null => {
  const server = input.server;
  if (server === undefined) return undefined;
  return typeof server === "string" && server.length > 0 && server.length <= 64 ? server : null;
};

/** The gate's reasons for one resource tool call, given the team's resource connectors (pure). */
export function resourceGateReasons(
  op: ConnectorResourceOp,
  input: JsonObject,
  available: readonly ResourceConnector[],
): PolicyReason[] {
  const server = serverOf(input);
  if (server === null) return [deny("invalid_input", "server must name one connector.")];
  if (server === undefined) {
    if (op === "resource_read") {
      return [deny("invalid_input", "read_mcp_resource needs the server that has the resource.")];
    }
    return available.length > 0
      ? []
      : [deny("not_available", "No connector in this workspace offers resources to agents.")];
  }
  const connector = available.find((c) => c.name === server);
  if (connector === undefined) {
    return [
      deny(
        "not_available",
        `${server.slice(0, 64)} offers no resources to agents in this workspace.`,
      ),
    ];
  }
  if (op !== "resource_read") return [];
  const fault = resourceUriFault(input.uri, { headerSafe: sendsUriAsHeader(connector) });
  return fault === undefined ? [] : [deny("invalid_input", RESOURCE_URI_FAULTS[fault])];
}

/** The engine's resource gate over Postgres: the team's resource connectors, read per decision. */
export function createResourceGate(db: KaijuDb): ResourceGateSource {
  return {
    async check(input: PolicyInput) {
      const op = resourceOpOfPiTool(input.tool.name);
      if (op === undefined) return [deny("not_available", "Not a resource tool.")];
      return resourceGateReasons(op, input.input, await loadResourceConnectors(db, input.team_id));
    },
  };
}

type RunConnectors = Pick<ActiveRunContext, "mcpConnectorIds" | "connectorsOff">;

/** The run guard's refusal for one resource tool call (pure); undefined: the run may use it. */
export function resourceRunRefusal(
  input: JsonObject,
  available: readonly ResourceConnector[],
  run: RunConnectors,
): PolicyReason | undefined {
  const inRun = available.filter((c) => runHasConnector(run, c.id));
  const server = serverOf(input);
  if (typeof server === "string") {
    return inRun.some((c) => c.name === server)
      ? undefined
      : deny(
          "connector_not_in_run",
          "This connector is not available to this run (it is off for this conversation, or the agent does not use it).",
        );
  }
  return inRun.length > 0
    ? undefined
    : deny("connector_not_in_run", "No connector of this run offers resources.");
}

/**
 * The sandbox `policy.check` guard: an engine allow or ask of a resource tool stands only when the
 * run itself has the connector. An engine deny stands; other tools pass unchanged.
 */
export async function guardResourceToolCall(
  db: KaijuDb,
  target: { readonly teamId: string },
  runId: string,
  decision: PolicyDecision,
  tool: Pick<ToolDescriptor, "source" | "name">,
  input: unknown,
): Promise<PolicyDecision> {
  if (!isResourceTool(tool) || decision.effect === "deny") return decision;
  const refuse = (reason: PolicyReason): PolicyDecision => ({
    effect: "deny",
    risk: decision.risk,
    reasons: [reason],
  });
  try {
    const run = await loadRunConnectors(db, target.teamId, runId);
    if (run === undefined) return refuse(deny("connector_not_in_run", "The run was not found."));
    const available = await loadResourceConnectors(db, target.teamId);
    const refusal = resourceRunRefusal((input ?? {}) as JsonObject, available, run);
    return refusal === undefined ? decision : refuse(refusal);
  } catch {
    return refuse(
      deny("not_available", "The connector's resources could not be checked; try again."),
    );
  }
}
