import { constants as FS } from "node:fs";
import { open, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { ExecTransport } from "./client.js";
import { CHUNK_BYTES, MAX_FILE_BYTES, OP_EXEC, OP_WRITE } from "./protocol.js";
import { toError } from "./remote-ops.js";

/**
 * KOBE-882: hand Pi's output files to the tools. Pi saves what it cannot show the model in full
 * (bash's full output when truncated, a large MCP result's full text, a binary MCP resource) as
 * `<TMPDIR>/pi-<kind>-<16 hex>.<ext>`, mode 0600, and names the path in the result. Pi's TMPDIR is
 * private to Pi (KOBE-196) and the tools run as the partner uid (KOBE-167), so every tool, the
 * routed `read` included, got EACCES on that path.
 *
 * After each tool call (Pi's `tool_result` event) every output file that call produced (as Pi reports
 * it, not as the tool's output names it: KOBE-888) is copied, in chunks, from Pi's own process, through the executor (so the copy is the partner uid's) into the thread's output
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
  readonly toolCallId?: string;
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
const OUTPUT_FILE = String.raw`pi-[a-z]+-[0-9a-f]{16}(?:\.[A-Za-z0-9]{1,8})?`;
const OUTPUT_FILE_NAME = new RegExp(`^${OUTPUT_FILE}$`);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The names of Pi's output files in `piTmp` now. Taken when a call starts (`tool_call`), so that
 * its result is only ever matched with files it produced; undefined when the directory cannot be
 * listed (then only the path Pi itself reports in the result's details is handed over).
 */
export async function outputFilesIn(piTmp: string): Promise<ReadonlySet<string> | undefined> {
  try {
    return new Set((await readdir(piTmp)).filter((name) => OUTPUT_FILE_NAME.test(name)));
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The output files this call produced, from what Pi itself reports, never from what the tool
 * printed (KOBE-888): a tool can list Pi's TMPDIR, and naming another call's file in its output
 * must not make the handover copy and delete it.
 *
 * - `details.fullOutputPath`: Pi's own field for the full text of a truncated result (bash, MCP
 *   results and resources). Tool output never reaches `details`.
 * - A binary MCP resource is named only in the text Pi writes for it, `[Binary resource <uri>
 *   (<kind>) saved to <path>]`, so that form counts only in an MCP result (Pi's MCP details carry
 *   `server` and `tool`), and only for a file that was not there when the call started.
 *
 * Every path lies directly in `piTmp` and has Pi's name pattern; with a snapshot `before`, a file
 * that was already there when the call started is never this call's.
 */
function spillsOf(
  result: ToolResultLike,
  piTmp: string,
  before: ReadonlySet<string> | undefined,
): string[] {
  const own = new RegExp(`^${escape(piTmp)}/${OUTPUT_FILE}$`);
  const isNew = (file: string) => before === undefined || !before.has(path.basename(file));
  const found = new Set<string>();
  const details = isRecord(result.details) ? result.details : {};
  const reported = details.fullOutputPath;
  if (typeof reported === "string" && own.test(reported) && isNew(reported)) found.add(reported);
  if (
    before !== undefined &&
    typeof details.server === "string" &&
    typeof details.tool === "string"
  ) {
    const saved = new RegExp(String.raw`\) saved to (${escape(piTmp)}/${OUTPUT_FILE})\]`, "g");
    for (const block of result.content) {
      if (block.type !== "text" || typeof block.text !== "string") continue;
      for (const match of block.text.matchAll(saved)) {
        const file = match[1] as string;
        if (isNew(file)) found.add(file);
      }
    }
  }
  return [...found];
}

/**
 * Pi's file in chunks of at most {@link CHUNK_BYTES}, read without following a link; only a
 * regular file of Pi's own uid, at most {@link MAX_FILE_BYTES}. Streamed so that a large file is
 * never held in memory whole (KOBE-888).
 */
async function* chunksOfOwnFile(file: string): AsyncGenerator<Buffer> {
  const handle = await open(file, FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    if (info.uid !== process.getuid?.()) throw new Error("not Pi's own file");
    if (info.size > MAX_FILE_BYTES) {
      throw new Error(`larger than ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
    }
    // Only what was there when it was opened: Pi has finished writing it.
    let left = info.size;
    while (left > 0) {
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, left));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      left -= bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

/** Why a copy failed, and whether a partial copy could not be removed. */
class CopyError extends Error {
  constructor(
    message: string,
    readonly partialLeft: boolean,
  ) {
    super(message);
  }
}

const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

/** Remove a copy this handover created, as the executor's uid (the only uid that may). */
async function removeCopy(transport: ExecTransport, file: string): Promise<boolean> {
  const outcome = await transport.request({
    op: OP_EXEC,
    cwd: path.dirname(file),
    command: `rm -f -- ${quote(file)}`,
    timeout_s: 30,
  });
  return outcome.ok && outcome.fields.exit_code === 0;
}

/**
 * Create `copy` as the executor's uid, owner-only and exclusive, then append the rest chunk by
 * chunk. A copy that fails after it was created is removed (KOBE-888): a partial file must not pass
 * for the full output.
 */
async function writeCopy(transport: ExecTransport, from: string, copy: string): Promise<void> {
  let created = false;
  try {
    const send = async (chunk: Buffer) => {
      const outcome = await transport.request({
        op: OP_WRITE,
        path: copy,
        data: chunk.toString("base64"),
        ...(created ? { append: true } : { exclusive: true }),
      });
      if (!outcome.ok) throw toError(outcome);
      created = true;
    };
    for await (const chunk of chunksOfOwnFile(from)) await send(chunk);
    // An empty file still gets its (empty) copy.
    if (!created) await send(Buffer.alloc(0));
  } catch (error) {
    const message = (error as Error).message;
    if (!created) throw new CopyError(message, false);
    const removed = await removeCopy(transport, copy).catch(() => false);
    throw new CopyError(message, !removed);
  }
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

/**
 * The result with the output files this call produced handed to the tools, or undefined when there
 * are none. `before` is {@link outputFilesIn} as the call started. A file that cannot be handed over
 * keeps its path, and a note tells the model the tools cannot open it (or that a copy is partial).
 */
export async function handOverSpills(
  result: ToolResultLike,
  transport: ExecTransport,
  dirs: SpillDirs,
  before?: ReadonlySet<string>,
): Promise<ToolResultPatch | undefined> {
  const found = spillsOf(result, dirs.piTmp, before);
  if (found.length === 0) return undefined;
  const moved = new Map<string, string>();
  const failed: string[] = [];
  for (const file of found) {
    const copy = path.join(dirs.outDir, path.basename(file));
    try {
      await writeCopy(transport, file, copy);
    } catch (error) {
      const partial =
        error instanceof CopyError && error.partialLeft
          ? `; the incomplete copy ${copy} could not be removed`
          : "";
      failed.push(`${file} (${(error as Error).message}${partial})`);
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
