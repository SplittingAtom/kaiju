import { SKILL_DRAFT_STARTS, skillSource } from "@kaiju/db";
import {
  catalogSkillEvalScorecardSchema,
  kaijuSkillManifestSchema,
  SKILL_ACCESS_MODES,
} from "@kaiju/protocol";
import { jsonSchemaOf, untyped } from "../../build.js";
import { bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

export /**
 * Request and response schemas of the Skills catalog area (KOBE-771): team and personal skills,
 * Workbench drafts, skill evals, the Site catalog as members see it, maintainers, Add for me and
 * Promote to Site. Bodies come from the zod schemas the routes validate with and the
 * `@kaiju/protocol` contracts; `untyped(...)` marks answers the routes build without a schema
 * (fields read from `skill-json.ts`, `skill-drafts/shared.ts` and the helpers they call).
 */

type JsonSchema = Record<string, unknown>;

export /** A JSON object stored as is (frontmatter, a draft's parent or import origin). */
const anyObject: JsonSchema = { type: "object" };

export /** A count, or "few" under the catalog's minimum-count rule (KOBE-339). */
const shown: JsonSchema = { anyOf: [int, oneOfStrings("few")] };

export const nameRef = obj({ id: uuid, name: str });

export const packageFile = obj({ path: str, size: int });

export const access = oneOfStrings(...SKILL_ACCESS_MODES);

export const manifestJson = jsonSchemaOf(kaijuSkillManifestSchema, "output");

export const catalogScorecard = jsonSchemaOf(catalogSkillEvalScorecardSchema, "output");

export // --- Skills (`routes/skill-json.ts`) ---

const skill = obj({
  id: uuid,
  scope: oneOfStrings("team", "personal"),
  slug: str,
  description: str,
  latestVersion: int,
  latestSemver: str,
  access: nullable(access),
  archivedAt: nullable(dateTime),
  ownerUserId: uuid,
  createdAt: dateTime,
  updatedAt: dateTime,
});

export const skillVersion = obj({
  version: int,
  seq: int,
  semver: str,
  changelog: nullable(str),
  packageHash: nullable(str),
  frontmatter: anyObject,
  source: oneOfStrings(...skillSource.enumValues),
  contentHash: str,
  sizeBytes: int,
  fileCount: int,
  uncompressedBytes: int,
  uploadedBy: uuid,
  uploadedAt: dateTime,
  /** A team version's review; null for a personal one. */
  review: nullable(obj({ status: str, flagged: bool })),
});

export const SkillWithVersion = untyped("SkillWithVersion", obj({ skill, version: skillVersion }));

export // --- Drafts (`routes/skill-drafts/shared.ts`) ---

const draft = obj({
  id: uuid,
  name: str,
  shared: bool,
  mine: bool,
  ownerUserId: uuid,
  startedFrom: oneOfStrings(...SKILL_DRAFT_STARTS),
  parentRef: nullable(anyObject),
  origin: nullable(anyObject),
  fromConversation: bool,
  coEdited: bool,
  rev: int,
  sizeBytes: int,
  fileCount: int,
  createdAt: dateTime,
  updatedAt: dateTime,
  updatedBy: uuid,
});

export const manifestModelAnswer = {
  manifest: manifestJson,
  /** The model alias that answered. */
  model: str,
  source: oneOfStrings("model", "seed"),
};

export const verdict = oneOfStrings("pass", "caution", "block");

export const formatQuery = {
  format: {
    type: "string",
    enum: ["portable", "portable_evals"],
    description: "`portable` (SKILL.md and its files) or `portable_evals` (with `evals/`).",
  },
};

export const ZIP_EXPORT =
  "A deterministic zip attachment; its SHA-256 is in the `X-Kaiju-Sha256` header (pin it on import).";
