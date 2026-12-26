import { createHash } from "node:crypto";
import {
  checkSkillEntry,
  declaresSkills,
  type SkillEntry,
  type SkillEntryProblem,
} from "./skills-entry.js";
import type { Next } from "./upstream-session.js";
import type { UpstreamEra, UpstreamFailure, UpstreamResult } from "./upstream-types.js";
import { isObject, UpstreamError } from "./upstream-wire.js";

/**
 * The proxy's skills client (KOBE-1016, MS-A; spec docs/specs/mcp-skills.md §7): server-mediated
 * only, inside an upstream session the server's internal routes start, modern era only (the
 * extension has no legacy form), and only when the upstream's `server/discover` declared the
 * extension. Sandboxes never reach any of it: `/v1/mcp` answers `skills/*` with "method not
 * found" (its `resources/*` are decided connector resources only, KOBE-1120).
 *
 * - {@link listSkills}: the probe's skills part (`skills: true`): every `skills/list` page up to
 *   {@link MAX_SKILL_PAGES} pages and {@link MAX_SKILLS_LISTED} entries (MS-7), each entry
 *   checked and reduced (skills-entry.ts). Never fails the tool probe.
 * - {@link readSkillFiles}: `skills/get` for one skill, then `resources/read` of the requested
 *   files, each of which must be in that entry's manifest; every file's size and SHA-256 are
 *   checked against the manifest before it is passed on, and nothing is passed on unless all are.
 *   The SDK sends each read's `Mcp-Name` header (the URI) on the modern era.
 */

/** Most `skills/list` pages one probe follows (§7). */
export const MAX_SKILL_PAGES = 20;
/** Most skills listed per connector (MS-7); past it the listing is cut and marked truncated. */
export const MAX_SKILLS_LISTED = 200;
/** Most refused entries reported per probe (the rest are dropped, also marked truncated). */
export const MAX_SKILLS_INVALID = 200;
/**
 * Most bytes of kept entries one probe passes on (serialized). 200 manifests of 512 long URIs
 * would be far more; past it the listing is cut and marked truncated.
 */
export const SKILLS_LISTING_MAX_BYTES = 16 * 1024 * 1024;
/**
 * Response cap for one skill file's `resources/read` (instead of the general cap): a 16 MiB file
 * (MS-7) as a base64 `blob` is 21.4 MiB before JSON.
 */
export const SKILL_READ_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface InvalidSkill {
  /** Position across every page walked. */
  readonly index: number;
  readonly reason: SkillEntryProblem | "duplicate";
  readonly uri?: string;
  readonly name?: string;
}

/** The skills part of a probe answer. */
export type SkillsPart =
  | {
      readonly skills: readonly SkillEntry[];
      readonly skills_invalid?: readonly InvalidSkill[];
      readonly skills_truncated?: true;
    }
  | { readonly skills_skipped: SkillsSkipped };

/**
 * Why a probe has no skills part: a legacy-era server (`legacy`) or one that did not declare the
 * extension (`not_declared`) has none; anything else is the failure that stopped the listing,
 * and the server leaves what it stored as it is.
 */
export type SkillsSkipped = "legacy" | "not_declared" | UpstreamFailure | "rpc_error";

function failureIn(err: unknown, signal: AbortSignal): UpstreamFailure | undefined {
  const cause = (err as { cause?: unknown }).cause;
  const known =
    err instanceof UpstreamError ? err : cause instanceof UpstreamError ? cause : undefined;
  if (known) return known.failure;
  return signal.aborted ? "timeout" : undefined;
}

class Listing {
  readonly skills: SkillEntry[] = [];
  readonly invalid: InvalidSkill[] = [];
  readonly seen = new Set<string>();
  truncated = false;
  bytes = 0;
  index = 0;

  add(raw: unknown): void {
    const index = this.index;
    this.index += 1;
    const checked = checkSkillEntry(raw);
    if (!checked.ok) {
      const { reason, uri, name } = checked;
      this.refuse({
        index,
        reason,
        ...(uri === undefined ? {} : { uri }),
        ...(name ? { name } : {}),
      });
      return;
    }
    const { entry } = checked;
    if (this.seen.has(entry.uri)) {
      this.refuse({ index, reason: "duplicate", uri: entry.uri });
      return;
    }
    const size = Buffer.byteLength(JSON.stringify(entry));
    if (this.skills.length >= MAX_SKILLS_LISTED || this.bytes + size > SKILLS_LISTING_MAX_BYTES) {
      this.truncated = true;
      return;
    }
    this.seen.add(entry.uri);
    this.bytes += size;
    this.skills.push(entry);
  }

  private refuse(invalid: InvalidSkill): void {
    if (this.invalid.length >= MAX_SKILLS_INVALID) this.truncated = true;
    else this.invalid.push(invalid);
  }

  full(): boolean {
    return this.skills.length >= MAX_SKILLS_LISTED;
  }

  part(): SkillsPart {
    return {
      skills: this.skills,
      ...(this.invalid.length === 0 ? {} : { skills_invalid: this.invalid }),
      ...(this.truncated ? { skills_truncated: true as const } : {}),
    };
  }
}

/** The probe's skills part, after `tools/list` in the same session. Never throws. */
export async function listSkills(
  next: Next,
  era: UpstreamEra | undefined,
  signal: AbortSignal,
): Promise<SkillsPart> {
  if (era?.kind !== "modern") return { skills_skipped: "legacy" };
  if (!declaresSkills(era)) return { skills_skipped: "not_declared" };
  const listing = new Listing();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MAX_SKILL_PAGES; page += 1) {
      const answer = await next("skills/list", cursor === undefined ? {} : { cursor });
      if (!answer.ok) return { skills_skipped: answer.failure };
      const entries = answer.result.skills;
      if (!Array.isArray(entries)) return { skills_skipped: "protocol_error" };
      for (const raw of entries) listing.add(raw);
      const nextCursor = answer.result.nextCursor;
      if (typeof nextCursor !== "string" || nextCursor === "") return listing.part();
      if (listing.full()) {
        listing.truncated = true;
        return listing.part();
      }
      cursor = nextCursor;
    }
    listing.truncated = true;
    return listing.part();
  } catch (err) {
    return { skills_skipped: failureIn(err, signal) ?? "unreachable" };
  }
}

/** One verified skill file as the server receives it (bytes as base64). */
export interface SkillFile {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
  readonly mimeType?: string;
  readonly base64: string;
}

/**
 * Why a skill-file read was refused: the server does not offer skills on this session
 * (`skills_not_supported`), `skills/get` does not know the URI (`skill_not_found`), its entry
 * is not one Kaiju reads (see {@link SkillEntryProblem}), a requested file is not in the manifest
 * (`file_not_in_manifest`, refused before any read), or a file read does not match its manifest
 * entry (`skill_size_mismatch`, `skill_digest_mismatch`, `skill_read_invalid`).
 */
export type SkillRefusal =
  | "skills_not_supported"
  | "skill_not_found"
  | `skill_${SkillEntryProblem}`
  | "skill_uri_mismatch"
  | "file_not_in_manifest"
  | "skill_size_mismatch"
  | "skill_digest_mismatch"
  | "skill_read_invalid";

export type SkillFilesOutcome =
  | { readonly ok: true; readonly skill: SkillEntry; readonly files: readonly SkillFile[] }
  | { readonly ok: false; readonly refusal: SkillRefusal; readonly uri?: string }
  | { readonly ok: false; readonly upstream: UpstreamResult & { ok: false } };

const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The read's content item for `uri` as bytes, or why not. */
function contentOf(
  result: Record<string, unknown>,
  uri: string,
): { bytes: Buffer; mimeType?: string } | undefined {
  const contents = result.contents;
  if (!Array.isArray(contents)) return undefined;
  const item: unknown = contents.find((c) => isObject(c) && c.uri === uri);
  if (!isObject(item)) return undefined;
  const mimeType =
    typeof item.mimeType === "string" && item.mimeType.length <= 256 ? item.mimeType : undefined;
  const withType = (bytes: Buffer) => (mimeType === undefined ? { bytes } : { bytes, mimeType });
  if (typeof item.text === "string") return withType(Buffer.from(item.text, "utf8"));
  if (typeof item.blob === "string" && item.blob.length % 4 === 0 && BASE64.test(item.blob)) {
    return withType(Buffer.from(item.blob, "base64"));
  }
  return undefined;
}

/**
 * Reads the requested files of one skill (see the module comment). `era`: the session's, as
 * reported before `run` starts.
 */
export async function readSkillFiles(
  next: Next,
  era: UpstreamEra | undefined,
  skillUri: string,
  files: readonly string[],
): Promise<SkillFilesOutcome> {
  if (!declaresSkills(era)) return { ok: false, refusal: "skills_not_supported" };
  const got = await next("skills/get", { uri: skillUri });
  if (!got.ok) {
    if (got.failure === "rpc_error" && got.code === INVALID_PARAMS) {
      return { ok: false, refusal: "skill_not_found" };
    }
    if (got.failure === "rpc_error" && got.code === METHOD_NOT_FOUND) {
      return { ok: false, refusal: "skills_not_supported" };
    }
    return { ok: false, upstream: got };
  }
  const checked = checkSkillEntry(got.result.skill);
  if (!checked.ok) return { ok: false, refusal: `skill_${checked.reason}` };
  const skill = checked.entry;
  if (skill.uri !== skillUri) return { ok: false, refusal: "skill_uri_mismatch" };
  const manifest = new Map(skill.resources.map((r) => [r.uri, r]));
  const wanted = [...new Set(files)];
  // Every requested file is checked against the manifest before anything is read (§8).
  const unlisted = wanted.find((uri) => !manifest.has(uri));
  if (unlisted !== undefined) return { ok: false, refusal: "file_not_in_manifest", uri: unlisted };
  const read: SkillFile[] = [];
  for (const uri of wanted) {
    const ref = manifest.get(uri);
    if (ref === undefined) return { ok: false, refusal: "file_not_in_manifest", uri };
    const answer = await next("resources/read", { uri });
    if (!answer.ok) return { ok: false, upstream: answer };
    const content = contentOf(answer.result, uri);
    if (content === undefined) return { ok: false, refusal: "skill_read_invalid", uri };
    if (content.bytes.byteLength !== ref.size) {
      return { ok: false, refusal: "skill_size_mismatch", uri };
    }
    if (sha256(content.bytes) !== ref.digest) {
      return { ok: false, refusal: "skill_digest_mismatch", uri };
    }
    read.push({
      uri,
      digest: ref.digest,
      size: ref.size,
      ...(content.mimeType === undefined ? {} : { mimeType: content.mimeType }),
      base64: content.bytes.toString("base64"),
    });
  }
  return { ok: true, skill, files: read };
}
