import { canonicalJson } from "@kaiju/protocol";
import type { Next } from "./upstream-session.js";
import type { UpstreamResult } from "./upstream-types.js";
import { isObject } from "./upstream-wire.js";

/**
 * Connector (MCP) resources for agents (KOBE-1120, RS-2; spec docs/specs/connector-resources.md
 * §4.3, decisions CR-4..CR-7): what the proxy takes of a connector's `resources/list`,
 * `resources/templates/list` and `resources/read` answers before it passes them on, to Pi on
 * `/v1/mcp` (each request decided by the server first) or to the server's refresh
 * (`/internal/v1/resources`, counts and templates only).
 *
 * - Listings walk at most {@link MAX_RESOURCE_PAGES} pages; entries lose `_meta` and `icons`;
 *   `ui://` entries (MCP Apps templates, KOBE-433) and `text/html;profile=mcp-app` ones are left
 *   out; an entry over {@link RESOURCE_ENTRY_MAX_BYTES} counts as invalid.
 * - A template listing for Pi passes on only the templates the server approved (CR-2), matched
 *   on the pinned definition (uriTemplate, name, title, description, mimeType).
 * - A read passes on at most `maxBytes` of decoded content (CR-6), checked on the answer itself
 *   (never on a listed `size`); the response stream is cut before that is exceeded by much
 *   ({@link readStreamCap}).
 *
 * Kaiju never dereferences a URI itself: a URI only ever goes to the connector's own server, in
 * a `resources/read` the server allowed. Nothing is cached (CR-7).
 */

/** Most listing pages one request walks (§4.3). */
export const MAX_RESOURCE_PAGES = 20;
/** Most resources passed on per listing request (§4.3). */
export const MAX_RESOURCES_LISTED = 1000;
/** Most templates passed on per listing (the server keeps 200). */
export const MAX_TEMPLATES_LISTED = 200;
/** Largest single listed entry passed on (canonical JSON, UTF-8 bytes): 16 KiB. */
export const RESOURCE_ENTRY_MAX_BYTES = 16 * 1024;
/** Largest URI passed on (UTF-8 bytes): 2 KiB (CR-5). */
export const RESOURCE_URI_MAX_BYTES = 2048;
/** Most content parts of one read passed on. */
export const MAX_READ_PARTS = 64;
/** Read cap when an allow names none (a server older than RS-1 never allows a read). */
export const DEFAULT_READ_MAX_BYTES = 4 * 1024 * 1024;

const MIB = 1024 * 1024;
const MCP_APP_MIME = "text/html;profile=mcp-app";
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
// C0 and C1 controls and DEL: never in a URI Kaiju passes on.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]{0,31}):/;
/** A value an HTTP header carries as is (the 2026-07-28 `Mcp-Name` header, CR-5). */
const HEADER_SAFE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;

const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");

/**
 * Why a URI is refused (CR-5; the same rules as the server's `resourceUriFault` in
 * packages/db/src/connectors/resources.ts, checked again here before anything is sent).
 */
export type ResourceUriFault =
  "empty" | "too_long" | "control" | "no_scheme" | "ui" | "not_header_safe";

export const RESOURCE_URI_MESSAGES: Readonly<Record<ResourceUriFault, string>> = {
  empty: "The resource URI is empty.",
  too_long: "The resource URI is longer than Kaiju passes on (2 KB at most).",
  control: "The resource URI contains control characters.",
  no_scheme: "The resource URI has no scheme (such as file: or https:).",
  ui: "ui:// resources are MCP Apps templates; agents cannot read them.",
  not_header_safe:
    "This connector's protocol sends the URI as a header, and this URI cannot be sent that way.",
};

export function resourceUriFault(
  uri: unknown,
  options: { readonly headerSafe?: boolean } = {},
): ResourceUriFault | undefined {
  if (typeof uri !== "string" || uri.length === 0) return "empty";
  if (utf8Bytes(uri) > RESOURCE_URI_MAX_BYTES) return "too_long";
  if (CONTROL.test(uri)) return "control";
  const scheme = SCHEME.exec(uri);
  if (scheme === null) return "no_scheme";
  if (scheme[1]?.toLowerCase() === "ui") return "ui";
  if (options.headerSafe === true && !HEADER_SAFE.test(uri)) return "not_header_safe";
  return undefined;
}

const isUiUri = (value: unknown) => typeof value === "string" && /^ui:/i.test(value);
const isAppMime = (value: unknown) =>
  typeof value === "string" && value.replace(/\s+/g, "").toLowerCase() === MCP_APP_MIME;

/** An entry without `_meta` and `icons`; undefined when it is not an object. */
function stripped(raw: unknown): Record<string, unknown> | undefined {
  if (!isObject(raw)) return undefined;
  const { _meta: _m, icons: _i, ...rest } = raw;
  return rest;
}

type Checked =
  | { readonly kind: "ok"; readonly entry: Record<string, unknown> }
  | { readonly kind: "skipped" }
  | { readonly kind: "invalid" };

/** One `resources/list` entry as passed on: `uri` and `name` strings, ui:// left out. */
export function checkResourceEntry(raw: unknown): Checked {
  const entry = stripped(raw);
  if (entry === undefined || typeof entry.name !== "string") return { kind: "invalid" };
  if (isUiUri(entry.uri) || isAppMime(entry.mimeType)) return { kind: "skipped" };
  if (resourceUriFault(entry.uri) !== undefined) return { kind: "invalid" };
  if (utf8Bytes(canonicalJsonOrEmpty(entry)) > RESOURCE_ENTRY_MAX_BYTES) return { kind: "invalid" };
  return { kind: "ok", entry };
}

/** One `resources/templates/list` entry as passed on (the same rules, on `uriTemplate`). */
export function checkTemplateEntry(raw: unknown): Checked {
  const entry = stripped(raw);
  if (entry === undefined || typeof entry.name !== "string") return { kind: "invalid" };
  if (isUiUri(entry.uriTemplate) || isAppMime(entry.mimeType)) return { kind: "skipped" };
  if (resourceUriFault(entry.uriTemplate) !== undefined) return { kind: "invalid" };
  if (utf8Bytes(canonicalJsonOrEmpty(entry)) > RESOURCE_ENTRY_MAX_BYTES) return { kind: "invalid" };
  return { kind: "ok", entry };
}

function canonicalJsonOrEmpty(value: unknown): string {
  try {
    return canonicalJson(value);
  } catch {
    // Not plain JSON data (e.g. a non-finite number): too odd to pass on.
    return "x".repeat(RESOURCE_ENTRY_MAX_BYTES + 1);
  }
}

const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * The definition a template is pinned by (server: `checkConnectorResourceTemplate`): its
 * canonical JSON, the key approved templates are matched on.
 */
export function templateDefinitionKey(raw: unknown): string | undefined {
  if (!isObject(raw) || typeof raw.uriTemplate !== "string" || typeof raw.name !== "string") {
    return undefined;
  }
  const title = optionalText(raw.title);
  const description = optionalText(raw.description);
  const mimeType = optionalText(raw.mimeType);
  return canonicalJsonOrEmpty({
    uriTemplate: raw.uriTemplate,
    name: raw.name,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(mimeType === undefined ? {} : { mimeType }),
  });
}

/** What a listing walk gathered. */
export interface Listing {
  readonly entries: Record<string, unknown>[];
  /** Entries passed on, or (`countOnly`) seen and valid. */
  readonly count: number;
  /** Entries refused (malformed, over the entry cap). `ui://` entries are not counted. */
  readonly invalid: number;
  /** More was listed than passed on (an entry cap or the page cap). */
  readonly truncated: boolean;
  /** The upstream's cursor after the last page walked, when it had more. */
  readonly nextCursor?: string;
}

/**
 * Walks `resources/list` or `resources/templates/list` from `cursor`, at most
 * {@link MAX_RESOURCE_PAGES} pages and `maxEntries` entries kept; whole pages only (the entries
 * of a page past the cap are dropped, and the cursor after it is kept for the caller). With
 * `countOnly`, nothing is kept: every page is walked and the valid entries counted.
 */
export async function walkListing(
  next: Next,
  method: "resources/list" | "resources/templates/list",
  options: { readonly cursor?: string; readonly maxEntries: number; readonly countOnly?: boolean },
): Promise<{ ok: true; listing: Listing } | { ok: false; result: UpstreamResult & { ok: false } }> {
  const key = method === "resources/list" ? "resources" : "resourceTemplates";
  const check = method === "resources/list" ? checkResourceEntry : checkTemplateEntry;
  const countOnly = options.countOnly === true;
  const entries: Record<string, unknown>[] = [];
  let counted = 0;
  let invalid = 0;
  let truncated = false;
  let cursor = options.cursor;
  const full = () => !countOnly && entries.length >= options.maxEntries;
  const done = (more?: string): { ok: true; listing: Listing } => ({
    ok: true,
    listing: {
      entries,
      count: countOnly ? counted : entries.length,
      invalid,
      truncated,
      ...(more === undefined ? {} : { nextCursor: more }),
    },
  });
  for (let page = 0; page < MAX_RESOURCE_PAGES; page += 1) {
    const answer = await next(method, cursor === undefined ? {} : { cursor });
    if (!answer.ok) return { ok: false, result: answer };
    const listed = answer.result[key];
    if (!Array.isArray(listed)) {
      return { ok: false, result: { ok: false, failure: "protocol_error" } };
    }
    for (const raw of listed) {
      const checked = check(raw);
      if (checked.kind === "invalid") invalid += 1;
      else if (checked.kind === "ok") {
        if (countOnly) counted += 1;
        else if (full()) truncated = true;
        else entries.push(checked.entry);
      }
    }
    const nextCursor = answer.result.nextCursor;
    const more = typeof nextCursor === "string" && nextCursor !== "" ? nextCursor : undefined;
    if (more === undefined) return done();
    if (full()) return done(more);
    cursor = more;
  }
  truncated = true;
  return done(cursor);
}

/**
 * The stream cut-off of one read: the largest answer that can still carry `maxBytes` of decoded
 * content (base64 grows it by 4/3) with JSON around it. A larger answer is cut while it streams.
 */
export function readStreamCap(maxBytes: number): number {
  return Math.ceil(maxBytes / 3) * 4 + 64 * 1024;
}

/** "4 MB" / "1.5 MB" for messages (MiB, as the Site setting counts them). */
export function megabytes(bytes: number): string {
  const mb = bytes / MIB;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export type ReadContents =
  | {
      readonly ok: true;
      readonly contents: readonly Record<string, unknown>[];
      /** Decoded bytes of every part. */
      readonly bytes: number;
    }
  | { readonly ok: false; readonly reason: "too_large"; readonly bytes: number }
  | { readonly ok: false; readonly reason: "invalid" };

/**
 * A `resources/read` result as passed on: each part `{uri, mimeType?, text}` or
 * `{uri, mimeType?, blob}` (valid base64), at most {@link MAX_READ_PARTS} parts and `maxBytes`
 * decoded bytes in all; `_meta` and anything else dropped.
 */
export function readContents(result: Record<string, unknown>, maxBytes: number): ReadContents {
  const contents = result.contents;
  if (!Array.isArray(contents) || contents.length > MAX_READ_PARTS) {
    return { ok: false, reason: "invalid" };
  }
  const parts: Record<string, unknown>[] = [];
  let bytes = 0;
  for (const item of contents) {
    if (!isObject(item) || typeof item.uri !== "string") return { ok: false, reason: "invalid" };
    const mimeType =
      typeof item.mimeType === "string" && item.mimeType.length <= 255 ? item.mimeType : undefined;
    const base = { uri: item.uri, ...(mimeType === undefined ? {} : { mimeType }) };
    if (typeof item.text === "string") {
      bytes += utf8Bytes(item.text);
      parts.push({ ...base, text: item.text });
    } else if (
      typeof item.blob === "string" &&
      item.blob.length % 4 === 0 &&
      BASE64.test(item.blob)
    ) {
      bytes += Buffer.byteLength(item.blob, "base64");
      parts.push({ ...base, blob: item.blob });
    } else {
      return { ok: false, reason: "invalid" };
    }
  }
  if (bytes > maxBytes) return { ok: false, reason: "too_large", bytes };
  return { ok: true, contents: parts, bytes };
}
