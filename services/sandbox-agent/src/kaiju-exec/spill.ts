import { constants as FS } from "node:fs";
import { open, unlink } from "node:fs/promises";
import path from "node:path";
import type { ExecTransport } from "./client.js";
import { CHUNK_BYTES, MAX_FILE_BYTES, OP_WRITE } from "./protocol.js";
import { toError } from "./remote-ops.js";

/**
 * KOBE-882: hand Pi's output files to the tools. Pi saves what it cannot show the model in full
 * (bash's full output when truncated, a large MCP result's full text, a binary MCP resource) as
 * `<TMPDIR>/pi-<kind>-<16 hex>.<ext>`, mode 0600, and names the path in the result. Pi's TMPDIR is
 * private to Pi (KOBE-196) and the tools run as the partner uid (KOBE-167), so every tool, the
 * routed `read` included, got EACCES on that path.
 *
 * After each tool call (Pi's `tool_result` event) every such path in the result is copied, from Pi's
 * own process, through the executor (so the copy is the partner uid's) into the thread's output
 * directory, which only the agent and that partner uid can enter (`preparePiPrivateDirs`): an
 * exclusive, owner-only create, never through a link. The result then names the copy, Pi's file is
 * deleted, and nothing gains access to anything new: the data is a tool result of this thread,
 * the copy belongs to this thread's tool uid, and no other thread's uid can reach the directory.
 */
export interface SpillDirs {
  /** Pi's own TMPDIR (where Pi writes its output files). */
  readonly piTmp: string;
  /** The thread's output directory (the partner uid writes and reads there). */
  readonly outDir: string;
}

type Block = { readonly type: string; readonly text?: string; readonly [key: string]: unknown };

export interface ToolResultLike {
  readonly content: readonly Block[];
  readonly details?: unknown;
  readonly structuredContent?: unknown;
}

export interface ToolResultPatch {
  content: Block[];
  details?: unknown;
  structuredContent?: unknown;
}

/** Pi's output-file names (`utils/output-files.js`: prefix, 8 random bytes as hex, extension). */
const OUTPUT_FILE = String.raw`pi-[a-z]+-[0-9a-f]{16}(?:\.[A-Za-z0-9]{1,8})?(?![A-Za-z0-9_-])`;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every Pi output-file path directly in `piTmp` that the text names. */
function pathsIn(text: string, piTmp: string): string[] {
  const pattern = new RegExp(`${escape(piTmp)}/${OUTPUT_FILE}`, "g");
  return text.match(pattern) ?? [];
}

/** Pi's file, read without following a link; only a regular file of Pi's own uid. */
async function readOwnFile(file: string): Promise<Buffer> {
  const handle = await open(file, FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    if (info.uid !== process.getuid?.()) throw new Error("not Pi's own file");
    if (info.size > MAX_FILE_BYTES) {
      throw new Error(`larger than ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Create `file` as the executor's uid, owner-only and exclusive, then append the rest. */
async function writeCopy(transport: ExecTransport, file: string, data: Buffer): Promise<void> {
  let offset = 0;
  do {
    const chunk = data.subarray(offset, offset + CHUNK_BYTES);
    const outcome = await transport.request({
      op: OP_WRITE,
      path: file,
      data: chunk.toString("base64"),
      ...(offset === 0 ? { exclusive: true } : { append: true }),
    });
    if (!outcome.ok) throw toError(outcome);
    offset += chunk.length;
  } while (offset < data.length);
}

/** Every string in a JSON-like value with each `from` path replaced by its copy. */
function rewrite(value: unknown, moved: ReadonlyMap<string, string>, depth = 0): unknown {
  if (typeof value === "string") {
    let out = value;
    for (const [from, to] of moved) out = out.split(from).join(to);
    return out;
  }
  if (depth > 16 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => rewrite(item, moved, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, rewrite(item, moved, depth + 1)]),
  );
}

const textOf = (result: ToolResultLike) =>
  result.content.map((block) => (typeof block.text === "string" ? block.text : "")).join("\n");

/**
 * The result with Pi's output files handed to the tools, or undefined when it names none. A file
 * that cannot be handed over keeps its path, and a note tells the model the tools cannot open it.
 */
export async function handOverSpills(
  result: ToolResultLike,
  transport: ExecTransport,
  dirs: SpillDirs,
): Promise<ToolResultPatch | undefined> {
  const found = new Set(pathsIn(textOf(result), dirs.piTmp));
  for (const value of [result.details, result.structuredContent]) {
    if (value !== undefined)
      for (const p of pathsIn(JSON.stringify(value), dirs.piTmp)) found.add(p);
  }
  if (found.size === 0) return undefined;
  const moved = new Map<string, string>();
  const failed: string[] = [];
  for (const file of found) {
    const copy = path.join(dirs.outDir, path.basename(file));
    try {
      await writeCopy(transport, copy, await readOwnFile(file));
    } catch (error) {
      failed.push(`${file} (${(error as Error).message})`);
      continue;
    }
    moved.set(file, copy);
    await unlink(file).catch(() => undefined);
  }
  const content = result.content.map((block) =>
    typeof block.text === "string"
      ? { ...block, text: rewrite(block.text, moved) as string }
      : block,
  );
  if (failed.length > 0) {
    content.push({
      type: "text",
      text:
        `[Note: the full output could not be copied where your tools can read it, so no tool ` +
        `can open ${failed.join(", ")}.]`,
    });
  }
  const patch: ToolResultPatch = { content };
  if (moved.size > 0 && result.details !== undefined) {
    patch.details = rewrite(result.details, moved);
  }
  // Pi drops structured content that is not returned along with new content.
  if (result.structuredContent !== undefined) {
    patch.structuredContent = rewrite(result.structuredContent, moved);
  }
  return patch;
}
