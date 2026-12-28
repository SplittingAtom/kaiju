import path from "node:path";
import type { ExecTransport } from "./client.js";
import { findExisting, isAbsence, lookupFailure, readCandidates } from "./path-lookup.js";
import { pathExists, RemoteError, toError } from "./remote-ops.js";
import { OP_EXEC, OP_STAT } from "./protocol.js";

/**
 * Pi's `grep` and `find` tools with ripgrep / fd run by the executor. Pi's own versions spawn `rg`
 * and `fd` from Pi's process (`core/tools/grep.js`, `find.js`: custom `operations` cover only
 * `isDirectory` / `readFile` / `glob`, not the spawn, and with a custom `glob` find formats its
 * output differently), so these two re-implement the tools' `execute` from the same source, with
 * the same arguments, parsing, limits and messages (verified Pi 1.6.0 and 1.6.1; the path lookup Pi 1.11.0's, path-lookup.ts). What Pi exports
 * (truncation helpers, size formatting) is reused through {@link SearchHelpers}.
 */
export interface SearchHelpers {
  truncateHead(
    content: string,
    options?: { maxLines?: number },
  ): { content: string; truncated: boolean };
  truncateLine(line: string, maxChars?: number): { text: string; wasTruncated: boolean };
  formatSize(bytes: number): string;
  readonly DEFAULT_MAX_BYTES: number;
}

export interface ToolResultLike {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly details: unknown;
}

/** A function, so TypeScript does not remember an earlier check across the awaits. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** GREP_MAX_LINE_LENGTH in Pi's core/tools/truncate.js. */
const GREP_MAX_LINE_LENGTH = 500;
const DEFAULT_GREP_LIMIT = 100;
const DEFAULT_FIND_LIMIT = 1000;
/** Whether a path is a directory, asked of the executor; rejects with the errno code (ENOENT). */
async function isDirectoryRemote(transport: ExecTransport, file: string): Promise<boolean> {
  const stat = await transport.request({ op: OP_STAT, path: file });
  if (!stat.ok) throw toError(stat);
  return stat.fields.kind === "dir";
}

/** A dead executor is reported as such, not as a failed path check. */
function rethrowUnavailable(error: unknown): void {
  if (error instanceof RemoteError && error.code === "unavailable") throw error;
}

/** Lines of a stream of chunks, as Node's readline gives them (split on LF, CR before it kept). */
function lineSplitter(onLine: (line: string) => void): { push(chunk: Buffer): void; end(): void } {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk.toString("utf-8");
      for (let lf = pending.indexOf("\n"); lf !== -1; lf = pending.indexOf("\n")) {
        const line = pending.slice(0, lf);
        pending = pending.slice(lf + 1);
        onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      }
    },
    end() {
      if (pending !== "") onLine(pending);
      pending = "";
    },
  };
}

interface GrepInput {
  pattern: string;
  path?: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
}

/** Pi's `decodeRgText`: ripgrep sends non-UTF-8 paths and lines base64-encoded in `bytes`. */
function decodeRgText(data: { text?: unknown; bytes?: unknown } | undefined): string {
  if (typeof data?.text === "string") return data.text;
  if (typeof data?.bytes === "string") return Buffer.from(data.bytes, "base64").toString("utf-8");
  return "";
}

type RgText = { text?: unknown; bytes?: unknown };

/**
 * Pi 1.6's grep (`core/tools/grep.js`): a directory search runs rg inside the search path on
 * `.`, so `glob` is relative to `path` (Pi #11807); a leading `./` in `glob` is dropped; context
 * lines come from `rg --context` (no matched file is read, Pi #9276); the limit notice needs one
 * more match past the limit, and the last match keeps its trailing context.
 */
export async function executeGrep(
  transport: ExecTransport,
  helpers: SearchHelpers,
  input: GrepInput,
  cwd: string,
  signal: AbortSignal | undefined,
  homeDir?: string,
): Promise<ToolResultLike> {
  if (isAborted(signal)) throw new Error("Operation aborted");
  // Pi 1.11's grep: the path as written, else the first other spelling that names an entry.
  const lookup = await findExisting(
    readCandidates(input.path || ".", cwd, homeDir),
    (candidate) => isDirectoryRemote(transport, candidate),
    signal,
  );
  if (isAborted(signal)) throw new Error("Operation aborted");
  const searchPath = lookup.candidate.absolutePath;
  if (lookup.kind === "missing") throw new Error(`Path not found: ${searchPath}`);
  if (lookup.kind === "failed") {
    rethrowUnavailable(lookup.error);
    throw lookupFailure(lookup.candidate, lookup.error);
  }
  let isDirectory: boolean;
  if (lookup.kind === "found") isDirectory = lookup.answer;
  else {
    try {
      isDirectory = await isDirectoryRemote(transport, searchPath);
    } catch (error) {
      rethrowUnavailable(error);
      throw isAbsence(error)
        ? new Error(`Path not found: ${searchPath}`)
        : lookupFailure(lookup.candidate, error);
    }
    if (isAborted(signal)) throw new Error("Operation aborted");
  }
  // Clamped so String() never gives exponent notation, which rg rejects.
  const contextValue =
    input.context && input.context > 0
      ? Math.min(Math.floor(input.context), Number.MAX_SAFE_INTEGER)
      : 0;
  const effectiveLimit = Math.max(1, Math.floor(input.limit ?? DEFAULT_GREP_LIMIT));
  const formatPath = (filePath: string): string => {
    if (isDirectory) {
      const relative = path.relative(searchPath, path.resolve(searchPath, filePath));
      if (relative && !relative.startsWith("..")) return relative.replace(/\\/g, "/");
    }
    return path.basename(filePath);
  };

  // --no-config like Pi's grep: RIPGREP_CONFIG_PATH must not change the tool contract.
  const args = ["rg", "--no-config", "--json", "--line-number", "--color=never", "--hidden"];
  if (input.ignoreCase) args.push("--ignore-case");
  if (input.literal) args.push("--fixed-strings");
  if (input.glob) args.push("--glob", input.glob.replace(/^(!?)(?:\.\/)+/, "$1"));
  if (contextValue > 0) args.push("--context", String(contextValue));
  args.push("--", input.pattern, isDirectory ? "." : searchPath);

  const outputLines: string[] = [];
  let outputBytes = 0;
  let outputLineCount = 0;
  let linesTruncated = false;
  let matchCount = 0;
  let matchLimitReached = false;
  let limitHit = false;
  let trailingContextEnd = 0;
  let lastFile: string | undefined;
  let done = false;
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const pushLine = (filePath: string, lineNumber: number, lineText: string, isMatch: boolean) => {
    lastFile = filePath;
    const relativePath = formatPath(filePath);
    // Only the line terminator: a lone CR inside a line is content, as in Pi's read tool.
    const sanitized = lineText.replace(/\r?\n?$/, "");
    const { text, wasTruncated } = helpers.truncateLine(sanitized, GREP_MAX_LINE_LENGTH);
    if (wasTruncated) linesTruncated = true;
    const line = isMatch
      ? `${relativePath}:${lineNumber}: ${text}`
      : `${relativePath}-${lineNumber}- ${text}`;
    // Past the byte cap lines are counted but not kept: truncateHead drops them anyway.
    if (outputBytes - 1 <= helpers.DEFAULT_MAX_BYTES) outputLines.push(line);
    outputBytes += Buffer.byteLength(line, "utf-8") + 1;
    outputLineCount += 1;
  };
  const lines = lineSplitter((line) => {
    if (done || !line.trim()) return;
    let event: {
      type?: string;
      data?: { path?: RgText; line_number?: unknown; lines?: RgText };
    };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      return;
    }
    const isMatch = event.type === "match";
    if (!isMatch && event.type !== "context") return;
    const filePath = decodeRgText(event.data?.path);
    const lineNumber = event.data?.line_number;
    if (!filePath || typeof lineNumber !== "number") return;
    const lineText = decodeRgText(event.data?.lines);
    if (!limitHit) {
      pushLine(filePath, lineNumber, lineText, isMatch);
      if (!isMatch) return;
      matchCount += 1;
      if (matchCount >= effectiveLimit) {
        limitHit = true;
        trailingContextEnd = lineNumber + contextValue;
      }
      return;
    }
    const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd;
    // A match inside the last match's trailing context is shown as context.
    if (inWindow) pushLine(filePath, lineNumber, lineText, false);
    // Only another match proves that the limit cut results off.
    if (isMatch) matchLimitReached = true;
    if (matchLimitReached && !(inWindow && lineNumber < trailingContextEnd)) {
      done = true;
      stop.abort();
    }
  });
  let stderr = "";
  let outcome;
  try {
    outcome = await transport.request(
      { op: OP_EXEC, cwd: isDirectory ? searchPath : cwd, argv: args },
      {
        signal: stop.signal,
        onStream: (stream, data) => {
          if (stream === "stdout") lines.push(data);
          else stderr += data.toString();
        },
      },
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  lines.end();
  if (isAborted(signal)) throw new Error("Operation aborted");
  if (!outcome.ok) {
    if (outcome.error.code === "aborted" && done) {
      // stopped by us once the limit was proven: not an error
    } else if (outcome.error.code === "spawn_failed") {
      throw new Error(`Failed to run ripgrep: ${outcome.error.message}`);
    } else {
      throw toError(outcome);
    }
  } else {
    const code = outcome.fields.exit_code;
    if (!done && code !== 0 && code !== 1) {
      throw new Error(stderr.trim() || `ripgrep exited with code ${String(code)}`);
    }
  }
  if (matchCount === 0) {
    return { content: [{ type: "text", text: "No matches found" }], details: undefined };
  }

  const truncation = {
    ...helpers.truncateHead(outputLines.join("\n"), { maxLines: Number.MAX_SAFE_INTEGER }),
    totalLines: outputLineCount,
    totalBytes: outputBytes - 1,
  };
  let output = truncation.content;
  const details: Record<string, unknown> = {};
  const notices: string[] = [];
  if (matchLimitReached) {
    notices.push(
      `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
    details.matchLimitReached = effectiveLimit;
  }
  if (truncation.truncated) {
    notices.push(`${helpers.formatSize(helpers.DEFAULT_MAX_BYTES)} limit reached`);
    details.truncation = truncation;
  }
  if (linesTruncated) {
    notices.push(
      `Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
    );
    details.linesTruncated = true;
  }
  if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: output }],
    details: Object.keys(details).length > 0 ? details : undefined,
  };
}

interface FindInput {
  pattern: string;
  path?: string;
  limit?: number;
}

/** Pi's `relativizeFindResultPath` (posix only: the sandbox is Linux). */
export function relativizeFindResultPath(resultPath: string, searchPath: string): string {
  const hadTrailingSeparator = resultPath.endsWith("/");
  const relativePath = path.isAbsolute(resultPath)
    ? path.relative(searchPath, resultPath)
    : resultPath;
  return hadTrailingSeparator && !relativePath.endsWith("/") ? `${relativePath}/` : relativePath;
}

/**
 * Pi 1.6's find (`core/tools/find.js`, fd branch, posix): a leading `./` is dropped; a relative
 * path pattern is anchored at the search path (Pi #12066: `src/*.ts` finds `src/a.ts`, not
 * `pkg/src/b.ts`) with smart case set explicitly; a limit below 1 means 1 (fd treats 0 as
 * unlimited); fd is asked for one result past the limit, so "exactly N" is not reported as cut off.
 */
export async function executeFind(
  transport: ExecTransport,
  helpers: SearchHelpers,
  input: FindInput,
  cwd: string,
  signal: AbortSignal | undefined,
  homeDir?: string,
): Promise<ToolResultLike> {
  if (isAborted(signal)) throw new Error("Operation aborted");
  // Pi 1.11's find: the path as written, else the first other spelling that names an entry.
  const lookup = await findExisting(
    readCandidates(input.path || ".", cwd, homeDir),
    async (candidate) => ((await pathExists(transport, candidate)) ? true : undefined),
    signal,
  );
  if (isAborted(signal)) throw new Error("Operation aborted");
  if (lookup.kind === "failed") {
    rethrowUnavailable(lookup.error);
    throw lookupFailure(lookup.candidate, lookup.error);
  }
  const searchPath = lookup.candidate.absolutePath;
  const effectiveLimit = Math.max(1, Math.floor(input.limit ?? DEFAULT_FIND_LIMIT));
  // Inside a git repository fd keeps its git-aware default; elsewhere --no-require-git.
  let insideGitRepo = false;
  for (let current = searchPath; ;) {
    if (await pathExists(transport, path.join(current, ".git"))) {
      insideGitRepo = true;
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (isAborted(signal)) throw new Error("Operation aborted");
  const args = ["--color=never", "--hidden"];
  if (!insideGitRepo) args.push("--no-require-git");
  // fd's full paths never contain "/./", so "./src/*.ts" would find nothing.
  let effectivePattern = input.pattern.replace(/^(?:\.\/)+/, "");
  const isPathPattern = effectivePattern.includes("/");
  // fd's smart case: an all-lowercase pattern matches case-insensitively.
  const ignoreCase = effectivePattern === effectivePattern.toLowerCase();
  const isRelativePathPattern = isPathPattern && !path.isAbsolute(effectivePattern);
  args.push("--glob", "--max-results", String(effectiveLimit + 1));
  if (isPathPattern) args.push("--full-path");
  if (isRelativePathPattern) {
    // fd matches the absolute path: prefix the glob-escaped search path. Smart case follows the
    // user's pattern, not the search path's letters, so it is set explicitly.
    const escapedRoot = searchPath.replace(/\/+$/, "").replace(/[\\*?[\]{}]/g, "\\$&");
    effectivePattern = `${escapedRoot}/${effectivePattern}`;
    if (ignoreCase) args.push("--ignore-case");
  }
  args.push("--", effectivePattern, searchPath);

  const found: string[] = [];
  let stderr = "";
  const lines = lineSplitter((line) => void found.push(line));
  const run = async (program: string) => {
    found.length = 0;
    stderr = "";
    return transport.request(
      { op: OP_EXEC, cwd, argv: [program, ...args] },
      {
        signal,
        onStream: (stream, data) => {
          if (stream === "stdout") lines.push(data);
          else stderr += data.toString();
        },
      },
    );
  };
  // Debian ships fd as `fdfind`.
  let outcome = await run("fd");
  if (!outcome.ok && outcome.error.code === "spawn_failed") outcome = await run("fdfind");
  lines.end();
  if (isAborted(signal)) throw new Error("Operation aborted");
  if (!outcome.ok) {
    if (outcome.error.code === "aborted") throw new Error("Operation aborted");
    if (outcome.error.code === "spawn_failed")
      throw new Error(`Failed to run fd: ${outcome.error.message}`);
    throw toError(outcome);
  }
  const stored: string[] = [];
  let resultCount = 0;
  let outputBytes = 0;
  let resultLimitReached = false;
  for (const rawLine of found) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!line) continue;
    if (resultCount === effectiveLimit) {
      resultLimitReached = true;
      continue;
    }
    const result = relativizeFindResultPath(line, searchPath);
    resultCount += 1;
    if (outputBytes - 1 <= helpers.DEFAULT_MAX_BYTES) stored.push(result);
    outputBytes += Buffer.byteLength(result, "utf-8") + 1;
  }
  const code = outcome.fields.exit_code;
  if (code !== 0 && resultCount === 0)
    throw new Error(stderr.trim() || `fd exited with code ${String(code)}`);
  if (resultCount === 0) {
    return {
      content: [{ type: "text", text: "No files found matching pattern" }],
      details: undefined,
    };
  }
  const truncation = {
    ...helpers.truncateHead(stored.join("\n"), { maxLines: Number.MAX_SAFE_INTEGER }),
    totalLines: resultCount,
    totalBytes: outputBytes - 1,
  };
  let resultOutput = truncation.content;
  const details: Record<string, unknown> = {};
  const notices: string[] = [];
  if (resultLimitReached) {
    notices.push(
      `${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
    details.resultLimitReached = effectiveLimit;
  }
  if (truncation.truncated) {
    notices.push(`${helpers.formatSize(helpers.DEFAULT_MAX_BYTES)} limit reached`);
    details.truncation = truncation;
  }
  if (notices.length > 0) resultOutput += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: resultOutput }],
    details: Object.keys(details).length > 0 ? details : undefined,
  };
}
