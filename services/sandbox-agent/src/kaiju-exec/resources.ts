import { randomBytes } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolResultLike, ToolResultPatch } from "./spill.js";

/**
 * Connector resources (spec docs/specs/connector-resources.md §4.3): two rules Pi's resource
 * tools do not keep, applied to their results on Pi's `tool_result` event, before the output-file
 * handover (spill.ts) moves the files they write to where the tools can read them.
 *
 * - KOBE-1144: an image read from a resource reaches the model as an image only when the run's
 *   model accepts images (the catalog's image input, declared to Pi by kaiju-models). For a
 *   text-only model it is saved in the sandbox like any other binary, and the model gets Pi's own
 *   pointer, `[Binary resource <uri> (<type>, <size>) saved to <path>]`.
 * - KOBE-1145: a listing across every connector (no `server`) holds at most
 *   {@link LISTING_CAP_PER_CONNECTOR} entries per connector, with a `truncated` marker first.
 *   Pi pages every connector to its end; one connector's own pages (`server`, `cursor`) are
 *   unchanged, so the agent can still reach the rest.
 */
export const LISTING_CAP_PER_CONNECTOR = 1000;

const READ_RESOURCE_TOOL = "read_mcp_resource";
/** Pi's listing tools and the payload key of their entries. */
const LISTING_KEYS: Readonly<Record<string, string>> = {
  list_mcp_resources: "resources",
  list_mcp_resource_templates: "resourceTemplates",
};

/**
 * pi-mcp's `MCP_OUTPUT_MAX_BYTES` (1.10.0 and 1.11.0 alike): model-facing text beyond this is cut
 * in the middle. pi-mcp is not one of the modules Pi lets an extension import, so the cut is
 * copied here; `resources.pi-parity.test.ts` checks it against the pinned Pi's own.
 */
const MCP_OUTPUT_MAX_BYTES = 20 * 1024;

export interface ResourceEvent extends ToolResultLike {
  readonly toolName?: string;
  readonly input?: unknown;
  readonly isError?: boolean;
}

/** Where output files go (Pi's TMPDIR, Pi's names: the handover picks them up). */
export interface OutputFiles {
  save(data: Buffer | string, extension: string): Promise<string>;
  remove(file: string): Promise<void>;
}

/** Pi's own output files (`utils/output-files.js`): `<TMPDIR>/pi-mcp-<16 hex><ext>`, 0600, new. */
export const PI_OUTPUT_FILES: OutputFiles = {
  async save(data, extension) {
    const file = path.join(tmpdir(), `pi-mcp-${randomBytes(8).toString("hex")}${extension}`);
    await writeFile(file, data, { mode: 0o600, flag: "wx" });
    return file;
  },
  async remove(file) {
    await unlink(file).catch(() => undefined);
  },
};

type Block = ToolResultPatch["content"][number];
type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Pi's context (`ctx.model.input`): a model without "image" is text-only. No model: unknown. */
function acceptsImages(ctx: unknown): boolean {
  const input = isRecord(ctx) && isRecord(ctx.model) ? ctx.model.input : undefined;
  return !Array.isArray(input) || input.includes("image");
}

/** Both rules, for Pi's `tool_result` event; undefined when nothing changes. */
export async function resourceResult(
  event: ResourceEvent,
  ctx: unknown,
  files: OutputFiles,
): Promise<ToolResultPatch | undefined> {
  if (event.toolName === READ_RESOURCE_TOOL) {
    return resourceImagesAsFiles(event, acceptsImages(ctx), files);
  }
  return capResourceListing(event, files);
}

/** A byte count as Pi shows sizes: `512B`, `2.0KB`, `1.5MB`. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

/** The URI's own extension (as Pi saves binaries), else the image type's, else `.bin`. */
function extensionOf(uri: string, mimeType: string): string {
  const pathname = URL.canParse(uri) ? new URL(uri).pathname : uri;
  return (
    /\.[A-Za-z0-9]{1,8}$/.exec(pathname)?.[0] ?? IMAGE_EXTENSIONS[mimeType.toLowerCase()] ?? ".bin"
  );
}

/** The URIs of the read's image contents (blobs of an `image/` type), in the read's order. */
function imageUris(event: ResourceEvent): string[] {
  const structured = isRecord(event.structuredContent) ? event.structuredContent : {};
  const contents = Array.isArray(structured.contents) ? structured.contents : [];
  return contents.flatMap((c: unknown) =>
    isRecord(c) && typeof c.blob === "string" && str(c.mimeType)?.startsWith("image/")
      ? [str(c.uri) ?? ""]
      : [],
  );
}

/**
 * The URI of the image block at `index`: by URI, not by position, where Pi says which it is (a
 * read of several contents labels each with a `<uri>:` line just before it); else the read's
 * only image; else the next image content not yet named (Pi's cut moves images after the text).
 */
function uriOfImage(
  content: readonly Block[],
  index: number,
  uris: readonly string[],
  used: Set<string>,
  fallback: string,
): string {
  const label = content[index - 1];
  const named =
    label?.type === "text" && typeof label.text === "string" && label.text.endsWith(":")
      ? label.text.slice(0, -1)
      : undefined;
  const pick =
    (named !== undefined && uris.includes(named) ? named : undefined) ??
    (uris.length === 1 ? uris[0] : undefined) ??
    uris.find((uri) => !used.has(uri)) ??
    fallback;
  used.add(pick);
  return pick;
}

/** A server's URI or type as text in Pi's line: no brackets, parentheses or control characters. */
const shownInLine = (text: string) =>
  Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return code < 0x20 || code === 0x7f || "[]()".includes(c) ? "_" : c;
  }).join("");

/**
 * KOBE-1144: a resource read's images saved as files for a text-only model; undefined when the
 * model accepts images or the result has none.
 */
export async function resourceImagesAsFiles(
  event: ResourceEvent,
  modelAcceptsImages: boolean,
  files: OutputFiles,
): Promise<ToolResultPatch | undefined> {
  if (modelAcceptsImages || event.toolName !== READ_RESOURCE_TOOL || event.isError === true) {
    return undefined;
  }
  if (!event.content.some((block) => block.type === "image")) return undefined;
  const uris = imageUris(event);
  const fallback = isRecord(event.input) ? (str(event.input.uri) ?? "") : "";
  const used = new Set<string>();
  const content: Block[] = [];
  for (const [index, block] of event.content.entries()) {
    if (block.type !== "image") {
      content.push(block);
      continue;
    }
    const uri = uriOfImage(event.content, index, uris, used, fallback);
    const mimeType = str(block.mimeType) ?? "image";
    const data = Buffer.from(str(block.data) ?? "", "base64");
    const kind = `${shownInLine(mimeType)}, ${formatSize(data.length)}`;
    const shown = shownInLine(uri);
    try {
      const file = await files.save(data, extensionOf(uri, mimeType));
      content.push({ type: "text", text: `[Binary resource ${shown} (${kind}) saved to ${file}]` });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      content.push({
        type: "text",
        text: `[Binary resource ${shown} (${kind}) could not be saved: ${reason}]`,
      });
    }
  }
  return {
    content,
    ...(event.details === undefined ? {} : { details: event.details }),
    ...(event.structuredContent === undefined
      ? {}
      : { structuredContent: event.structuredContent }),
  };
}

/** The listing's entries kept per connector, and per cut connector how many were left out. */
function capEntries(items: readonly unknown[]): {
  kept: unknown[];
  truncated: { server: string; listed: number; omitted: number }[];
} {
  const counts = new Map<string, number>();
  const kept: unknown[] = [];
  for (const item of items) {
    const server = isRecord(item) ? (str(item.server) ?? "") : "";
    const seen = counts.get(server) ?? 0;
    counts.set(server, seen + 1);
    if (seen < LISTING_CAP_PER_CONNECTOR) kept.push(item);
  }
  const truncated = [...counts]
    .filter(([, n]) => n > LISTING_CAP_PER_CONNECTOR)
    .map(([server, n]) => ({
      server,
      listed: LISTING_CAP_PER_CONNECTOR,
      omitted: n - LISTING_CAP_PER_CONNECTOR,
    }));
  return { kept, truncated };
}

/**
 * KOBE-1145: a listing across every connector capped per connector; undefined when it is one
 * connector's page, an error, or within the cap.
 */
export async function capResourceListing(
  event: ResourceEvent,
  files: OutputFiles,
): Promise<ToolResultPatch | undefined> {
  const key = event.toolName === undefined ? undefined : LISTING_KEYS[event.toolName];
  if (key === undefined || event.isError === true) return undefined;
  if (isRecord(event.input) && str(event.input.server)?.trim()) return undefined;
  const payload = event.structuredContent;
  if (!isRecord(payload) || "server" in payload || !Array.isArray(payload[key])) return undefined;
  const { kept, truncated } = capEntries(payload[key]);
  if (truncated.length === 0) return undefined;
  const { [key]: _all, ...rest } = payload;
  const capped = {
    truncated,
    note:
      `At most ${LISTING_CAP_PER_CONNECTOR} entries per connector are listed across all ` +
      `connectors. List one connector (server) and follow its nextCursor for the rest.`,
    [key]: kept,
    ...rest,
  };
  const details = isRecord(event.details) ? event.details : {};
  const old = str(details.fullOutputPath);
  // Pi saved the uncapped listing for the model: replaced by the capped one.
  if (old !== undefined) await files.remove(old);
  const { content, fullOutputPath } = await limitText(JSON.stringify(capped), files);
  const { fullOutputPath: _old, ...otherDetails } = details;
  return {
    content,
    details: { ...otherDetails, ...(fullOutputPath === undefined ? {} : { fullOutputPath }) },
    structuredContent: capped,
  };
}

/**
 * pi-mcp's `limitMcpContent` for one text: within {@link MCP_OUTPUT_MAX_BYTES} as it is,
 * else the start and the end with the middle cut, in Pi's format (the chat's tool card reads it),
 * and the full text saved.
 */
export async function limitText(
  text: string,
  files: OutputFiles,
): Promise<{ content: Block[]; fullOutputPath?: string }> {
  const cut = truncateMiddle(text, MCP_OUTPUT_MAX_BYTES);
  if (cut === undefined) return { content: [{ type: "text", text }] };
  let fullOutputPath: string | undefined;
  let where: string;
  try {
    fullOutputPath = await files.save(text, ".txt");
    where = `\n\n[Full output: ${fullOutputPath} (read it with offset/limit)]`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    where = `\n\n[Could not save the full output: ${reason}]`;
  }
  const tokens = Math.ceil(cut.totalBytes / 4);
  const head = `Warning: truncated output (original token count: ${tokens})\nTotal output lines: ${cut.totalLines}\n\n`;
  return {
    content: [{ type: "text", text: `${head}${cut.content}${where}` }],
    ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
  };
}

/** pi-mcp's `truncateMiddle`: half of `maxBytes` from each end, cut at character starts. */
function truncateMiddle(
  text: string,
  maxBytes: number,
): { content: string; totalBytes: number; totalLines: number } | undefined {
  const buf = Buffer.from(text, "utf-8");
  if (buf.length <= maxBytes) return undefined;
  const isBoundary = (i: number) => i >= buf.length || ((buf[i] as number) & 0xc0) !== 0x80;
  let headEnd = Math.floor(maxBytes / 2);
  while (headEnd > 0 && !isBoundary(headEnd)) headEnd--;
  let tailStart = buf.length - (maxBytes - Math.floor(maxBytes / 2));
  while (tailStart < buf.length && !isBoundary(tailStart)) tailStart++;
  const head = buf.subarray(0, headEnd).toString("utf-8");
  const tail = buf.subarray(tailStart).toString("utf-8");
  const removed = Array.from(buf.subarray(headEnd, tailStart).toString("utf-8")).length;
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return {
    content: `${head}…${removed} chars truncated…${tail}`,
    totalBytes: buf.length,
    totalLines: lines,
  };
}
