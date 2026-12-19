import { createHash } from "node:crypto";
import {
  checkConnectorSkill,
  type ConnectorSkillFile,
  type ConnectorSkillPin,
  type ConnectorSkillReviewFile,
} from "@kaiju/db";
import { canonicalJson, checkPackagePaths } from "@kaiju/protocol";
import { parse as parseYaml } from "yaml";
import type { FetchedSkillFile } from "../probe.js";

/**
 * What a connector skill's review fetch must satisfy before anything is stored (KOBE-1018, MS-C;
 * spec docs/specs/mcp-skills.md §3 host rules 1 and 3.8, §5.6 extra checks). Pure: the review
 * (review.ts) fetches through mcp-proxy, then checks here that
 *
 * - the live entry `skills/get` answered still has the reviewed manifest hash (else the skill
 *   changed since the listing: Re-probe, then review the new version);
 * - exactly the manifest's files came back, each with the listed size and a SHA-256 Kaiju
 *   recomputes over the bytes (the proxy checked them too);
 * - every path (relative to the skill's directory, percent-decoded, NFC) is a valid package path
 *   (no `..`, no absolute, no reserved names), with no archive among them;
 * - each file is UTF-8 text or a binary of an allowed kind;
 * - the fetched `SKILL.md` frontmatter equals the listed one, field by field (rule 1; the MS-A
 *   follow-up: name and description included).
 */

export type FetchProblem =
  | "skill_changed"
  | "file_missing"
  | "file_unexpected"
  | "size_mismatch"
  | "digest_mismatch"
  | "invalid_path"
  | "archive_not_allowed"
  | "binary_not_allowed"
  | "frontmatter_mismatch";

export interface FetchFailure {
  readonly ok: false;
  readonly problem: FetchProblem;
  readonly message: string;
}

export interface VerifiedFile extends ConnectorSkillReviewFile {
  readonly bytes: Uint8Array;
}

export type Verified =
  { readonly ok: true; readonly files: readonly VerifiedFile[] } | FetchFailure;

/** Archives are never part of a skill (spec §5.6; Claude refuses `.zip` too). */
const ARCHIVE =
  /\.(zip|jar|war|ear|whl|egg|tar|tgz|tbz2?|txz|gz|bz2|xz|zst|7z|rar|cab|apk|dmg|iso)$/i;
/** Binaries a skill may ship: images, PDFs and fonts; anything else must be UTF-8 text. */
const BINARY_OK = /\.(png|jpe?g|gif|webp|ico|bmp|pdf|woff2?|ttf|otf)$/i;

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const fail = (problem: FetchProblem, message: string): FetchFailure => ({
  ok: false,
  problem,
  message,
});

/** A file's package path: its URI relative to the skill's directory, decoded, NFC. */
export function packagePath(skillUri: string, uri: string): string | undefined {
  const dir = skillUri.slice(0, -"SKILL.md".length);
  if (!uri.startsWith(dir)) return undefined;
  try {
    return uri
      .slice(dir.length)
      .split("/")
      .map((s) => decodeURIComponent(s))
      .join("/")
      .normalize("NFC");
  } catch {
    return undefined;
  }
}

export function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** The YAML frontmatter of a `SKILL.md` as plain JSON, or undefined when it has none. */
export function frontmatterOf(bytes: Uint8Array): Record<string, unknown> | undefined {
  if (!isUtf8(bytes)) return undefined;
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
  const match = FENCE.exec(text);
  if (!match?.[1]) return undefined;
  try {
    const data: unknown = parseYaml(match[1], { schema: "core", maxAliasCount: 10 });
    if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
    return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The frontmatter fields whose values differ (or exist on one side only), sorted. */
export function frontmatterDifferences(
  listed: Record<string, unknown>,
  fetched: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(listed), ...Object.keys(fetched)]);
  return [...keys]
    .filter((k) => {
      if (!(k in listed) || !(k in fetched)) return true;
      return canonicalJson(listed[k]) !== canonicalJson(fetched[k]);
    })
    .sort();
}

const list = (names: readonly string[]) =>
  names.length <= 3
    ? names.join(", ")
    : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

function checkFile(
  pin: ConnectorSkillPin,
  listed: ConnectorSkillFile,
  got: FetchedSkillFile,
): VerifiedFile | FetchFailure {
  if (got.bytes.length !== listed.size || got.size !== listed.size) {
    return fail("size_mismatch", `${listed.uri} does not have the listed size.`);
  }
  const sha256 = sha256Hex(got.bytes);
  if (`sha256:${sha256}` !== listed.digest || got.digest !== listed.digest) {
    return fail("digest_mismatch", `${listed.uri} does not match its listed SHA-256.`);
  }
  const path = packagePath(pin.uri, listed.uri);
  if (path === undefined) return fail("invalid_path", `${listed.uri} is not under the skill.`);
  if (ARCHIVE.test(path)) {
    return fail("archive_not_allowed", `${path} is an archive: skills may not ship archives.`);
  }
  const text = isUtf8(got.bytes);
  if (!text && !BINARY_OK.test(path)) {
    return fail("binary_not_allowed", `${path} is neither UTF-8 text nor an image, PDF or font.`);
  }
  return {
    path,
    uri: listed.uri,
    sha256,
    size: listed.size,
    text,
    ...(got.mimeType === undefined ? {} : { mimeType: got.mimeType.slice(0, 255) }),
    bytes: got.bytes,
  };
}

/** Checks a fetch of `pin`'s files against the pin (see the module comment). */
export function verifyFetched(
  pin: ConnectorSkillPin,
  live: unknown,
  fetched: readonly FetchedSkillFile[],
): Verified {
  const checked = checkConnectorSkill(live);
  if (!checked.ok || checked.pin.manifestHash !== pin.manifestHash) {
    return fail(
      "skill_changed",
      "The connector changed this skill since it was listed. Re-probe the connector, then review the new version.",
    );
  }
  const byUri = new Map(fetched.map((f) => [f.uri, f]));
  if (byUri.size !== fetched.length || fetched.length > pin.manifest.length) {
    return fail("file_unexpected", "The connector sent files the skill does not list.");
  }
  const files: VerifiedFile[] = [];
  for (const listed of pin.manifest) {
    const got = byUri.get(listed.uri);
    if (got === undefined) return fail("file_missing", `${listed.uri} was not sent.`);
    const file = checkFile(pin, listed, got);
    if (!("bytes" in file)) return file;
    files.push(file);
  }
  const problems = checkPackagePaths(files.map((f) => f.path));
  if (problems.length > 0) {
    const first = problems[0];
    return fail(
      "invalid_path",
      `${first?.path ?? "A file"} is not a valid skill package path (${first?.problem ?? "invalid"}).`,
    );
  }
  const skillMd = files.find((f) => f.path === "SKILL.md");
  const fm = skillMd === undefined ? undefined : frontmatterOf(skillMd.bytes);
  const differ =
    fm === undefined ? ["(no frontmatter)"] : frontmatterDifferences(pin.frontmatter, fm);
  if (differ.length > 0) {
    return fail(
      "frontmatter_mismatch",
      `SKILL.md's frontmatter differs from the connector's listing (${list(differ)}).`,
    );
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { ok: true, files };
}
