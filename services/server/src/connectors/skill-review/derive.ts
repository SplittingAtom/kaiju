import { isKaijuSkillName } from "@kaiju/protocol";
import { parseDocument } from "yaml";
import { compareSemver, parseSemver } from "../../skills/semver.js";
import { SKILL_DESCRIPTION_MAX, SKILL_NAME } from "../../skills/skill-md.js";

/**
 * How an approved connector skill becomes a Kaiju skill (KOBE-1018, MS-C; spec mcp-skills §5.3,
 * §5.4, MS-6): its Kaiju name, its version number and the runtime `SKILL.md` the sandbox gets.
 * Pure. The approved bytes stay stored as fetched (the package); the runtime bundle is derived.
 */

/** Longest Kaiju skill name (`SKILL_NAME`). */
export const KAIJU_NAME_MAX = 64;

/** Lowercase letters and digits joined by single hyphens. */
export function slugOf(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const cut = (value: string, max: number) => value.slice(0, max).replace(/-+$/, "");

/**
 * The Kaiju name of a connector skill (MS-6): `<connector>-<skill>`, from the connector's name
 * (its tool-name segment, as a slug) and the skill's own name, cut to 64 characters. Never a
 * Kaiju-reserved name (`kaiju-*`, the built-ins and their names before the rename): those get an
 * `mcp-` prefix.
 */
export function kaijuNameBase(connectorName: string, skillName: string): string {
  const base = `${slugOf(connectorName) || "mcp"}-${slugOf(skillName) || "skill"}`;
  const reserved = base.startsWith("kaiju-") || isKaijuSkillName(base);
  const safe = reserved ? `mcp-${base}` : base;
  return cut(safe, KAIJU_NAME_MAX);
}

/** The base, then the base with `-2`, `-3`, …: a taken name is never reused silently (§5.3). */
export function* kaijuNameCandidates(base: string, max = 50): Generator<string> {
  yield base;
  for (let n = 2; n <= max; n += 1) {
    const suffix = `-${n}`;
    yield `${cut(base, KAIJU_NAME_MAX - suffix.length)}${suffix}`;
  }
}

/** "HubSpot · crm-report": how the UI shows a connector skill (MS-6). */
export const displayName = (connectorName: string, skillName: string) =>
  `${connectorName} · ${skillName}`;

/** The origin prefix of a runtime description (spec §5.4, host rule 4). */
export const originPrefix = (connectorName: string) =>
  `From the ${connectorName} connector (third-party): `;

/** The runtime description: the origin first, then the skill's own, within Kaiju's limit. */
export function runtimeDescription(connectorName: string, description: unknown): string {
  const own = typeof description === "string" ? description.trim() : "";
  const text = `${originPrefix(connectorName)}${own || "(no description)"}`;
  return text.length <= SKILL_DESCRIPTION_MAX
    ? text
    : `${text.slice(0, SKILL_DESCRIPTION_MAX - 1)}…`;
}

const FENCE = /^(\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * The runtime `SKILL.md`: the fetched file with `name` set to the Kaiju name and `description`
 * given the origin prefix; every other field and the body unchanged. Undefined when the file has
 * no frontmatter (the fetch already refused that).
 */
export function runtimeSkillMd(
  bytes: Uint8Array,
  kaijuName: string,
  connectorName: string,
): Uint8Array | undefined {
  if (!SKILL_NAME.test(kaijuName)) return undefined;
  const text = new TextDecoder().decode(bytes);
  const match = FENCE.exec(text);
  if (match?.[2] === undefined) return undefined;
  const doc = parseDocument(match[2], { schema: "core" });
  if (doc.errors.length > 0) return undefined;
  const description: unknown = doc.get("description");
  doc.set("name", kaijuName);
  doc.set("description", runtimeDescription(connectorName, description));
  const yaml = doc.toString({ lineWidth: 0 });
  const body = text.slice(match[0].length);
  return new TextEncoder().encode(`---\n${yaml}---\n${body}`);
}

/**
 * The version number of a new approval (§5.4): the frontmatter's `metadata.version` when it is
 * valid semver above the last one; else the next patch number (1.0.0 for the first).
 */
export function connectorSkillSemver(
  frontmatter: Record<string, unknown>,
  last: string | null,
): string {
  const metadata = frontmatter.metadata;
  const declared =
    typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).version
      : undefined;
  const own = typeof declared === "string" && parseSemver(declared) ? declared : null;
  if (last === null) return own ?? "1.0.0";
  if (own !== null && compareSemver(own, last) > 0) return own;
  const v = parseSemver(last);
  return v ? `${v.major}.${v.minor}.${v.patch + 1}` : "1.0.0";
}

/** The catalog summary (1..280 characters) from the skill's own description. */
export function catalogSummary(connectorName: string, description: unknown): string {
  const own = typeof description === "string" ? description.trim().replace(/\s+/g, " ") : "";
  const text = own || `A skill from the ${connectorName} connector.`;
  return text.length <= 280 ? text : `${text.slice(0, 279)}…`;
}
