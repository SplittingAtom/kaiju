import { z } from "zod";
import { registryMirrorBranchSchema, registryMirrorUrlSchema } from "./skill-registry-settings.js";
import { skillRepoTokenSchema, skillRepoUsernameSchema } from "./skill-repos.js";

/**
 * The catalog's optional one-way git mirror (KOBE-343, spec SK29, U36). Each approved catalog
 * version becomes a commit under `skills/<name>/` (the package layout, with Kaiju's
 * `provenance.json`) and an annotated tag `<name>/v<semver>`, and `catalog.json` at the root is
 * regenerated. Kaiju only appends: never a rewrite or a force-push, and it never reads the mirror
 * back as a source.
 */

/** A version's tag in the mirror. */
export const mirrorTagName = (name: string, semver: string): string => `${name}/v${semver}`;

const instant = z.iso.datetime({ offset: true });
const sha1 = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * `registry_versions.mirror`: one version's state against the configured remote (`url`). A new
 * remote URL makes every version pending again (the new remote gets the whole catalog).
 */
export const registryVersionMirrorSchema = z.strictObject({
  url: z.string().max(512),
  /**
   * `withdrawn`: on the site skill blocklist. Never pushed (again), and left out of `catalog.json`
   * from the next commit on; a commit or tag already pushed stays (Kaiju never rewrites history).
   */
  status: z.enum(["pushed", "failed", "withdrawn"]),
  /** The commit whose `skills/<name>/` tree is this version, and the tag object naming it. */
  commit: sha1.optional(),
  tag: z.string().max(200).optional(),
  /** The git tree of `skills/<name>/`: the package files, byte for byte. */
  tree: sha1.optional(),
  pushedAt: instant.optional(),
  /** Failed attempts since the last success (backoff). */
  attempts: z.number().int().min(0),
  lastError: z.string().max(500).optional(),
  lastAttemptAt: instant,
  nextAttemptAt: instant.optional(),
});
export type RegistryVersionMirror = z.infer<typeof registryVersionMirrorSchema>;

/** One version the mirror could not push yet (newest failures first). */
export interface SkillMirrorFailure {
  readonly registryVersionId: string;
  readonly name: string;
  readonly semver: string;
  readonly attempts: number;
  readonly lastError: string;
  readonly lastAttemptAt: string;
  readonly nextAttemptAt: string | null;
}

/** `token_unreadable`: the stored token can't be opened with this server's key. */
export const SKILL_MIRROR_MISSING = ["token", "token_unreadable", "egress_proxy"] as const;
export type SkillMirrorMissing = (typeof SKILL_MIRROR_MISSING)[number];

/**
 * `PUT /v1/site/skills/registry/mirror` (KOBE-1193): the Catalog's backup, set up in the console.
 * `token`: a new one, or null to remove the stored one. Another address drops the stored token.
 */
export const skillBackupUpdateSchema = z
  .strictObject({
    enabled: z.boolean(),
    url: registryMirrorUrlSchema,
    branch: registryMirrorBranchSchema.default("main"),
    token: skillRepoTokenSchema.nullable().optional(),
    tokenUsername: skillRepoUsernameSchema.optional(),
  })
  .refine((b) => b.tokenUsername === undefined || typeof b.token === "string", {
    message: "a user name goes with a token",
    path: ["tokenUsername"],
  });
export type SkillBackupUpdate = z.infer<typeof skillBackupUpdateSchema>;

/** `POST …/mirror/confirm-public`: the address the admin was warned about. */
export const confirmPublicBackupSchema = z.strictObject({ url: registryMirrorUrlSchema });

/** `GET /v1/site/skills/registry/mirror`: what the Site console shows. */
export interface SkillMirrorStatus {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly branch: string;
  /**
   * Whether this server can push at all: the egress proxy is configured and there is a token.
   * `missing` names what is not.
   */
  readonly ready: boolean;
  readonly missing: readonly SkillMirrorMissing[];
  /** Where the token comes from: this console (with a masked hint) or the chart's Secret. */
  readonly token:
    | { readonly from: "console"; readonly username: string; readonly hint: string }
    | { readonly from: "helm" }
    | null;
  /** Whether anyone can read the repository, as last seen; null: not known yet. */
  readonly public: boolean | null;
  /** It is public and nothing was pushed yet: a Site admin has to say that this is fine. */
  readonly confirmPublic: boolean;
  /** The remote's host is in the site egress ceiling (pushes go through the egress proxy). */
  readonly hostInCeiling: boolean | null;
  readonly pushed: number;
  /** Published versions on the site skill blocklist: not mirrored, not listed in catalog.json. */
  readonly withdrawn: number;
  readonly pending: number;
  readonly failed: number;
  readonly lastPushedAt: string | null;
  readonly failures: readonly SkillMirrorFailure[];
}
