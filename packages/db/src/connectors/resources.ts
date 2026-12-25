import { createHash } from "node:crypto";
import { canonicalJson } from "@kaiju/protocol";
import { z } from "zod";

/**
 * Connector (MCP) resources for agents (KOBE-1119, RS-1; spec docs/specs/connector-resources.md,
 * decisions CR-1..CR-10 of KOBE-1069). What Kaiju pins of a connector's `resources/templates/list`
 * entries in `connector_resource_templates` (CR-2: templates by SHA-256 of their definition; listed
 * resources are data and are not pinned), and the checks every resource URI passes before a read
 * is decided (CR-5). The proxy bounds the listing; the server checks every entry again here and
 * hashes its definition itself. `ui://` templates stay on the MCP Apps path (KOBE-433).
 */

/** Most templates Kaiju keeps per connector; a longer listing is cut (and nothing marked gone). */
export const CONNECTOR_RESOURCE_TEMPLATES_MAX = 200;
/** Largest URI (or URI template) Kaiju passes on, in UTF-8 bytes (CR-5: 2 KiB). */
export const CONNECTOR_RESOURCE_URI_MAX_BYTES = 2048;
export const CONNECTOR_RESOURCE_NAME_MAX = 256;
export const CONNECTOR_RESOURCE_TITLE_MAX = 256;
export const CONNECTOR_RESOURCE_DESCRIPTION_MAX = 4096;
export const CONNECTOR_RESOURCE_MIME_MAX = 255;
/** Largest template entry Kaiju keeps (canonical JSON, UTF-8 bytes): the spec's 16 KiB. */
export const CONNECTOR_RESOURCE_TEMPLATE_MAX_BYTES = 16 * 1024;

/**
 * A pinned template's state: `pending` listed, never approved (offered nowhere); `approved` a Site
 * admin approved this definition; `disabled` offered nowhere: it changed since it was approved
 * (`proposed` holds the live definition until a Site admin approves it again) or a Site admin
 * turned it off.
 */
export const CONNECTOR_RESOURCE_TEMPLATE_STATES = ["pending", "approved", "disabled"] as const;
export type ConnectorResourceTemplateState = (typeof CONNECTOR_RESOURCE_TEMPLATE_STATES)[number];

/** The decide operations of a resource request (mcp-proxy asks before each upstream call). */
export const CONNECTOR_RESOURCE_OPS = [
  "resource_list",
  "resource_templates",
  "resource_read",
] as const;
export type ConnectorResourceOp = (typeof CONNECTOR_RESOURCE_OPS)[number];

/** Pi 1.10's built-in MCP resource tools (CR-4), by the operation each one asks for. */
export const PI_RESOURCE_TOOLS = {
  resource_list: "list_mcp_resources",
  resource_templates: "list_mcp_resource_templates",
  resource_read: "read_mcp_resource",
} as const satisfies Record<ConnectorResourceOp, string>;
export type PiResourceTool = (typeof PI_RESOURCE_TOOLS)[ConnectorResourceOp];

/** The operation of one of Pi's resource tools, or undefined for any other tool name. */
export function resourceOpOfPiTool(name: string): ConnectorResourceOp | undefined {
  for (const op of CONNECTOR_RESOURCE_OPS) if (PI_RESOURCE_TOOLS[op] === name) return op;
  return undefined;
}

// C0 and C1 controls and DEL: never in a URI Kaiju passes on.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]{0,31}):/;
/** A value an HTTP header carries as is (the 2026-07-28 `Mcp-Name` header, CR-5). */
const HEADER_SAFE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
const MIME = /^[A-Za-z0-9!#$&^_.+-]{1,127}\/[A-Za-z0-9!#$&^_.+-]{1,127}(?:;[\x20-\x7e]{0,200})?$/;

/** Why a resource URI is refused (CR-5), each with a message for the agent. */
export const RESOURCE_URI_FAULTS = {
  empty: "The resource URI is empty.",
  too_long: "The resource URI is longer than Kaiju passes on (2 KB at most).",
  control: "The resource URI contains control characters.",
  no_scheme: "The resource URI has no scheme (such as file: or https:).",
  ui: "ui:// resources are MCP Apps templates; agents cannot read them.",
  not_header_safe:
    "This connector's protocol sends the URI as a header, and this URI cannot be sent that way.",
} as const;
export type ResourceUriFault = keyof typeof RESOURCE_URI_FAULTS;

const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");

/**
 * Why `uri` may not be read, or undefined when it may (CR-5): any URI of a resource-enabled
 * connector except `ui://`, over 2 KiB, with control characters, without a scheme, and (when
 * `headerSafe`: the connector speaks the 2026-07-28 era, which sends it as `Mcp-Name`) one that is
 * not a plain header value. Kaiju never dereferences a URI itself: it only goes to the connector.
 */
export function resourceUriFault(
  uri: unknown,
  options: { readonly headerSafe?: boolean } = {},
): ResourceUriFault | undefined {
  if (typeof uri !== "string" || uri.length === 0) return "empty";
  if (utf8Bytes(uri) > CONNECTOR_RESOURCE_URI_MAX_BYTES) return "too_long";
  if (CONTROL.test(uri)) return "control";
  const scheme = SCHEME.exec(uri);
  if (scheme === null) return "no_scheme";
  if (scheme[1]?.toLowerCase() === "ui") return "ui";
  if (options.headerSafe === true && !HEADER_SAFE.test(uri)) return "not_header_safe";
  return undefined;
}

/** CR-9: what the audit log keeps of a URI: its SHA-256 (hex) and lower-cased scheme, never it. */
export function resourceUriFacts(uri: string): { uriSha256: string; scheme: string } {
  const scheme = SCHEME.exec(uri)?.[1]?.toLowerCase() ?? "none";
  return { uriSha256: createHash("sha256").update(uri, "utf8").digest("hex"), scheme };
}

/** The definition Kaiju pins (and hashes): what the Site admin reviews. */
export const connectorResourceTemplateDefinitionSchema = z.strictObject({
  uriTemplate: z.string().min(1),
  name: z.string().min(1).max(CONNECTOR_RESOURCE_NAME_MAX),
  title: z.string().min(1).max(CONNECTOR_RESOURCE_TITLE_MAX).optional(),
  description: z.string().min(1).max(CONNECTOR_RESOURCE_DESCRIPTION_MAX).optional(),
  mimeType: z.string().regex(MIME).max(CONNECTOR_RESOURCE_MIME_MAX).optional(),
});
export type ConnectorResourceTemplateDefinition = z.infer<
  typeof connectorResourceTemplateDefinitionSchema
>;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** On a disabled row that drifted: the live definition and its hash, awaiting review. */
export const proposedResourceTemplateSchema = z.strictObject({
  definition: connectorResourceTemplateDefinitionSchema,
  hash: hex64,
});
export type ProposedResourceTemplate = z.infer<typeof proposedResourceTemplateSchema>;

/** SHA-256 (hex) of the definition's canonical JSON. */
export function connectorResourceTemplateHash(
  definition: ConnectorResourceTemplateDefinition,
): string {
  return createHash("sha256").update(canonicalJson(definition), "utf8").digest("hex");
}

/**
 * The text a Site admin's View diff compares (KOBE-1042 `SourceDiff`): one field per line, in a
 * fixed order, absent fields left out.
 */
export function resourceTemplateDefinitionText(d: ConnectorResourceTemplateDefinition): string {
  return [
    `uriTemplate: ${d.uriTemplate}`,
    `name: ${d.name}`,
    ...(d.title === undefined ? [] : [`title: ${d.title}`]),
    ...(d.mimeType === undefined ? [] : [`mimeType: ${d.mimeType}`]),
    ...(d.description === undefined ? [] : ["description:", d.description]),
  ].join("\n");
}

const optionalText = (value: unknown, max: number): string | undefined | null => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max) return null;
  return value;
};

/**
 * One listed template as Kaiju pins it, or null when it cannot be pinned (malformed, over a cap,
 * a `ui://` template, which stays on the MCP Apps path). Unknown keys (icons, `_meta`,
 * annotations) are dropped: only what the definition hash covers is kept.
 */
export function checkConnectorResourceTemplate(
  raw: unknown,
): ConnectorResourceTemplateDefinition | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  // A template is checked as a URI: its `{…}` expressions are plain characters to these checks.
  if (resourceUriFault(entry.uriTemplate) !== undefined) return null;
  if (typeof entry.name !== "string" || entry.name.length === 0) return null;
  if (entry.name.length > CONNECTOR_RESOURCE_NAME_MAX || CONTROL.test(entry.name)) return null;
  const title = optionalText(entry.title, CONNECTOR_RESOURCE_TITLE_MAX);
  const description = optionalText(entry.description, CONNECTOR_RESOURCE_DESCRIPTION_MAX);
  const mimeType = optionalText(entry.mimeType, CONNECTOR_RESOURCE_MIME_MAX);
  if (title === null || description === null || mimeType === null) return null;
  const definition = {
    uriTemplate: entry.uriTemplate as string,
    name: entry.name,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(mimeType === undefined ? {} : { mimeType }),
  };
  if (!connectorResourceTemplateDefinitionSchema.safeParse(definition).success) return null;
  if (utf8Bytes(canonicalJson(definition)) > CONNECTOR_RESOURCE_TEMPLATE_MAX_BYTES) return null;
  return definition;
}

/** A stored definition, or undefined when it does not parse. */
export function parseResourceTemplateDefinition(
  value: unknown,
): ConnectorResourceTemplateDefinition | undefined {
  const parsed = connectorResourceTemplateDefinitionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function parseProposedResourceTemplate(
  value: unknown,
): ProposedResourceTemplate | undefined {
  const parsed = proposedResourceTemplateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
