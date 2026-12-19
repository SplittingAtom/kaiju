import { createHash } from "node:crypto";
import { canonicalJson } from "@kaiju/protocol";
import { z } from "zod";

/**
 * Skills over MCP (KOBE-1017, MS-B; spec docs/specs/mcp-skills.md §5.4, §5.5): what Kaiju pins of
 * a connector's `skills/list` entries in `connector_skills`. The proxy (KOBE-1016) already bounds
 * and checks every entry; the server checks them again here before anything is stored, and hashes
 * them itself. No file bytes: those are fetched only when a Site admin opens the review (MS-4).
 */

/** MS-7: the extension's per-skill limits (as the proxy's skills-entry.ts). */
export const CONNECTOR_SKILL_MAX_FILES = 512;
export const CONNECTOR_SKILL_MAX_BYTES = 16 * 1024 * 1024;
export const CONNECTOR_SKILL_MD_MAX_BYTES = 1024 * 1024;
/** Largest frontmatter (serialized) Kaiju keeps per skill (§7). */
export const CONNECTOR_SKILL_FRONTMATTER_MAX_BYTES = 64 * 1024;
/** MS-7: most skills listed per connector. */
export const CONNECTOR_SKILLS_MAX = 200;
export const CONNECTOR_SKILL_URI_MAX = 2048;
/** Most names per list in a `mcp.connector.drift` event's `skills` field. */
export const CONNECTORS_SKILLS_MAX_EVENT = CONNECTOR_SKILLS_MAX;
export const CONNECTOR_SKILL_NAME_MAX = 128;

/** `scheme://…/SKILL.md`, printable ASCII only (Postgres and JS agree). */
export const CONNECTOR_SKILL_URI_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[\x21-\x7e]+\/SKILL\.md$/;
const PRINTABLE = /^[\x21-\x7e]+$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/**
 * A connector skill's state (§5.5, §9): `proposed` listed and never approved (not in the Catalog);
 * `approved` its pin is an approved Catalog version; `drifted` approved, but the live entry
 * differs (`proposed` holds it; the approved version keeps serving, MS-3); `declined` Kaiju
 * cannot pin it (dynamic, too large, malformed; `declined_reason`); `rejected` a Site admin
 * rejected this manifest (MS-C); `gone` the server confirmed with `skills/get` it no longer has it.
 */
export const CONNECTOR_SKILL_STATES = [
  "proposed",
  "approved",
  "drifted",
  "declined",
  "rejected",
  "gone",
] as const;
export type ConnectorSkillState = (typeof CONNECTOR_SKILL_STATES)[number];

/** Why Kaiju declines a listed skill before any fetch (the proxy's reasons, MS-7). */
export const CONNECTOR_SKILL_DECLINE_REASONS = [
  "invalid",
  "name_mismatch",
  "frontmatter_too_large",
  "dynamic",
  "too_many_files",
  "too_large",
  "skill_md_too_large",
] as const;
export type ConnectorSkillDeclineReason = (typeof CONNECTOR_SKILL_DECLINE_REASONS)[number];

export interface ConnectorSkillFile {
  readonly uri: string;
  /** `sha256:<hex>` as the server lists it. */
  readonly digest: string;
  readonly size: number;
}

/** One pinnable skill as listed: the pin of §5.4 and Kaiju's hash over it. */
export interface ConnectorSkillPin {
  readonly uri: string;
  /** The skill's own `name` (frontmatter). */
  readonly name: string;
  readonly frontmatter: Record<string, unknown>;
  /** Sorted by `uri`. */
  readonly manifest: readonly ConnectorSkillFile[];
  /** SHA-256 (hex) of the canonical JSON of `{uri, frontmatter, resources}`. */
  readonly manifestHash: string;
}

export const connectorSkillFileSchema = z.strictObject({
  uri: z.string().max(CONNECTOR_SKILL_URI_MAX).regex(PRINTABLE),
  digest: z.string().regex(DIGEST),
  size: z.number().int().nonnegative().max(CONNECTOR_SKILL_MAX_BYTES),
});

const entrySchema = z.object({
  uri: z.string().max(CONNECTOR_SKILL_URI_MAX).regex(CONNECTOR_SKILL_URI_PATTERN),
  frontmatter: z.record(z.string(), z.unknown()),
  resources: z.array(z.unknown()),
});

/** The skill's directory name: the path segment before `/SKILL.md`. */
export function skillDirectoryName(uri: string): string {
  const parts = uri.split("/");
  return parts.at(-2) ?? "";
}

/** Whether `uri` is the `SKILL.md` or a plain relative path under its directory (as the proxy). */
function inSkillDirectory(skillUri: string, uri: string): boolean {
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
    return segment !== "" && decoded !== "." && decoded !== ".." && !/[/\\]/.test(decoded);
  });
}

/** SHA-256 (hex) of the canonical JSON of the pinned fields (§5.4). */
export function connectorSkillManifestHash(
  uri: string,
  frontmatter: Record<string, unknown>,
  manifest: readonly ConnectorSkillFile[],
): string {
  const resources = [...manifest].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
  return createHash("sha256")
    .update(canonicalJson({ uri, frontmatter, resources }), "utf8")
    .digest("hex");
}

export type CheckedConnectorSkill =
  | { readonly ok: true; readonly pin: ConnectorSkillPin }
  | {
      readonly ok: false;
      readonly reason: ConnectorSkillDeclineReason;
      readonly uri?: string;
      readonly name?: string;
    };

/** Checks one entry the proxy passed on and builds its pin, or says why Kaiju declines it. */
export function checkConnectorSkill(raw: unknown): CheckedConnectorSkill {
  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) {
    const uri = (raw as { uri?: unknown } | null)?.uri;
    return typeof uri === "string" && CONNECTOR_SKILL_URI_PATTERN.test(uri) && uri.length <= 2048
      ? { ok: false, reason: "invalid", uri }
      : { ok: false, reason: "invalid" };
  }
  const { uri, frontmatter, resources } = parsed.data;
  const name = frontmatter.name;
  if (typeof name !== "string" || name.length === 0 || name.length > CONNECTOR_SKILL_NAME_MAX) {
    return { ok: false, reason: "invalid", uri };
  }
  const declined = (reason: ConnectorSkillDeclineReason): CheckedConnectorSkill => ({
    ok: false,
    reason,
    uri,
    name,
  });
  if (skillDirectoryName(uri) !== name) return declined("name_mismatch");
  if (
    Buffer.byteLength(canonicalJson(frontmatter), "utf8") > CONNECTOR_SKILL_FRONTMATTER_MAX_BYTES
  ) {
    return declined("frontmatter_too_large");
  }
  if (resources.length > CONNECTOR_SKILL_MAX_FILES) return declined("too_many_files");
  const files: ConnectorSkillFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const r of resources) {
    const file = connectorSkillFileSchema.safeParse(r);
    if (!file.success || seen.has(file.data.uri) || !inSkillDirectory(uri, file.data.uri)) {
      return declined("invalid");
    }
    seen.add(file.data.uri);
    total += file.data.size;
    files.push(file.data);
  }
  const skillMd = files.find((f) => f.uri === uri);
  if (skillMd === undefined) return declined("invalid");
  if (skillMd.size > CONNECTOR_SKILL_MD_MAX_BYTES) return declined("skill_md_too_large");
  if (total > CONNECTOR_SKILL_MAX_BYTES) return declined("too_large");
  const manifest = files.sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
  return {
    ok: true,
    pin: {
      uri,
      name,
      frontmatter,
      manifest,
      manifestHash: connectorSkillManifestHash(uri, frontmatter, manifest),
    },
  };
}

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * A drifted skill's live entry awaiting review (stored in `proposed`): the live pin, or why the
 * live entry cannot be pinned.
 */
export const proposedConnectorSkillSchema = z.union([
  z.strictObject({
    name: z.string().min(1).max(CONNECTOR_SKILL_NAME_MAX),
    frontmatter: z.record(z.string(), z.unknown()),
    manifest: z.array(connectorSkillFileSchema).max(CONNECTOR_SKILL_MAX_FILES),
    manifest_hash: hex64,
  }),
  z.strictObject({ declined: z.enum(CONNECTOR_SKILL_DECLINE_REASONS) }),
]);
export type ProposedConnectorSkill = z.infer<typeof proposedConnectorSkillSchema>;

export function parseProposedConnectorSkill(value: unknown): ProposedConnectorSkill | undefined {
  const parsed = proposedConnectorSkillSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The `proposed` value of a live pin. */
export const proposedFromPin = (pin: ConnectorSkillPin): ProposedConnectorSkill => ({
  name: pin.name,
  frontmatter: pin.frontmatter,
  manifest: [...pin.manifest],
  manifest_hash: pin.manifestHash,
});

/**
 * One file a review fetched (KOBE-1018, MS-C): its package path (relative to the skill's
 * directory), the listed URI, the SHA-256 (hex) Kaiju computed over the bytes (equal to the
 * listed digest), the size, and whether the bytes are UTF-8 text (shown escaped) or a binary.
 */
export interface ConnectorSkillReviewFile {
  readonly path: string;
  readonly uri: string;
  readonly sha256: string;
  readonly size: number;
  readonly text: boolean;
  readonly mimeType?: string | undefined;
}

export const connectorSkillReviewFileSchema = z.strictObject({
  path: z.string().min(1).max(240),
  uri: z.string().max(CONNECTOR_SKILL_URI_MAX),
  sha256: hex64,
  size: z.number().int().nonnegative().max(CONNECTOR_SKILL_MAX_BYTES),
  text: z.boolean(),
  mimeType: z.string().max(255).optional(),
});
