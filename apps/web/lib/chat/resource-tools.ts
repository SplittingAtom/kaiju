/**
 * Connector (MCP) resources in the chat (KOBE-1123, RS-5; spec `docs/specs/connector-resources.md`
 * §4.4, CR-4/CR-8): what a tool card says about Pi's `list_mcp_resources`,
 * `list_mcp_resource_templates` and `read_mcp_resource` calls. Pure helpers over the call's input
 * and the text Pi gave the model (the thread keeps only that: Pi 1.10 stores neither the
 * structured result nor the resource's metadata), so every fact here is read from that text or
 * from a listing earlier in the conversation, and anything unknown is left out, never guessed.
 */
import { visible } from "../security/visible";

export const LIST_RESOURCES_TOOL = "list_mcp_resources";
export const LIST_RESOURCE_TEMPLATES_TOOL = "list_mcp_resource_templates";
export const READ_RESOURCE_TOOL = "read_mcp_resource";

const RESOURCE_TOOLS: ReadonlySet<string> = new Set([
  LIST_RESOURCES_TOOL,
  LIST_RESOURCE_TEMPLATES_TOOL,
  READ_RESOURCE_TOOL,
]);

export const isResourceTool = (name: string): boolean => RESOURCE_TOOLS.has(name);

/** Text over this is cut in the middle by Pi before the model sees it (pi-mcp `MCP_OUTPUT_MAX_BYTES`). */
export const PI_MCP_OUTPUT_MAX_BYTES = 20 * 1024;

/** Longest resource name a card shows. */
const MAX_NAME = 120;

export interface ResourceArgs {
  readonly server?: string;
  readonly uri?: string;
}

/** The call's `server` and `uri`, when they are non-empty strings. */
export function resourceArgs(args: unknown): ResourceArgs {
  if (args === null || typeof args !== "object") return {};
  const read = (key: "server" | "uri") => {
    const value = (args as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const server = read("server");
  const uri = read("uri");
  return { ...(server === undefined ? {} : { server }), ...(uri === undefined ? {} : { uri }) };
}

/** A resource as a listing in this conversation described it. */
export interface ListedResource {
  readonly name: string;
  readonly title?: string;
  readonly mimeType?: string;
  readonly size?: number;
  readonly lastModified?: string;
}

const clip = (text: string) => (text.length > MAX_NAME ? `${text.slice(0, MAX_NAME - 1)}…` : text);
const shown = (text: string) => clip(visible(text, /(?!)/));

/** The URI's last path segment (decoded when it can be), else the URI itself. */
function uriTail(uri: string): string {
  const segments = uri
    .replace(/[?#].*$/, "")
    .split("/")
    .filter((s) => s !== "");
  const last = uri.includes("/") ? segments.at(-1) : undefined;
  if (last === undefined) return uri;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** How a card names a resource: its listed title, else its name, else the URI's last segment. */
export function resourceDisplayName(uri: string, listed?: Pick<ListedResource, "name" | "title">) {
  return shown(listed?.title ?? listed?.name ?? uriTail(uri));
}

export interface ResourceCardTitle {
  /** "Read", "Listed resources", "Listed resource templates". */
  readonly verb: string;
  /** What was read (reads only). */
  readonly object?: string;
  /** The connector (Pi's `server`, the run's name for it); null when every connector was listed. */
  readonly connector: string | null;
}

/** The card's header in words (spec §4.4: "Read _name_ from _connector_", "Listed resources of _connector_"). */
export function resourceCardTitle(
  toolName: string,
  args: ResourceArgs,
  listedName?: string,
): ResourceCardTitle {
  const connector = args.server === undefined ? null : shown(args.server);
  if (toolName === READ_RESOURCE_TOOL) {
    const object =
      listedName ?? (args.uri === undefined ? "a resource" : resourceDisplayName(args.uri));
    return { verb: "Read", object, connector };
  }
  if (toolName === LIST_RESOURCE_TEMPLATES_TOOL) {
    return { verb: "Listed resource templates", connector };
  }
  return { verb: "Listed resources", connector };
}

/** `512 B`, `20 KB`, `3.5 MB`. */
export function formatResourceBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

export type ReadOutcome =
  /** The whole text reached the model. */
  | { readonly kind: "text"; readonly bytes: number }
  /** Pi kept the start and the end (20 KB) and saved the full text in the sandbox. */
  | {
      readonly kind: "truncated";
      readonly sentBytes: number;
      /** About: Pi reports tokens as bytes / 4, rounded up. */
      readonly totalBytes: number;
      readonly totalLines: number;
      readonly savedAs?: string;
    }
  /** A binary Pi saved in the sandbox (or could not). */
  | {
      readonly kind: "binary";
      readonly mimeType?: string;
      readonly size: string;
      readonly savedAs?: string;
      readonly saveError?: string;
    }
  | { readonly kind: "image" }
  | { readonly kind: "empty" };

const TRUNCATED_HEAD =
  /^Warning: truncated output \(original token count: (\d+)\)\nTotal output lines: (\d+)\n/;
const FULL_OUTPUT = /\n\n\[Full output: (.+) \(read it with offset\/limit\)\]$/;
const BINARY_SAVED = /^\[Binary resource .+ \((.+), (\d+(?:\.\d)?(?:B|KB|MB))\) saved to (.+)\]$/;
const BINARY_FAILED =
  /^\[Binary resource .+ \((.+), (\d+(?:\.\d)?(?:B|KB|MB))\) could not be saved: (.+)\]$/;
const EMPTY = /^Resource .+ is empty\.$/;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
const mimeOf = (kind: string) => (kind === "unknown type" ? {} : { mimeType: kind });

/** What the model got from a read, from the text Pi gave it (pi-mcp 1.10's formats). */
export function readOutcome(text: string): ReadOutcome {
  if (text === "" || EMPTY.test(text)) return { kind: "empty" };
  if (text === "[image]") return { kind: "image" };
  const head = TRUNCATED_HEAD.exec(text);
  if (head) {
    const savedAs = FULL_OUTPUT.exec(text)?.[1];
    return {
      kind: "truncated",
      sentBytes: PI_MCP_OUTPUT_MAX_BYTES,
      totalBytes: Number(head[1]) * 4,
      totalLines: Number(head[2]),
      ...(savedAs === undefined ? {} : { savedAs }),
    };
  }
  const saved = BINARY_SAVED.exec(text);
  if (saved) {
    return {
      kind: "binary",
      ...mimeOf(saved[1] as string),
      size: saved[2] as string,
      savedAs: saved[3] as string,
    };
  }
  const failed = BINARY_FAILED.exec(text);
  if (failed) {
    return {
      kind: "binary",
      ...mimeOf(failed[1] as string),
      size: failed[2] as string,
      saveError: failed[3] as string,
    };
  }
  return { kind: "text", bytes: utf8Bytes(text) };
}

/**
 * What a read gave the model, without where Pi saved copies in the sandbox (a new temp file each
 * read), so two reads of unchanged content match. Undefined when the text does not say: an image
 * whose bytes this page does not have.
 */
export function readFingerprint(text: string, images?: readonly string[]): string | undefined {
  if (text === "[image]" && (images === undefined || images.length === 0)) return undefined;
  const body = text
    .replace(FULL_OUTPUT, "")
    .replace(/^(\[Binary resource .+\)) saved to .+\]$/gm, "$1]");
  return images === undefined || images.length === 0
    ? body
    : `${body}\u0000${images.join("\u0000")}`;
}

export interface ListingOutcome {
  readonly count: number;
  /** The connector has more (a `nextCursor`). */
  readonly more: boolean;
  /** The first few names, as listed. */
  readonly names: readonly string[];
  readonly errors: readonly { readonly server: string; readonly error: string }[];
}

const NAMES_SHOWN = 8;

type Rec = Readonly<Record<string, unknown>>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

function parseJson(text: string): Rec | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRec(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function entriesOf(toolName: string, payload: Rec): Rec[] {
  const key = toolName === LIST_RESOURCE_TEMPLATES_TOOL ? "resourceTemplates" : "resources";
  const items = payload[key];
  if (!Array.isArray(items)) return [];
  const id = toolName === LIST_RESOURCE_TEMPLATES_TOOL ? "uriTemplate" : "uri";
  return items.filter(
    (item): item is Rec =>
      isRec(item) && str(item[id]) !== undefined && str(item.name) !== undefined,
  );
}

/** A listing's count and first names; undefined when the text is not Pi's JSON (cut by Pi). */
export function listingOutcome(toolName: string, text: string): ListingOutcome | undefined {
  const payload = parseJson(text);
  if (payload === undefined) return undefined;
  const items = entriesOf(toolName, payload);
  const errors = (Array.isArray(payload.errors) ? payload.errors : []).flatMap((e: unknown) => {
    if (!isRec(e)) return [];
    const server = str(e.server);
    const error = str(e.error);
    return server === undefined || error === undefined
      ? []
      : [{ server: shown(server), error: shown(error) }];
  });
  return {
    count: items.length,
    more: str(payload.nextCursor) !== undefined,
    names: items
      .slice(0, NAMES_SHOWN)
      .map((item) => shown(str(item.title) ?? (item.name as string))),
    errors,
  };
}

/** A tool-call part of the conversation, as the index reads it. */
export interface IndexedPart {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  /** The text the model got; undefined while it runs. */
  readonly result: string | undefined;
  readonly isError?: boolean;
  /** Only a preview of the text is here (live run, or the entry list trimmed it). */
  readonly partial?: boolean;
  /** Base64 data of the images the result carried, when this page has them. */
  readonly images?: readonly string[];
  /** When the result came (epoch ms), when known. */
  readonly at?: number;
}

export interface ResourceIndex {
  /** What a listing earlier in the conversation said about this connector's URI. */
  listed(server: string, uri: string): ListedResource | undefined;
  /** Set when this read gave other content than the read of the same URI before it. */
  changed(toolCallId: string): { readonly earlierAt: number | undefined } | undefined;
}

function listedOf(item: Rec): ListedResource {
  const annotations = isRec(item.annotations) ? item.annotations : {};
  const title = str(item.title);
  const mimeType = str(item.mimeType);
  const lastModified = str(annotations.lastModified);
  const size = item.size;
  return {
    name: item.name as string,
    ...(title === undefined ? {} : { title }),
    ...(mimeType === undefined ? {} : { mimeType }),
    ...(typeof size === "number" && Number.isFinite(size) && size >= 0 ? { size } : {}),
    ...(lastModified === undefined ? {} : { lastModified }),
  };
}

const key = (server: string, uri: string) => `${server}\u0000${uri}`;

/** Listings and reads of one conversation, in order (the parts as the chat shows them). */
export function resourceIndex(parts: readonly IndexedPart[]): ResourceIndex {
  const listed = new Map<string, ListedResource>();
  const changed = new Map<string, { earlierAt: number | undefined }>();
  const lastRead = new Map<string, { fingerprint: string; at: number | undefined }>();
  for (const part of parts) {
    if (part.result === undefined || part.isError === true) continue;
    if (part.toolName === LIST_RESOURCES_TOOL) {
      const payload = parseJson(part.result);
      for (const item of payload === undefined ? [] : entriesOf(LIST_RESOURCES_TOOL, payload)) {
        const server = str(item.server) ?? resourceArgs(part.args).server;
        if (server !== undefined) listed.set(key(server, item.uri as string), listedOf(item));
      }
      continue;
    }
    if (part.toolName !== READ_RESOURCE_TOOL || part.partial === true) continue;
    const { server, uri } = resourceArgs(part.args);
    if (server === undefined || uri === undefined) continue;
    const fingerprint = readFingerprint(part.result, part.images);
    if (fingerprint === undefined) continue;
    const before = lastRead.get(key(server, uri));
    if (before !== undefined && before.fingerprint !== fingerprint) {
      changed.set(part.toolCallId, { earlierAt: before.at });
    }
    lastRead.set(key(server, uri), { fingerprint, at: part.at });
  }
  return {
    listed: (server, uri) => listed.get(key(server, uri)),
    changed: (toolCallId) => changed.get(toolCallId),
  };
}
