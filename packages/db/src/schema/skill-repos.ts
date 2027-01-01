import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { CONNECTOR_GRANT_HINT_MAX, CONNECTOR_GRANT_SEALED_MAX } from "./connector-grants.js";
import { registrySkills, registryTags, registryVersions, scanVerdict } from "./registry.js";

/** The closed sets mirror `@kaiju/protocol` skill-repos.ts (a server test keeps them equal). */
export const SKILL_REPO_KINDS = ["site", "topic"] as const;
export const SKILL_REPO_DIRECTIONS = ["get", "back_up"] as const;
export const SKILL_REPO_ENTRY_STATES = [
  "new",
  "newer",
  "unchanged",
  "conflicting",
  "invalid",
  "held_back",
  "gone",
  "rejected",
] as const;
export const SKILL_REPO_PROBLEMS = [
  "name_taken",
  "package_rules",
  "scan_block",
  "version_reused",
  "version_not_newer",
  "needs_skill_level",
] as const;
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
  "push_failed",
] as const;
/** Longest message and repository text kept (repository text is cut, never trusted). */
export const SKILL_REPO_TEXT_MAX = 500;
export const SKILL_REPO_NAME_MAX = 100;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const ts = () => timestamp({ withTimezone: true });
const COMMIT = "^([0-9a-f]{40}|[0-9a-f]{64})$";
const textMax = sql.raw(String(SKILL_REPO_TEXT_MAX));

/**
 * Site-wide (†): a git repository this Site gets skills from (KOBE-1188). One row is built in, the
 * Site Skills Repo (made by the migration, never added or removed); a topic tag may have one. The
 * token is KOBE-107 envelope text bound to the row and its address, so another address never gets
 * it; no API returns it. `revision` rises with every change, so a check that read the old address
 * writes nothing. No team data, no person but the Site admin who last changed it.
 */
export const skillRepos = pgTable(
  "skill_repos",
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: text().$type<(typeof SKILL_REPO_KINDS)[number]>().notNull(),
    tagId: uuid().references(() => registryTags.id),
    /** A topic tag's only (KOBE-1191): the tag's skills come from it, or are backed up to it. */
    direction: text().$type<(typeof SKILL_REPO_DIRECTIONS)[number]>(),
    /**
     * `get` only: since when the repository decides which skills have the tag. Null until a Site
     * admin saw what that changes and confirmed, and again after the address changed.
     */
    activeAt: ts(),
    url: text().notNull(),
    branch: text().notNull().default("main"),
    /** The folder holding one directory per skill; empty: the root. */
    folder: text().notNull().default("skills"),
    enabled: boolean().notNull().default(true),
    tokenSealed: text(),
    tokenUsername: text(),
    /** Masked display hint (last four characters of a long token at most). */
    tokenHint: text(),
    revision: integer().notNull().default(1),
    /** When the next check is due; null: now. */
    nextCheckAt: ts(),
    /** Someone pressed Check now; cleared by the check. */
    checkRequestedAt: ts(),
    lastCheckedAt: ts(),
    /** The commit the entries were read at (the last check that could read the repository). */
    commit: text(),
    errorCode: text().$type<(typeof SKILL_REPO_ERRORS)[number]>(),
    errorMessage: text(),
    /** `back_up` only: whether anyone can read it, and when a Site admin said that it may be so. */
    public: boolean(),
    publicOkAt: ts(),
    /** Failed checks (or, for `back_up`, passes) in a row. */
    failures: integer().notNull().default(0),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    unique("skill_repos_tag").on(t.tagId),
    uniqueIndex("skill_repos_one_site")
      .on(t.kind)
      .where(sql`${t.kind} = 'site'`),
    check("skill_repos_kind", sql`${t.kind} IN (${list(SKILL_REPO_KINDS)})`),
    check("skill_repos_tag_kind", sql`(${t.kind} = 'topic') = (${t.tagId} IS NOT NULL)`),
    check(
      "skill_repos_direction",
      sql`(${t.kind} = 'topic') = (${t.direction} IS NOT NULL)
        AND (${t.direction} IS NULL OR ${t.direction} IN (${list(SKILL_REPO_DIRECTIONS)}))
        AND (${t.activeAt} IS NULL OR (${t.direction} IS NOT NULL AND ${t.direction} = 'get'))`,
    ),
    check(
      "skill_repos_url",
      sql`${t.url} ~ '^https://[^/?#@[:space:]]+/[^?#[:space:]]*$' AND char_length(${t.url}) <= 2048`,
    ),
    check("skill_repos_branch", sql`char_length(${t.branch}) BETWEEN 1 AND 100`),
    check("skill_repos_folder", sql`char_length(${t.folder}) <= 200`),
    check(
      "skill_repos_token",
      sql`(${t.tokenSealed} IS NULL) = (${t.tokenHint} IS NULL)
        AND (${t.tokenSealed} IS NULL) = (${t.tokenUsername} IS NULL)
        AND (${t.tokenSealed} IS NULL OR (${t.tokenSealed} ~ '^e1\\.[A-Za-z0-9_.-]+$'
          AND char_length(${t.tokenSealed}) <= ${sql.raw(String(CONNECTOR_GRANT_SEALED_MAX))}))
        AND (${t.tokenHint} IS NULL OR char_length(${t.tokenHint}) <= ${sql.raw(String(CONNECTOR_GRANT_HINT_MAX))})`,
    ),
    check(
      "skill_repos_commit",
      sql`${t.commit} IS NULL OR ${t.commit} ~ ${sql.raw(`'${COMMIT}'`)}`,
    ),
    check(
      "skill_repos_error",
      sql`(${t.errorCode} IS NULL) = (${t.errorMessage} IS NULL)
        AND (${t.errorCode} IS NULL) = (${t.failures} = 0)
        AND (${t.errorCode} IS NULL OR ${t.errorCode} IN (${list(SKILL_REPO_ERRORS)}))
        AND (${t.errorMessage} IS NULL OR char_length(${t.errorMessage}) <= ${textMax})
        AND ${t.failures} >= 0`,
    ),
  ],
);

/**
 * Site-wide (†): what Kaiju pushed to a topic tag's repository in the direction `back_up`
 * (KOBE-1197), or failed to, per Catalog version. `placed`: the one in the skill's folder now. A
 * skill's rows go once it was removed from the repository, and all of them with the address.
 */
export const skillRepoPushes = pgTable(
  "skill_repo_pushes",
  {
    repoId: uuid()
      .notNull()
      .references(() => skillRepos.id, { onDelete: "cascade" }),
    versionId: uuid()
      .notNull()
      .references(() => registryVersions.id, { onDelete: "cascade" }),
    status: text().$type<"pushed" | "failed">().notNull(),
    placed: boolean().notNull().default(false),
    commit: text(),
    tag: text(),
    pushedAt: ts(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    nextAttemptAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.versionId] }),
    index("skill_repo_pushes_version_idx").on(t.versionId),
    check(
      "skill_repo_pushes_status",
      sql`(${t.status} = 'pushed' AND ${t.commit} IS NOT NULL AND ${t.tag} IS NOT NULL AND ${t.pushedAt} IS NOT NULL AND ${t.lastError} IS NULL)
        OR (${t.status} = 'failed' AND NOT ${t.placed} AND ${t.commit} IS NULL AND ${t.lastError} IS NOT NULL AND char_length(${t.lastError}) <= ${textMax})`,
    ),
  ],
);

/**
 * Site-wide (†): what each skill of a Skills Repo is to this Site, as the last check that could
 * read the repository found it. The package's bytes are in the object store under their hash, so
 * what a Site admin is shown is what is later published, whatever the repository says by then.
 * `skill_id` is the Catalog skill a topic repository's skill became once approved; the Site Skills
 * Repo's are Kaiju's own by publisher and leave it empty.
 */
export const skillRepoEntries = pgTable(
  "skill_repo_entries",
  {
    id: uuid().primaryKey().defaultRandom(),
    repoId: uuid()
      .notNull()
      .references(() => skillRepos.id, { onDelete: "cascade" }),
    /** The skill's directory name (repository text, made printable and cut). */
    name: text().notNull(),
    state: text().$type<(typeof SKILL_REPO_ENTRY_STATES)[number]>().notNull(),
    problem: text().$type<(typeof SKILL_REPO_PROBLEMS)[number]>(),
    problemMessage: text(),
    skillId: uuid().references(() => registrySkills.id),
    /** The commit this was read at. */
    commit: text().notNull(),
    semver: text(),
    /** The package's hash, its bytes' key in the object store, and its parsed manifest. */
    packageHash: text(),
    packageStorageKey: text(),
    packageSizeBytes: integer(),
    manifest: jsonb().$type<Record<string, unknown>>(),
    verdict: scanVerdict(),
    scan: jsonb().$type<Record<string, unknown>>(),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    unique("skill_repo_entries_name").on(t.repoId, t.name),
    unique("skill_repo_entries_skill").on(t.skillId),
    index("skill_repo_entries_state_idx").on(t.repoId, t.state),
    check(
      "skill_repo_entries_name_size",
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(SKILL_REPO_NAME_MAX))}`,
    ),
    check("skill_repo_entries_state", sql`${t.state} IN (${list(SKILL_REPO_ENTRY_STATES)})`),
    check(
      "skill_repo_entries_problem",
      sql`(${t.problem} IS NOT NULL) = (${t.state} IN ('conflicting', 'invalid', 'held_back'))
        AND (${t.problem} IS NULL) = (${t.problemMessage} IS NULL)
        AND (${t.problem} IS NULL OR ${t.problem} IN (${list(SKILL_REPO_PROBLEMS)}))
        AND (${t.problemMessage} IS NULL OR char_length(${t.problemMessage}) <= ${textMax})`,
    ),
    check("skill_repo_entries_commit", sql`${t.commit} ~ ${sql.raw(`'${COMMIT}'`)}`),
    check(
      "skill_repo_entries_package",
      sql`(${t.packageHash} IS NULL OR ${t.packageHash} ~ '^[0-9a-f]{64}$')
        AND (${t.packageStorageKey} IS NULL) = (${t.packageSizeBytes} IS NULL)
        AND (${t.packageStorageKey} IS NULL OR (${t.packageHash} IS NOT NULL
          AND ${t.semver} IS NOT NULL AND ${t.manifest} IS NOT NULL AND ${t.scan} IS NOT NULL))
        AND (${t.verdict} IS NULL) = (${t.scan} IS NULL)`,
    ),
    check(
      "skill_repo_entries_offered",
      sql`${t.state} NOT IN ('new', 'newer', 'rejected') OR ${t.packageStorageKey} IS NOT NULL`,
    ),
  ],
);

/**
 * Site-wide (†): the highest version of a topic repository's skill a Site admin rejected
 * (KOBE-1192). It and lower ones are not offered again, also when the skill left the repository and
 * came back; a higher one is. Apart from the entries, which every check rewrites.
 */
export const skillRepoRejections = pgTable(
  "skill_repo_rejections",
  {
    repoId: uuid()
      .notNull()
      .references(() => skillRepos.id, { onDelete: "cascade" }),
    name: text().notNull(),
    semver: text().notNull(),
    // Users are deactivated, never deleted (NO ACTION).
    rejectedBy: uuid()
      .notNull()
      .references(() => users.id),
    rejectedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.repoId, t.name] }),
    check(
      "skill_repo_rejections_name_size",
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(SKILL_REPO_NAME_MAX))}`,
    ),
    check("skill_repo_rejections_semver", sql`char_length(${t.semver}) BETWEEN 5 AND 32`),
  ],
);

/**
 * Site-wide (†), one row: the Catalog's backup to git (KOBE-1193) beside the Registry setting that
 * turns it on and names the repository. Everything here is about `url`: with another address in the
 * setting the row counts as empty. The token is sealed for the address; without one the server uses
 * the chart's Secret (KOBE-343).
 */
export const skillBackup = pgTable(
  "skill_backup",
  {
    id: integer().primaryKey().default(1),
    url: text().notNull(),
    tokenSealed: text(),
    tokenUsername: text(),
    tokenHint: text(),
    /** Whether anyone can read the repository, as last seen before a push; null: not known yet. */
    public: boolean(),
    publicCheckedAt: ts(),
    /** A Site admin said that a public repository is fine, before the first push to it. */
    publicOkAt: ts(),
    publicOkBy: uuid().references(() => users.id),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    check("skill_backup_singleton", sql`${t.id} = 1`),
    check("skill_backup_url", sql`${t.url} ~ '^https://' AND char_length(${t.url}) <= 512`),
    check(
      "skill_backup_token",
      sql`(${t.tokenSealed} IS NULL) = (${t.tokenHint} IS NULL)
        AND (${t.tokenSealed} IS NULL) = (${t.tokenUsername} IS NULL)
        AND (${t.tokenSealed} IS NULL OR (${t.tokenSealed} ~ '^e1\\.[A-Za-z0-9_.-]+$'
          AND char_length(${t.tokenSealed}) <= ${sql.raw(String(CONNECTOR_GRANT_SEALED_MAX))}))
        AND (${t.tokenHint} IS NULL OR char_length(${t.tokenHint}) <= ${sql.raw(String(CONNECTOR_GRANT_HINT_MAX))})`,
    ),
    check("skill_backup_public", sql`(${t.public} IS NULL) = (${t.publicCheckedAt} IS NULL)`),
    check("skill_backup_public_ok", sql`(${t.publicOkAt} IS NULL) = (${t.publicOkBy} IS NULL)`),
  ],
);
