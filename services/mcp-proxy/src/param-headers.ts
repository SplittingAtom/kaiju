import { z } from "zod";

/**
 * `Mcp-Param-{Name}` headers (MCP 2026-07-28, SEP-2243; KOBE-1013). The server names the
 * arguments a pinned tool declares with `x-mcp-header` (validated when it was pinned and again
 * here); the values come only from the canonical arguments the server decided on (the digest the
 * allow carries), never from anything else the sandbox sent. Values that are not a plain
 * printable-ASCII field value (CR/LF, control characters, non-ASCII, surrounding spaces, the
 * sentinel itself) travel as `=?base64?…?=`, so nothing can split or inject a header. Values are
 * never logged or put on spans.
 */

export const PARAM_HEADER_PREFIX = "Mcp-Param-";
/** Most bytes of all of a call's `Mcp-Param-*` values together (one value at most this too). */
export const MAX_PARAM_HEADER_BYTES = 8 * 1024;

const RFC9110_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
/** As `RESERVED_PARAM_NAMES` in @kaiju/db, which the server checks when pinning. */
const RESERVED = new Set([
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

export const paramHeadersSchema = z
  .array(
    z.strictObject({
      argument: z.array(z.string().min(1).max(128)).min(1).max(32),
      name: z
        .string()
        .regex(RFC9110_TOKEN)
        .refine((n) => !RESERVED.has(n.toLowerCase())),
    }),
  )
  .max(16)
  .refine((list) => new Set(list.map((d) => d.name.toLowerCase())).size === list.length);
export type ParamHeaderDeclaration = z.infer<typeof paramHeadersSchema>[number];

const SENTINEL_PREFIX = "=?base64?";
const SENTINEL_SUFFIX = "?=";

function asText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) return undefined;
    return String(value);
  }
  return undefined;
}

function needsBase64(s: string): boolean {
  if (s.length === 0 || s !== s.trim()) return true;
  if (s.startsWith(SENTINEL_PREFIX) && s.endsWith(SENTINEL_SUFFIX)) return true;
  return !/^[\x20-\x7e\t]*$/.test(s);
}

const encode = (s: string): string =>
  needsBase64(s)
    ? `${SENTINEL_PREFIX}${Buffer.from(s, "utf8").toString("base64")}${SENTINEL_SUFFIX}`
    : s;

/** The argument at `path`, own properties only. */
function valueAt(args: Record<string, unknown>, path: readonly string[]): unknown {
  let node: unknown = args;
  for (const key of path) {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return undefined;
    if (!Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

export type BuiltParamHeaders =
  { readonly ok: true; readonly headers: Record<string, string> } | { readonly ok: false };

/**
 * The headers of one call. An argument that is absent, null or not a primitive is omitted (the
 * spec's rule); `ok: false` when the values together exceed {@link MAX_PARAM_HEADER_BYTES}.
 */
export function buildParamHeaders(
  declarations: readonly ParamHeaderDeclaration[],
  args: Record<string, unknown>,
): BuiltParamHeaders {
  const headers: Record<string, string> = {};
  let bytes = 0;
  for (const d of declarations) {
    const text = asText(valueAt(args, d.argument));
    if (text === undefined) continue;
    const value = encode(text);
    bytes += value.length;
    if (bytes > MAX_PARAM_HEADER_BYTES) return { ok: false };
    headers[`${PARAM_HEADER_PREFIX}${d.name}`] = value;
  }
  return { ok: true, headers };
}
