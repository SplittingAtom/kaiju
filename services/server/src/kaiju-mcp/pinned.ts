import { createHash } from "node:crypto";
import { z } from "zod";
import { KAIJU_BUILTIN_CONNECTOR_URL, type PinnedTool } from "@kaiju/db";
import type { EnabledConnector } from "../mcp/catalog.js";
import type { KaijuBuiltinRow } from "./access.js";
import { zodOf, type KaijuTool } from "./catalog.js";
import { KAIJU_DOCS_TOOLS } from "./docs/index.js";
import { KAIJU_ADMIN_TOOLS } from "./tools/index.js";

/**
 * The Kaiju catalog in the shape the MCP decision path already understands (KOBE-619): each tool as
 * a "pinned" tool of the built-in connector (annotations from the catalog, never drifted), and the
 * connector itself as a team connector with `custom` exposure over the tools the switches allow.
 * So `decideMcpCall` (policy engine, run checks, signed approvals, audit) decides Kaiju calls with
 * no second implementation.
 *
 * The docs tools (KOBE-620, KA4/KA7) are part of it and always enabled: they hold no team or user
 * data, so neither switch beyond `off` nor the person's role gates them.
 */

/** What a pinned entry is made from: an admin tool or a docs tool. */
export type KaijuPinnable = Pick<KaijuTool, "name" | "title" | "description" | "input"> & {
  readonly output?: KaijuTool["output"] | z.ZodType;
  /** Reaches a system outside Kaiju (the git built-in's tools, KOBE-762): `openWorldHint: true`. */
  readonly openWorld?: boolean;
} & ({ readonly readOnly: true } | { readonly readOnly: false; readonly destructive: boolean });

const schemaOf = (type: z.ZodType) =>
  z.toJSONSchema(type, { target: "draft-2020-12", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;

/**
 * KOBE-1153: an entry is a pure function of a catalog tool (code, never data) and the connector's
 * name, and building one (zod to JSON Schema, then its hash) cost ~15–25 ms per run start for the
 * Kaiju connector alone. Each is built once per process and frozen; callers pass the catalog's own
 * tool objects (`gitPinnable` keeps one wrapper per git tool).
 */
const pinnedCache = new WeakMap<KaijuPinnable, Map<string, PinnedTool>>();

export function kaijuPinnedTool(connectorName: string, tool: KaijuPinnable): PinnedTool {
  let byConnector = pinnedCache.get(tool);
  if (byConnector === undefined) {
    byConnector = new Map();
    pinnedCache.set(tool, byConnector);
  }
  const cached = byConnector.get(connectorName);
  if (cached !== undefined) return cached;
  const built = deepFreeze(buildPinnedTool(connectorName, tool));
  byConnector.set(connectorName, built);
  return built;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function buildPinnedTool(connectorName: string, tool: KaijuPinnable): PinnedTool {
  const definition = {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    input_schema: schemaOf(zodOf(tool.input)),
    ...(tool.output === undefined ? {} : { output_schema: schemaOf(zodOf(tool.output)) }),
  };
  return {
    ...definition,
    pi_name: `mcp__${connectorName.replace(/[^A-Za-z0-9_]/g, "_")}__${tool.name}`,
    annotations: tool.readOnly
      ? { title: tool.title, readOnlyHint: true, openWorldHint: tool.openWorld === true }
      : {
          title: tool.title,
          readOnlyHint: false,
          destructiveHint: tool.destructive,
          openWorldHint: tool.openWorld === true,
        },
    sha256: createHash("sha256").update(JSON.stringify(definition)).digest("hex"),
    status: "pinned",
  };
}

export function kaijuPinnedTools(connectorName: string): PinnedTool[] {
  return [...KAIJU_DOCS_TOOLS, ...KAIJU_ADMIN_TOOLS].map((t) => kaijuPinnedTool(connectorName, t));
}

/**
 * The built-in as a team connector: `custom` exposure over the docs tools and the admin tools in
 * `enabled` (Pi names).
 */
export function kaijuConnector(
  row: KaijuBuiltinRow,
  enabled: readonly KaijuTool[],
): EnabledConnector {
  const tools = kaijuPinnedTools(row.name);
  const allowed = new Set([...KAIJU_DOCS_TOOLS, ...enabled].map((t) => t.name));
  return {
    id: row.id,
    name: row.name,
    url: KAIJU_BUILTIN_CONNECTOR_URL,
    authKind: "none",
    credentialSource: "member",
    exposure: "custom",
    enabledTools: tools.filter((t) => allowed.has(t.name)).map((t) => t.pi_name),
    tools,
  };
}
