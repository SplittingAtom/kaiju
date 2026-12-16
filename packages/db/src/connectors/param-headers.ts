import { z } from "zod";

/**
 * `x-mcp-header` (MCP 2026-07-28, SEP-2243; KOBE-1013): a tool's input property may declare that
 * its argument also travels as the HTTP header `Mcp-Param-{Name}` of each `tools/call`. Clients
 * must drop a tool whose declarations are invalid; Kaiju checks them when it pins the tool
 * (excluded tools are recorded with the reason, for site admins), on every read of a stored
 * snapshot (fail closed), and derives the headers of a call only from the pinned schema here.
 *
 * Kaiju's rules are the spec's (a non-empty RFC 9110 token, on a `string`, `integer` or `boolean`
 * property reached through `properties` only, unique ignoring case) plus its own: at most 64
 * characters, at most {@link MAX_PARAM_HEADERS} per tool, argument names of at most 128
 * characters, and no name of a header that carries credentials, sessions or routing
 * ({@link RESERVED_PARAM_NAMES}), even though the prefix keeps them apart on the wire.
 */

export const PARAM_HEADER_PREFIX = "Mcp-Param-";
export const MAX_PARAM_HEADERS = 16;
const MAX_NAME = 64;
const MAX_ARGUMENT_KEY = 128;
/** Longest argument path kept on an excluded tool's record. */
const MAX_ARGUMENT_TEXT = 256;

/** `MCP_TOOL_NAME_PATTERN` (snapshot.ts imports this module, so it is not imported from there). */
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const RFC9110_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const PERMITTED_TYPES: ReadonlySet<string> = new Set(["string", "integer", "boolean"]);

/** Lowercase header names a declaration may not use. */
export const RESERVED_PARAM_NAMES: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "host",
  "mcp-session-id",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
  "last-event-id",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "accept",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
]);

/** Subschema keywords outside the `properties` chain: a declaration under one is invalid. */
const UNREACHABLE_KEYWORDS = [
  "items",
  "prefixItems",
  "contains",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "patternProperties",
  "dependentSchemas",
  "oneOf",
  "anyOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
  "$defs",
  "definitions",
] as const;
const MAP_KEYWORDS: ReadonlySet<string> = new Set([
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);

export const PARAM_HEADER_FAULTS = [
  "invalid_name",
  "reserved_name",
  "duplicate_name",
  "unsupported_type",
  "not_reachable",
  "invalid_argument",
  "too_many",
] as const;
export type ParamHeaderFault = (typeof PARAM_HEADER_FAULTS)[number];

/** One declaration: the argument (path of property names) and the declared header name. */
export interface ParamHeader {
  readonly argument: readonly string[];
  /** As declared, without the `Mcp-Param-` prefix. */
  readonly name: string;
}

export type ParamHeaderScan =
  | { readonly ok: true; readonly headers: ParamHeader[] }
  | { readonly ok: false; readonly reason: ParamHeaderFault; readonly argument?: string };

const KEY = "x-mcp-header";
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The header name a declaration sends. */
export const paramHeaderName = (name: string): string => `${PARAM_HEADER_PREFIX}${name}`;

/** Whether `name` may be declared (token, length, not reserved); for re-checks downstream. */
export function paramNameFault(name: unknown): ParamHeaderFault | undefined {
  if (typeof name !== "string" || name.length === 0 || name.length > MAX_NAME) {
    return "invalid_name";
  }
  if (!RFC9110_TOKEN.test(name)) return "invalid_name";
  return RESERVED_PARAM_NAMES.has(name.toLowerCase()) ? "reserved_name" : undefined;
}

class Fault {
  constructor(
    readonly reason: ParamHeaderFault,
    readonly path: readonly string[],
  ) {}
}

/** The `x-mcp-header` declarations of an input schema, or why the tool must be dropped. */
export function scanParamHeaders(inputSchema: unknown): ParamHeaderScan {
  const headers: ParamHeader[] = [];
  const seen = new Set<string>();
  const declare = (node: Record<string, unknown>, path: string[], reachable: boolean) => {
    if (!reachable || path.length === 0) throw new Fault("not_reachable", path);
    const name = node[KEY];
    const nameFault = paramNameFault(name);
    if (nameFault) throw new Fault(nameFault, path);
    if (typeof node.type !== "string" || !PERMITTED_TYPES.has(node.type)) {
      throw new Fault("unsupported_type", path);
    }
    if (path.some((k) => k.length === 0 || k.length > MAX_ARGUMENT_KEY)) {
      throw new Fault("invalid_argument", path);
    }
    const lower = (name as string).toLowerCase();
    if (seen.has(lower)) throw new Fault("duplicate_name", path);
    seen.add(lower);
    if (headers.length >= MAX_PARAM_HEADERS) throw new Fault("too_many", path);
    headers.push({ argument: path, name: name as string });
  };
  const visit = (node: unknown, path: string[], reachable: boolean): void => {
    if (!isObject(node)) return;
    if (KEY in node) declare(node, path, reachable);
    if (isObject(node.properties)) {
      for (const [key, child] of Object.entries(node.properties)) {
        visit(child, [...path, key], reachable);
      }
    }
    for (const keyword of UNREACHABLE_KEYWORDS) {
      const sub = node[keyword];
      if (sub === undefined) continue;
      const branches = Array.isArray(sub)
        ? sub
        : MAP_KEYWORDS.has(keyword) && isObject(sub)
          ? Object.values(sub)
          : [sub];
      for (const branch of branches) visit(branch, [...path, `<${keyword}>`], false);
    }
  };
  try {
    visit(inputSchema, [], true);
  } catch (err) {
    if (!(err instanceof Fault)) throw err;
    const argument = err.path.join(".").slice(0, MAX_ARGUMENT_TEXT);
    return { ok: false, reason: err.reason, ...(argument === "" ? {} : { argument }) };
  }
  return { ok: true, headers };
}

/** Whether a schema's declarations (if any) are all valid. */
export const paramHeadersValid = (inputSchema: unknown): boolean =>
  scanParamHeaders(inputSchema).ok;

/**
 * A tool left out of a connector's pinned snapshot (`connectors.tools_excluded`), with why: so
 * far only invalid `x-mcp-header` declarations. Shown to site admins; never offered or callable.
 */
export const excludedToolSchema = z.strictObject({
  name: z.string().regex(TOOL_NAME),
  reason: z.enum(PARAM_HEADER_FAULTS),
  /** The argument the fault is on, as a dotted path. */
  argument: z.string().max(MAX_ARGUMENT_TEXT).optional(),
});
export type ExcludedTool = z.infer<typeof excludedToolSchema>;

/** The entries of a stored `tools_excluded` that parse (anything else is dropped). */
export function parseExcludedTools(value: unknown): ExcludedTool[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = excludedToolSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}
