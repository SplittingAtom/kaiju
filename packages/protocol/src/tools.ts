import { z } from "zod";
import { riskClassSchema, uuidSchema, type RiskClass } from "./common.js";

/**
 * Tool identity and risk. **The server derives every `ToolDescriptor` from its own registry; nothing
 * the sandbox says about a tool (source, annotations, risk) is used for a decision.** `policy.check`
 * carries only the tool name and input. Resolution (KOBE-35, KOBE-58/59):
 *   1. `BUILTIN_TOOLS[name]` — Pi 1.0.0 built-ins and kaiju-tools, fixed below;
 *   2. `mcp__<server>__<tool>` — the site's pinned `tools/list` snapshot for that connector
 *      (D27, SHA-256 pinned; a drifted tool is disabled), annotations from the snapshot;
 *   3. anything else → unknown: the engine **denies** with reason `unknown_tool` (fail closed).
 */

/** MCP tool annotations (MCP 2025-11-25 / 2026-07-28 hint names; verified in Pi 1.0.0 too). */
export const toolAnnotationsSchema = z.strictObject({
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});
export type ToolAnnotations = z.infer<typeof toolAnnotationsSchema>;

/** `pi` = Pi built-ins; `kaiju` = kaiju-tools extension; `mcp` = connector tool via the MCP proxy. */
export const toolSourceSchema = z.enum(["pi", "kaiju", "mcp"]);
export type ToolSource = z.infer<typeof toolSourceSchema>;

/**
 * Where a tool's effects land. `sandbox`: the user's own sandbox (/workspace, /tmp), bounded by
 * gVisor and the egress proxy — D29: "shell and file tools are bounded by the sandbox and egress
 * policy". `kaiju`: Kaiju-owned, team-scoped storage (artifacts, shared files, memory). `external`:
 * a third-party system via the MCP proxy. SPECULATIVE reading for KOBE-35: in `ask-on-write`,
 * `sandbox`/`kaiju` tools are not prompted for by risk class alone (deny/ask rules and `ask-all`
 * still apply); `external` tools follow the risk class.
 */
export const toolScopeSchema = z.enum(["sandbox", "kaiju", "external"]);
export type ToolScope = z.infer<typeof toolScopeSchema>;

export const toolDescriptorSchema = z.strictObject({
  /** Tool name as Pi sees it, e.g. `bash`, `mcp__jira__create_issue`. */
  name: z.string().min(1).max(256),
  source: toolSourceSchema,
  /** Registry id of the MCP connector when `source` is `mcp`. */
  connector_id: uuidSchema.optional(),
  risk: riskClassSchema,
  open_world: z.boolean(),
  scope: toolScopeSchema,
});
export type ToolDescriptor = z.infer<typeof toolDescriptorSchema>;

export interface BuiltinTool {
  readonly source: "pi" | "kaiju";
  readonly risk: RiskClass;
  readonly open_world: boolean;
  readonly scope: ToolScope;
  /**
   * Input pointer an agent-file shorthand like `bash:rm -rf*` matches against (KOBE-45): where the
   * tool reads or acts (grep/find search a `path`; their `pattern` is a regex/glob, not a place).
   */
  readonly primary_arg?: string;
  readonly note?: string;
}

/**
 * Pi's codemode (KOBE-1076): a script that calls tools. An agent has it only with `codemode: true`
 * in its file; the server denies it to every other run and decides each call inside a script.
 */
export const CODEMODE_TOOL = "codemode";

/**
 * Built-in risk table. Pi names VERIFIED in `@earendil-works/pi-coding-agent@1.0.0`
 * (dist/core/tools, docs/mcp.md, docs/codemode.md). kaiju-tools names from spec D13; their risk is
 * SPECULATIVE until KOBE-55/56 (D24: personal `remember` needs no approval — that is an engine
 * allow rule, not a lower risk class).
 */
export const BUILTIN_TOOLS: Readonly<Record<string, BuiltinTool>> = {
  read: { source: "pi", risk: "read", scope: "sandbox", open_world: false, primary_arg: "/path" },
  grep: {
    source: "pi",
    risk: "read",
    scope: "sandbox",
    open_world: false,
    primary_arg: "/path",
  },
  find: {
    source: "pi",
    risk: "read",
    scope: "sandbox",
    open_world: false,
    primary_arg: "/path",
  },
  ls: { source: "pi", risk: "read", scope: "sandbox", open_world: false, primary_arg: "/path" },
  edit: { source: "pi", risk: "write", scope: "sandbox", open_world: false, primary_arg: "/path" },
  write: { source: "pi", risk: "write", scope: "sandbox", open_world: false, primary_arg: "/path" },
  bash: {
    source: "pi",
    risk: "destructive",
    scope: "sandbox",
    open_world: true,
    primary_arg: "/command",
  },
  powershell: {
    source: "pi",
    risk: "destructive",
    scope: "sandbox",
    open_world: true,
    primary_arg: "/command",
  },
  [CODEMODE_TOOL]: {
    source: "pi",
    scope: "sandbox",
    risk: "read",
    open_world: false,
    note: "orchestrates other tools; each nested call is checked on its own (Pi 1.0.0 runs nested calls through tool_call handlers with ids <parent>/<n>)",
  },
  tool_search: { source: "pi", risk: "read", scope: "sandbox", open_world: false },
  list_mcp_resources: { source: "pi", risk: "read", scope: "external", open_world: true },
  list_mcp_resource_templates: { source: "pi", risk: "read", scope: "external", open_world: true },
  read_mcp_resource: { source: "pi", risk: "read", scope: "external", open_world: true },
  create_artifact: { source: "kaiju", risk: "write", scope: "kaiju", open_world: false },
  update_artifact: { source: "kaiju", risk: "write", scope: "kaiju", open_world: false },
  share_file: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/path",
  },
  /** KOBE-576: commits the member's checked-out project working copy (needs project.access write). */
  commit_project: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/message",
  },
  /** KOBE-1211: shared-file-tools.ts. Deleting asks every time (`ALWAYS_ASK_TOOLS`). */
  save_shared_files: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/folder",
  },
  delete_shared_files: {
    source: "kaiju",
    risk: "destructive",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/folder",
  },
  /** KOBE-442: the member's private Workbench draft from `/workspace/skills/<folder>/`. */
  save_skill_draft: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/folder",
  },
  /**
   * KOBE-962 (skill builder SB-8, SB-D2): the member's skill draft in Kaiju's database. Edits and
   * test prompts change or run only the member's private draft, so they are not prompted in
   * ask-on-write (`PROMPT_EXEMPT_KAIJU_TOOLS`); the eval tool only estimates (the member clicks
   * Run, SB-14). Deny/ask rules and `ask-all` still apply.
   */
  read_skill_draft: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/draft_id",
  },
  edit_skill_draft: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/draft_id",
  },
  test_skill_draft: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/draft_id",
  },
  run_skill_draft_eval: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/draft_id",
  },
  suggest_cases: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/draft_id",
  },
  /**
   * KOBE-1034 (Agent builder 5.6, AB-3, AB-4): an agent draft the member may edit, in Kaiju's
   * database. Edits change only a draft (every agent change is a revision with Undo; widenings
   * wait for the member's Confirm) and a test prompt is one normal turn, so they are not prompted
   * in ask-on-write (`PROMPT_EXEMPT_KAIJU_TOOLS`); the dry run, estimates, usage and model
   * comparison write nothing. Deny/ask rules and `ask-all` still apply.
   */
  read_agent_draft: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  edit_agent_draft: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  edit_agent_scenarios: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  test_agent_draft: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  dry_run_agent_draft: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  run_agent_scenarios: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  run_agent_orbit: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  read_agent_draft_usage: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  compare_agent_models: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/agent_id",
  },
  /**
   * KOBE-462: proposes a new content for a workspace file and writes nothing (the member commits
   * it in the web), so it is a read: not prompted in ask-on-write; deny/ask rules still apply.
   */
  propose_file_edit: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/path",
  },
  /**
   * KOBE-484: asks the run owner's client to open a workspace file; writes nothing and reads no
   * content, so it is a read: not prompted in ask-on-write; deny/ask rules still apply.
   */
  open_file: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/path",
  },
  /**
   * KOBE-464: runs Python in the thread's kernel in the sandbox, so it is treated like `bash`
   * (risk destructive, scope sandbox): the team's tool policy applies unchanged (NB3).
   */
  run_python: {
    source: "kaiju",
    risk: "destructive",
    scope: "sandbox",
    open_world: false,
    primary_arg: "/code",
  },
  /**
   * KOBE-848: runs the `.py` file the member has open in the editor, in the conversation's kernel,
   * shown in the member's run pane. A Kaiju-scoped write on purpose: it asks in `ask-on-write`
   * (the default), Dangerous mode never lifts that prompt, and auto/scheduled runs deny it unless
   * a team allow rule lists it. The server's editor-file guard limits it to the viewed file.
   */
  editor_run: {
    source: "kaiju",
    risk: "write",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/path",
  },
  /** KOBE-848: reads the open file's run pane (Run Output, Log, Variables); writes nothing. */
  editor_read: {
    source: "kaiju",
    risk: "read",
    scope: "kaiju",
    open_world: false,
    primary_arg: "/path",
  },
  /**
   * KOBE-1167 (AU-12): asks the run's member one to four questions and waits for the answer;
   * writes nothing, so it is a read that asks nobody for approval. A deny rule (or an agent's
   * `tools.deny`) turns it off.
   */
  ask_user: { source: "kaiju", risk: "read", scope: "kaiju", open_world: false },
  remember: { source: "kaiju", risk: "write", scope: "kaiju", open_world: false },
  recall: { source: "kaiju", risk: "read", scope: "kaiju", open_world: false },
  /** KOBE-399: shows one saved memory the run was given or recalled; writes nothing. */
  show_memory_item: { source: "kaiju", risk: "read", scope: "kaiju", open_world: false },
};

/**
 * D29 risk rule for MCP tools from the pinned snapshot: readOnly → read; explicit
 * `destructiveHint: false` → write; otherwise (incl. unannotated) → destructive.
 */
export function riskFromAnnotations(annotations: ToolAnnotations): RiskClass {
  if (annotations.readOnlyHint === true) return "read";
  if (annotations.destructiveHint === false) return "write";
  return "destructive";
}

/** Unannotated tools count as open-world (MCP default). */
export function isOpenWorld(annotations: ToolAnnotations): boolean {
  return annotations.openWorldHint ?? true;
}

/** Server-side resolution of a tool name. `undefined` = unknown tool → deny. */
export interface ToolRegistry {
  resolve(teamId: string, toolName: string): Promise<ToolDescriptor | undefined>;
}

/** Descriptor for a built-in, or `undefined` if the name is not built in. */
export function builtinToolDescriptor(name: string): ToolDescriptor | undefined {
  const tool = Object.hasOwn(BUILTIN_TOOLS, name) ? BUILTIN_TOOLS[name] : undefined;
  if (tool === undefined) return undefined;
  return {
    name,
    source: tool.source,
    risk: tool.risk,
    open_world: tool.open_world,
    scope: tool.scope,
  };
}

/**
 * Connector names (site registry, D27) and Pi's MCP tool names. Pi 1.0.0 (verified, docs/mcp.md)
 * names a tool `mcp__<server>__<tool>`, replacing every character other than letters, digits and
 * `_` with `_`, and treats server names differing only in `-`/`_` as the same server. Kaiju connector
 * names are lowercase `[a-z0-9]` runs joined by single `-` or `_` — no `__`, no leading/trailing
 * separator — so the server segment never contains `__` or ends in `_`, and the first `__` after
 * `mcp__` always separates server from tool (tool names may contain `__`). KOBE-59 enforces this
 * and uniqueness of `mcpServerSegment(name)` site-wide.
 *
 * Resolution is by server state, never by parsing alone: the server maps the segment to a
 * `connector_id` through the run's own exposed connectors (`run.start` `config.mcp_servers`), then
 * finds the tool by its Pi name in that connector's pinned snapshot (KOBE-59 stores the Pi name,
 * including any collision hash suffix Pi adds). No match → unknown tool → deny.
 */
export const connectorNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/, "connector name");

export function mcpServerSegment(connectorName: string): string {
  return connectorName.replace(/[^A-Za-z0-9_]/g, "_");
}

export function parseMcpToolName(
  toolName: string,
): { readonly server_segment: string; readonly tool_segment: string } | undefined {
  if (!toolName.startsWith("mcp__")) return undefined;
  const rest = toolName.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0) return undefined;
  const tool = rest.slice(separator + 2);
  return tool === "" ? undefined : { server_segment: rest.slice(0, separator), tool_segment: tool };
}
