import { SKILLS_EXTENSION_ID } from "@modelcontextprotocol/client/ext/skills";
import type { UpstreamEra } from "./upstream-types.js";
import { isObject } from "./upstream-wire.js";

/**
 * Skills over MCP (KOBE-1016, MS-A; spec docs/specs/mcp-skills.md §3, §7, §8): what the proxy
 * accepts of a connector's skill entries (`skills/list`, `skills/get`) before it passes them to
 * the server or reads any file they name. The server validates, pins and hashes them again
 * (MS-B); the proxy's job is to bound them and to refuse anything that would let a read leave the
 * skill (MS-9: only files in a listed skill's manifest are ever read).
 */

export { SKILLS_EXTENSION_ID };

/** MS-7: the extension's per-skill limits, and the larger `SKILL.md` Kaiju declines. */
export const SKILL_MAX_FILES = 512;
export const SKILL_MAX_BYTES = 16 * 1024 * 1024;
export const SKILL_MD_MAX_BYTES = 1024 * 1024;
/** Largest frontmatter (serialized) passed on per entry (§7). */
export const SKILL_FRONTMATTER_MAX_BYTES = 64 * 1024;
const URI_MAX = 2048;
const NAME_MAX = 128;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** `scheme://…`, printable ASCII only (no space, control character or NUL). */
const SKILL_URI = /^[a-z][a-z0-9+.-]*:\/\/[\x21-\x7e]+\/SKILL\.md$/;
const PRINTABLE = /^[\x21-\x7e]+$/;

export interface SkillFileRef {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

/** A skill entry as the proxy passes it on: only the keys Kaiju uses, unknown ones dropped. */
export interface SkillEntry {
  readonly uri: string;
  readonly frontmatter: Record<string, unknown>;
  readonly resources: readonly SkillFileRef[];
}

/**
 * Why an entry is not passed on: malformed (`invalid`), its directory is not its `name`
 * (`name_mismatch`), generated content without a manifest (`dynamic`, declined by Kaiju), or over
 * MS-7's limits (`too_many_files`, `too_large`, `skill_md_too_large`), so the server can tell
 * the Site admin why before anything is fetched.
 */
export type SkillEntryProblem =
  | "invalid"
  | "name_mismatch"
  | "frontmatter_too_large"
  | "dynamic"
  | "too_many_files"
  | "too_large"
  | "skill_md_too_large";

export type CheckedEntry =
  | { readonly ok: true; readonly entry: SkillEntry }
  | {
      readonly ok: false;
      readonly reason: SkillEntryProblem;
      readonly uri?: string;
      readonly name?: string;
    };

/** Whether the session's server declared the extension (and resources), modern era only. */
export function declaresSkills(era: UpstreamEra | undefined): boolean {
  if (era?.kind !== "modern") return false;
  const capabilities = era.discover.capabilities;
  if (!isObject(capabilities) || !isObject(capabilities.resources)) return false;
  const extensions = capabilities.extensions;
  return isObject(extensions) && isObject(extensions[SKILLS_EXTENSION_ID]);
}

/**
 * Whether `uri` is a file inside the skill whose `SKILL.md` is `skillUri`: the same scheme,
 * authority and directory, then relative segments only (none empty, `.` or `..`, also
 * percent-decoded; no `?`, `#` or backslash). A different scheme or host, or a `..` path, is not.
 */
export function inSkillDirectory(skillUri: string, uri: string): boolean {
  if (uri.length > URI_MAX || !PRINTABLE.test(uri)) return false;
  if (uri === skillUri) return true;
  const dir = skillUri.slice(0, -"SKILL.md".length);
  if (!uri.startsWith(dir)) return false;
  const rest = uri.slice(dir.length);
  if (rest === "" || /[?#\\]/.test(rest)) return false;
  return rest.split("/").every((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    return (
      segment !== "" &&
      decoded !== "" &&
      decoded !== "." &&
      decoded !== ".." &&
      !/[/\\]/.test(decoded)
    );
  });
}

function fileRef(raw: unknown, skillUri: string): SkillFileRef | undefined {
  if (!isObject(raw)) return undefined;
  const { uri, digest, size } = raw;
  if (typeof uri !== "string" || !inSkillDirectory(skillUri, uri)) return undefined;
  if (typeof digest !== "string" || !DIGEST.test(digest)) return undefined;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return undefined;
  return { uri, digest, size };
}

function manifestOf(
  raw: readonly unknown[],
  skillUri: string,
): readonly SkillFileRef[] | SkillEntryProblem {
  // Counted before anything else, so a huge manifest costs nothing more (MS-7).
  if (raw.length > SKILL_MAX_FILES) return "too_many_files";
  const files: SkillFileRef[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const item of raw) {
    const ref = fileRef(item, skillUri);
    if (ref === undefined || seen.has(ref.uri)) return "invalid";
    seen.add(ref.uri);
    files.push(ref);
    total += ref.size;
  }
  const skillMd = files.find((f) => f.uri === skillUri);
  if (skillMd === undefined) return "invalid";
  if (total > SKILL_MAX_BYTES) return "too_large";
  if (skillMd.size > SKILL_MD_MAX_BYTES) return "skill_md_too_large";
  return files;
}

/** The parent directory's last segment, which the extension requires to equal `name`. */
function directoryName(skillUri: string): string {
  const segments = skillUri.split("/");
  return segments.at(-2) ?? "";
}

/** One `skills/list` or `skills/get` entry, checked and reduced to the keys Kaiju uses. */
export function checkSkillEntry(raw: unknown): CheckedEntry {
  if (!isObject(raw)) return { ok: false, reason: "invalid" };
  const { uri, frontmatter, resources } = raw;
  if (typeof uri !== "string" || uri.length > URI_MAX || !SKILL_URI.test(uri)) {
    return { ok: false, reason: "invalid" };
  }
  if (!isObject(frontmatter)) return { ok: false, reason: "invalid", uri };
  const name = frontmatter.name;
  if (typeof name !== "string" || name === "" || name.length > NAME_MAX) {
    return { ok: false, reason: "invalid", uri };
  }
  const named = { uri, name };
  if (typeof frontmatter.description !== "string") {
    return { ok: false, reason: "invalid", ...named };
  }
  if (Buffer.byteLength(JSON.stringify(frontmatter)) > SKILL_FRONTMATTER_MAX_BYTES) {
    return { ok: false, reason: "frontmatter_too_large", ...named };
  }
  if (directoryName(uri) !== name) return { ok: false, reason: "name_mismatch", ...named };
  if (resources === "dynamic") return { ok: false, reason: "dynamic", ...named };
  if (!Array.isArray(resources)) return { ok: false, reason: "invalid", ...named };
  const manifest = manifestOf(resources, uri);
  if (typeof manifest === "string") return { ok: false, reason: manifest, ...named };
  return { ok: true, entry: { uri, frontmatter, resources: manifest } };
}
