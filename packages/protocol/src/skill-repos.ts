import { z } from "zod";
import { importPathSchema, importUrlSchema } from "./skill-import.js";

/**
 * Skills Repos (KOBE-1188): git repositories a Site gets skills from. One is built in, the Site
 * Skills Repo holding Kaiju's own skills; a topic tag can have one too. Kaiju reads each once a day
 * and on Check now, at an exact commit, and records what every skill in it means for this Site.
 * A check changes no skill: bringing one in is a Site admin's act. `@kaiju/db`
 * (schema/skill-repos.ts) mirrors these lists; a server test keeps them equal.
 */

/** Where every install's Site Skills Repo points until a Site admin changes it. */
export const SITE_SKILLS_REPO_URL = "https://github.com/SplittingAtom/KaijuSiteSkills.git";
/** The folder of the repository layout Kaiju and the Catalog mirror share: `skills/<name>/`. */
export const SKILL_REPO_FOLDER = "skills";

export const SKILL_REPO_KINDS = ["site", "topic"] as const;
export type SkillRepoKind = (typeof SKILL_REPO_KINDS)[number];

/**
 * A topic tag's repository has one direction (KOBE-1191): `get`, the repository decides which
 * skills have the tag; `back_up`, the tag is set by hand and Kaiju pushes its skills (KOBE-1197).
 */
export const SKILL_REPO_DIRECTIONS = ["get", "back_up"] as const;
export type SkillRepoDirection = (typeof SKILL_REPO_DIRECTIONS)[number];

/** What a skill in the repository is to this Site. */
export const SKILL_REPO_ENTRY_STATES = [
  /** The Catalog has no such skill. */
  "new",
  /** The repository has a higher version than the Catalog's. */
  "newer",
  /** The Catalog already has these files. */
  "unchanged",
  /** Another skill has the name. */
  "conflicting",
  /** Kaiju refuses it: a package rule, the scanner, or a version that did not rise. */
  "invalid",
  /** It needs a higher skill level than this Kaiju has. */
  "held_back",
  /** It came from here and the repository no longer has it. */
  "gone",
  /** Topic repositories only: a Site admin rejected this version or a higher one (KOBE-1192). */
  "rejected",
] as const;
export type SkillRepoEntryState = (typeof SKILL_REPO_ENTRY_STATES)[number];

/** Why an entry is conflicting, invalid or held back. */
export const SKILL_REPO_PROBLEMS = [
  "name_taken",
  "package_rules",
  "scan_block",
  "version_reused",
  "version_not_newer",
  "needs_skill_level",
] as const;
export type SkillRepoProblem = (typeof SKILL_REPO_PROBLEMS)[number];

/** Why a check could not read the repository. */
export const SKILL_REPO_ERRORS = [
  "host_not_allowed",
  "token_unreadable",
  "sign_in_refused",
  "branch_not_found",
  "folder_not_found",
  "no_skills",
  "too_large",
  "timed_out",
  "fetch_failed",
  /** `back_up`: Kaiju could not push to it. */
  "push_failed",
] as const;
export type SkillRepoError = (typeof SKILL_REPO_ERRORS)[number];

/** A branch name git accepts, without the forms that mean something else to git. */
export const skillRepoBranchSchema = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/, "a branch name such as main")
  .refine((b) => !/\.\.|\/\/|\/\.|\.lock$|[/.]$/.test(b), "a branch name such as main");

/** The folder holding one directory per skill; empty: the repository's root. */
export const skillRepoFolderSchema = z.union([z.literal(""), importPathSchema]);

/** A token for a private repository: write-only, no API returns it. */
export const skillRepoTokenSchema = z
  .string()
  .min(8)
  .max(4096)
  .regex(/^[!-9;-~]+$/, "a token without spaces or colons");

/** The user name sent with the token (GitHub takes any; some hosts want their own). */
export const skillRepoUsernameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._@+-]{1,100}$/, "a plain user name");

/** `PATCH /v1/site/skill-repos/{id}`: at least one field. A new address drops the old token. */
export const skillRepoUpdateSchema = z
  .strictObject({
    url: importUrlSchema.optional(),
    branch: skillRepoBranchSchema.optional(),
    folder: skillRepoFolderSchema.optional(),
    enabled: z.boolean().optional(),
    /** Topic tags only. `get` decides nothing until it is confirmed (`…/activate`). */
    direction: z.enum(SKILL_REPO_DIRECTIONS).optional(),
    /** null removes it. */
    token: skillRepoTokenSchema.nullable().optional(),
    tokenUsername: skillRepoUsernameSchema.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, "send at least one field")
  .refine((b) => b.tokenUsername === undefined || typeof b.token === "string", {
    message: "a user name goes with a token",
    path: ["tokenUsername"],
  });
export type SkillRepoUpdate = z.infer<typeof skillRepoUpdateSchema>;

/** `POST /v1/site/skill-repos`: a topic tag's repository. It decides nothing until activated. */
export const addTopicRepoSchema = z
  .strictObject({
    tagId: z.uuid(),
    direction: z.enum(SKILL_REPO_DIRECTIONS),
    url: importUrlSchema,
    branch: skillRepoBranchSchema.default("main"),
    folder: skillRepoFolderSchema.default(SKILL_REPO_FOLDER),
    token: skillRepoTokenSchema.optional(),
    tokenUsername: skillRepoUsernameSchema.optional(),
  })
  .refine((b) => b.tokenUsername === undefined || b.token !== undefined, {
    message: "a user name goes with a token",
    path: ["tokenUsername"],
  })
  .refine((b) => b.direction === "get" || b.folder === SKILL_REPO_FOLDER, {
    message: `a backup is always in ${SKILL_REPO_FOLDER}/`,
    path: ["folder"],
  });
export type AddTopicRepo = z.infer<typeof addTopicRepoSchema>;

/** `POST /v1/site/skill-repos/{id}/activate`: what the admin saw, from `…/tag-changes`. */
export const activateTopicRepoSchema = z.strictObject({
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  lose: z.array(z.uuid()).max(5_000),
});

interface NamedSkill {
  readonly id: string;
  readonly name: string;
}

/** What the tag's skills become once its repository decides them. */
export interface TopicRepoChanges {
  /** The commit this was read at; null: not read yet, or the last check failed. */
  readonly commit: string | null;
  /** Have the tag and are in the repository: they follow it from now on. */
  readonly keep: readonly NamedSkill[];
  /** Came from the repository before and get the tag back. */
  readonly gain: readonly NamedSkill[];
  /** Are not in the repository: they lose the tag and stay in the Catalog. */
  readonly lose: readonly NamedSkill[];
}

/** `POST /v1/site/skill-repos/{id}/update`: the skills to bring in, each with the package shown. */
export const updateFromRepoSchema = z.strictObject({
  skills: z
    .array(z.strictObject({ id: z.uuid(), packageHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    .min(1)
    .max(200)
    .refine((s) => new Set(s.map((x) => x.id)).size === s.length, "a skill twice"),
});

/**
 * `POST …/{id}/skills/{skill}/approve` and `/reject` (KOBE-1192): the package and the commit the
 * admin was shown. Another commit needs another look, also when this skill is the same there.
 */
export const reviewRepoSkillSchema = z.strictObject({
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  packageHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ReviewRepoSkill = z.infer<typeof reviewRepoSkillSchema>;

/** One thing the scanner flagged in an offered package. */
export interface RepoSkillFinding {
  readonly severity: string;
  readonly category: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
}

export const SKILL_REPO_UPDATE_OUTCOMES = [
  "updated",
  "already_there",
  /** The entry no longer offers the package the admin was shown. */
  "changed",
  "edited_here",
  "name_taken",
  "blocked",
  "blocklisted",
  "refused",
  "failed",
] as const;
export type SkillRepoUpdateOutcome = (typeof SKILL_REPO_UPDATE_OUTCOMES)[number];

export interface SkillRepoUpdateResult {
  readonly id: string;
  readonly name: string | null;
  readonly semver: string | null;
  readonly outcome: SkillRepoUpdateOutcome;
  readonly message: string;
}

export interface SkillRepoEntryView {
  readonly id: string;
  /** The skill's directory name in the repository (repository text: show as plain text). */
  readonly name: string;
  readonly state: SkillRepoEntryState;
  readonly problem: { readonly code: SkillRepoProblem; readonly message: string } | null;
  /** The version in the repository; null when its package could not be read, or it is gone. */
  readonly semver: string | null;
  /** The Catalog's newest approved version of this skill, when it came from this repository. */
  readonly installedSemver: string | null;
  /** A Site admin edited the Catalog's copy (KOBE-495): it stays as edited. */
  readonly editedHere: boolean;
  /** The Catalog skill it is (Kaiju's own, or one that came from here); null when there is none. */
  readonly catalogSkillId: string | null;
  readonly summary: string | null;
  readonly changelog: string | null;
  readonly verdict: "pass" | "caution" | "block" | null;
  readonly packageHash: string | null;
}

/** How the backup of a topic tag to its repository is doing (KOBE-1197). */
export interface TopicBackupView {
  readonly pushed: number;
  /** Versions to push and skills to remove. */
  readonly pending: number;
  readonly failures: readonly {
    readonly registryVersionId: string;
    readonly name: string;
    readonly semver: string;
    readonly attempts: number;
    readonly lastError: string;
    readonly nextAttemptAt: string | null;
  }[];
  readonly lastPushedAt: string | null;
  /** Anyone can read the repository; null: not known yet. */
  readonly public: boolean | null;
  /** Nothing is pushed until a Site admin confirms the public repository. */
  readonly confirmPublic: boolean;
}

/** `POST /v1/site/skill-repos/{id}/confirm-public`: the address the admin saw. */
export const confirmPublicRepoSchema = z.strictObject({ url: importUrlSchema });

export interface SkillRepoView {
  readonly id: string;
  readonly kind: SkillRepoKind;
  /** The topic tag it belongs to; null for the Site Skills Repo. */
  readonly tag: { readonly id: string; readonly name: string } | null;
  /** Topic tags only. */
  readonly direction: SkillRepoDirection | null;
  /** Whether the repository decides which skills have the tag (confirmed by a Site admin). */
  readonly active: boolean;
  readonly url: string;
  readonly branch: string;
  readonly folder: string;
  readonly enabled: boolean;
  /** Whether a token is stored, with its masked hint; never the token. */
  readonly token: { readonly username: string; readonly hint: string } | null;
  /** The address's host; `inCeiling` false: a Site admin must add it to the egress ceiling. */
  readonly host: { readonly name: string; readonly inCeiling: boolean };
  /** A check is asked for and not finished. */
  readonly checking: boolean;
  readonly lastCheckedAt: string | null;
  /** The commit the skills below were read at. */
  readonly commit: string | null;
  readonly error: { readonly code: SkillRepoError; readonly message: string } | null;
  readonly skills: readonly SkillRepoEntryView[];
  /** The direction `back_up` only. */
  readonly backup: TopicBackupView | null;
}

export interface SkillRepoList {
  /** False: this server has no egress proxy or object storage, so it can't check. */
  readonly available: boolean;
  readonly repos: readonly SkillRepoView[];
}
