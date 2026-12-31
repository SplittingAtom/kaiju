import { z } from "zod";
import { uuidSchema } from "../common.js";
import { connectorNameSchema } from "../tools.js";

/**
 * Per-session MCP config for Pi (KOBE-111, 62a of KOBE-62; spec D27). Additive: the server sends
 * `run.start.mcp` only to agents whose `hello.capabilities` lists {@link CAPABILITY_MCP}; an older
 * agent never sees the field (the run then has no connector tools, as before).
 *
 * The field names only the run's EFFECTIVE connectors (team-exposed, the run's user has a usable
 * grant, the agent's tool list allows at least the listed tools) and their tools. It carries no
 * URL, no credential and no token: the agent builds Pi's `mcp.json` from its own mcp-proxy URL
 * (`KAIJU_MCP_PROXY_URL`) and its own `kobe.mcp-proxy` session token, so nothing about the upstream
 * server or the user's grant ever reaches the sandbox. Empty `servers` means "no connectors": Pi
 * is then started without the MCP extension.
 */
export const CAPABILITY_MCP = "mcp";

/**
 * KOBE-1067: the agent writes a server's `tool_exposure: "deferred"` into Pi's `mcp.json` and loads
 * Pi's `tool_search`. The server sends `tool_exposure` only to agents announcing this; an older
 * agent (whose schema is strict) gets every connector `direct`, as before.
 */
export const CAPABILITY_MCP_DEFERRED = "mcp_deferred";

/**
 * KOBE-1121 (RS-3, spec connector-resources §4.3): the agent writes a server marked `resources`
 * visible to Pi (`exposure: "direct"`, every unlisted tool still hidden) so Pi offers its resource
 * tools, and hides `list_mcp_resource_templates` when no server has `resource_templates`. The
 * server sends both flags (and servers listed only for their resources) only to agents announcing
 * this; an older agent's strict schema refuses them.
 */
export const CAPABILITY_MCP_RESOURCES = "mcp_resources";

/**
 * KOBE-1076: the agent loads Pi's codemode (scripts that call tools, each call decided by the
 * server) for a run whose `config.codemode` is true. The server sends that flag, and the
 * `codemode` name in draft change notes, only to agents announcing this.
 */
export const CAPABILITY_CODEMODE = "codemode";

export const RUN_MCP_SERVERS_MAX = 64;
export const RUN_MCP_TOOLS_MAX = 256;

/** `mcp__<server segment>__<tool>`: the name Pi registers and kaiju-policy checks. */
const piToolName = z
  .string()
  .max(256)
  .regex(/^mcp__[A-Za-z0-9_]+?__.+$/, "mcp__<server>__<tool>");

export const runMcpServerSchema = z.strictObject({
  /** The connector's name (also Pi's `mcp.json` server key). */
  name: connectorNameSchema,
  connector_id: uuidSchema,
  /** The tools the agent may see: the MCP tool name and its Pi name. */
  tools: z
    .array(z.strictObject({ name: z.string().min(1).max(256), pi_name: piToolName }))
    .max(RUN_MCP_TOOLS_MAX),
  /**
   * KOBE-1067: how Pi declares the tools (`connector-tool-exposure.ts`); absent: `direct`.
   * `deferred`: found through `tool_search`, then called by the same `mcp__<server>__<tool>`
   * name, so kaiju-policy and the server decide every call as before.
   */
  tool_exposure: z.enum(["direct", "deferred"]).optional(),
  /**
   * KOBE-1121: the connector's resources are on for this run (Site CR-1 and Workspace CR-3): Pi
   * offers `list_mcp_resources` / `read_mcp_resource` for it. Such a server may list no tools.
   * Every list and read is still decided by the server, at kaiju-policy and at mcp-proxy.
   */
  resources: z.literal(true).optional(),
  /** KOBE-1121: the connector has approved resource templates (CR-2); only with `resources`. */
  resource_templates: z.literal(true).optional(),
});
export type RunMcpServer = z.infer<typeof runMcpServerSchema>;

export const runMcpContextSchema = z.strictObject({
  servers: z.array(runMcpServerSchema).max(RUN_MCP_SERVERS_MAX),
});
export type RunMcpContext = z.infer<typeof runMcpContextSchema>;
