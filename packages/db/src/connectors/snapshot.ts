import { z } from "zod";
import { paramHeadersValid } from "./param-headers.js";
import { UI_RESOURCE_URI_PATTERN } from "./ui-resources.js";

/**
 * One pinned tool of a connector's `tools/list` snapshot (D27), as stored in
 * `connectors.tools_snapshot`. KOBE-59 writes snapshots (SHA-256 pin per tool, drift → `drifted`);
 * the MCP proxy (KOBE-58) serves `tools/list` from them, never from the live upstream, so a server
 * cannot change a description or schema under an agent without re-approval.
 *
 * Read side fails closed: an entry that does not parse is not offered and cannot be called.
 */

/** MCP tool names (2025-11-25): 1–128 of `[A-Za-z0-9_.-]`. */
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
/** Pi's name for a connector tool: `mcp__<server segment>__<tool segment>` (letters, digits, `_`). */
export const PI_TOOL_NAME_PATTERN = /^mcp__[A-Za-z0-9_]+__[A-Za-z0-9_]+$/;

const jsonObject = z.record(z.string(), z.unknown());

export const pinnedToolAnnotationsSchema = z.object({
  title: z.string().max(256).optional(),
  readOnlyHint: z.boolean().optional(),
  destructiveHint: z.boolean().optional(),
  idempotentHint: z.boolean().optional(),
  openWorldHint: z.boolean().optional(),
});

/**
 * The tool's MCP Apps `_meta.ui`: the template it opens (`resourceUri`, KOBE-433) and who may
 * see it (`visibility`, KOBE-435). Part of the tool's pin when present, so pointing a tool at
 * another template or changing its visibility is drift.
 */
export const pinnedToolUiSchema = z.strictObject({
  resource_uri: z.string().max(2048).regex(UI_RESOURCE_URI_PATTERN).optional(),
  /**
   * `_meta.ui.visibility` (KOBE-435, MA6), only when it differs from the default
   * `["model", "app"]`: sorted, known values only. Without `"model"` the tool is never offered
   * to or callable by Pi; without `"app"` no app may call it.
   */
  visibility: z
    .array(z.enum(["app", "model"]))
    .max(2)
    .optional(),
});
export type PinnedToolUi = z.infer<typeof pinnedToolUiSchema>;

/**
 * What a drifted tool's live definition says now (KOBE-102). The entry's own fields stay the
 * approved ones until a site admin re-approves; nothing reads `proposed` except the review UI.
 */
export const proposedToolSchema = z.object({
  title: z.string().max(256).optional(),
  description: z.string().max(16_384).default(""),
  input_schema: jsonObject,
  output_schema: jsonObject.optional(),
  annotations: pinnedToolAnnotationsSchema.default({}),
  ui: pinnedToolUiSchema.optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ProposedTool = z.infer<typeof proposedToolSchema>;

export const pinnedToolSchema = z.object({
  /** The upstream server's tool name (what `tools/call` names upstream). */
  name: z.string().regex(MCP_TOOL_NAME_PATTERN),
  /** The name Pi gives it (policy rules, approvals and audit use this one). */
  pi_name: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
  title: z.string().max(256).optional(),
  description: z.string().max(16_384).default(""),
  input_schema: jsonObject,
  output_schema: jsonObject.optional(),
  annotations: pinnedToolAnnotationsSchema.default({}),
  /** The template it opens (MCP Apps), when the server declares one. */
  ui: pinnedToolUiSchema.optional(),
  /** SHA-256 (hex) of the pinned name, description, schema and annotations (and `ui`, when present). */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** `drifted`: the live tool changed since it was pinned; disabled until re-approved (D27). */
  status: z.enum(["pinned", "drifted"]),
  /**
   * Only on a `drifted` tool whose approved definition changed upstream: the live one awaiting
   * re-approval. A `drifted` tool without it is new upstream (the entry holds the live definition).
   */
  proposed: proposedToolSchema.optional(),
});
export type PinnedTool = z.infer<typeof pinnedToolSchema>;

const headersValid = (t: PinnedTool): boolean =>
  paramHeadersValid(t.input_schema) &&
  (t.proposed === undefined || paramHeadersValid(t.proposed.input_schema));

/**
 * The tools of a stored snapshot that parse; anything else is dropped (fail closed). Tools whose
 * `pi_name` or upstream `name` is not unique in the snapshot are dropped too, all of them: Pi maps
 * `get-x`, `get_x` and `get.x` to the same `mcp__s__get_x`, so policy, approvals and audit could not
 * tell which one runs (KOBE-58 review L2; KOBE-59 should refuse such snapshots when pinning).
 */
export function parseToolsSnapshot(value: unknown): PinnedTool[] {
  if (!Array.isArray(value)) return [];
  const tools: PinnedTool[] = [];
  for (const entry of value) {
    const parsed = pinnedToolSchema.safeParse(entry);
    // Invalid `x-mcp-header` declarations (KOBE-1013): pinning excludes such tools; one stored
    // before that check (or proposed) is never offered either.
    if (parsed.success && headersValid(parsed.data)) tools.push(parsed.data);
  }
  const count = (key: (t: PinnedTool) => string) => {
    const seen = new Map<string, number>();
    for (const t of tools) seen.set(key(t), (seen.get(key(t)) ?? 0) + 1);
    return seen;
  };
  const piNames = count((t) => t.pi_name);
  const names = count((t) => t.name);
  return tools.filter((t) => piNames.get(t.pi_name) === 1 && names.get(t.name) === 1);
}
