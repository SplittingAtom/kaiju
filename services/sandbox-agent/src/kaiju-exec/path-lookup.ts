import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

/**
 * Pi 1.11's path handling for tools that need an existing entry (`core/tools/path-utils.js`,
 * verified 1.11.0), for the two tools kaiju-exec re-implements (grep, find; see search.ts). Pi
 * does not export it. Paths are taken as written (no leading `@` stripped, Unicode spaces kept);
 * when the written path names nothing, the spellings a model commonly gets wrong are tried in
 * Pi's order.
 */

export interface Candidate {
  readonly spelling: string;
  readonly absolutePath: string;
}

/** Pi's `resolveToCwd` (1.11): `~` expanded, a `file://` URL decoded, then against the cwd. */
export function resolveToCwd(input: string, cwd: string, homeDir?: string): string {
  let value = input;
  const home = homeDir ?? process.env.HOME ?? homedir();
  if (value === "~") value = home;
  else if (value.startsWith("~/")) value = path.join(home, value.slice(2));
  if (/^file:\/\//.test(value)) value = fileURLToPath(value);
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(cwd, value);
}

/** Pi's `readCandidates`: the path as written first, then its variants, deduplicated by place. */
export function readCandidates(filePath: string, cwd: string, homeDir?: string): Candidate[] {
  const candidates = new Map<string, Candidate>();
  for (const spelling of spellings(filePath)) {
    const absolutePath = resolveToCwd(spelling, cwd, homeDir);
    if (!candidates.has(absolutePath)) candidates.set(absolutePath, { spelling, absolutePath });
  }
  return [...candidates.values()];
}

function spellings(filePath: string): string[] {
  return filePath.startsWith("file://") ? [filePath, ...urlForms(filePath)] : forms(filePath);
}

/** A file URL's changed spellings: its decoded names varied form by form, written back encoded. */
function urlForms(href: string): string[] {
  let url: URL;
  let names: string[][];
  try {
    url = new URL(href);
    names = url.pathname.split("/").map((name) => forms(decodeURIComponent(name)));
  } catch {
    return [];
  }
  const changed = new Set<string>();
  const count = names[0]?.length ?? 0;
  for (let form = 1; form < count; form++) {
    if (names.every((name) => name[form] === name[0])) continue;
    const varied = new URL(url);
    varied.pathname = names
      .map((name) => encodeURIComponent(name[form] ?? "").replace(/%3A/gi, ":"))
      .join("/");
    changed.add(varied.href);
  }
  return [...changed];
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

function forms(value: string): string[] {
  return [...variants(value), ...variants(value.replace(UNICODE_SPACES, " "))];
}

/** U+202F before AM/PM, NFD, a curly apostrophe, and NFD with a curly apostrophe. */
function variants(filePath: string): string[] {
  const decomposed = filePath.normalize("NFD");
  return [
    filePath,
    filePath.replace(/ (AM|PM)\./gi, "\u202F$1."),
    decomposed,
    filePath.replace(/'/g, "\u2019"),
    decomposed.replace(/'/g, "\u2019"),
  ];
}

export type Lookup<T> =
  | { readonly kind: "unchecked"; readonly candidate: Candidate }
  | { readonly kind: "found"; readonly candidate: Candidate; readonly answer: T }
  | { readonly kind: "missing"; readonly candidate: Candidate }
  | { readonly kind: "failed"; readonly candidate: Candidate; readonly error: unknown };

/** A rejection that says the path names nothing (`ENOENT`; `ENOTDIR` is an entry). */
export function isAbsence(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "ENOENT"
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error("Operation aborted");
}

/**
 * Pi's `findExisting`: the first candidate `probe` answers for (undefined or an ENOENT rejection
 * mean absent), asked in order; with one candidate nothing is asked.
 */
export async function findExisting<T>(
  candidates: readonly Candidate[],
  probe: (absolutePath: string) => Promise<T | undefined>,
  signal: AbortSignal | undefined,
): Promise<Lookup<T>> {
  const written = candidates[0];
  if (written === undefined) throw new Error("no candidate path");
  if (candidates.length === 1) return { kind: "unchecked", candidate: written };
  for (const candidate of candidates) {
    throwIfAborted(signal);
    let answer: T | undefined;
    try {
      answer = await probe(candidate.absolutePath);
    } catch (error) {
      throwIfAborted(signal);
      if (!isAbsence(error)) return { kind: "failed", candidate, error };
    }
    throwIfAborted(signal);
    if (answer !== undefined) return { kind: "found", candidate, answer };
  }
  return { kind: "missing", candidate: written };
}

/** Pi's `lookupFailure`: the error for a check that failed for another reason than absence. */
export function lookupFailure(candidate: Candidate, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`Could not check ${candidate.absolutePath}: ${reason}`, { cause: error });
}
