import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  type PgTableExtraConfigValue,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// Agent definitions (spec D19, §5.4, §6.3). The spec's one `agents(team_id?, …)` table is split by
// scope, because a team table's team_id is NOT NULL (D5):
//   - team agents live in the team table `team_agents` (RLS on team_id);
//   - personal agents (follow the user site-wide, D6/D9) and gallery agents (site-wide,
//     admin-curated, read-only to teams) live in the site-wide `site_agents`.
// Each row is the agent's editable draft: `frontmatter` (the file's YAML as JSON, validated by
// @kaiju/agent-file) and `prompt` (the body). Publish (KOBE-46) copies the draft into an immutable
// numbered version with a frozen tool manifest (`team_agent_versions` / `site_agent_versions`)
// and points `current_version` at it (a foreign key, so it always names an existing version).
// Versions are immutable in the database (a trigger refuses UPDATE and direct DELETE) and threads
// pin them with NO ACTION foreign keys, so a pinned version can never disappear; an agent with
// versions is archived (`archived_at`), never deleted.

/** Which table a thread's pinned agent lives in (`threads.agent_scope`). */
export const agentScope = pgEnum("agent_scope", ["team", "personal", "gallery"]);
export type AgentScope = (typeof agentScope.enumValues)[number];

export const agentStatus = pgEnum("agent_status", ["active", "suspended"]);
export type AgentStatus = (typeof agentStatus.enumValues)[number];

export const siteAgentScope = pgEnum("site_agent_scope", ["personal", "gallery"]);
export type SiteAgentScope = (typeof siteAgentScope.enumValues)[number];

/** Mirrors `agentSlugSchema` in @kaiju/agent-file. */
const SLUG_FORMAT = "^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$";
/** Mirrors AGENT_FILE_LIMITS.promptBytes; the server validates first, this is the backstop. */
const PROMPT_MAX_BYTES = 100 * 1024;
const FRONTMATTER_MAX_BYTES = 32 * 1024;
/** Backstop for a version's frozen tool manifest (the server's is far smaller). */
const MANIFEST_MAX_BYTES = 64 * 1024;

const definitionColumns = () => ({
  slug: text().notNull(),
  status: agentStatus().notNull().default("active"),
  frontmatter: jsonb().$type<Record<string, unknown>>().notNull(),
  prompt: text().notNull().default(""),
  /** Draft revision, +1 on every edit: the ETag for optimistic concurrency (If-Match). */
  revision: integer().notNull().default(1),
  /** Latest published version (KOBE-46); null until the first publish. Versions only grow. */
  currentVersion: integer(),
  /** Set when an agent with versions is retired (KOBE-46): no new threads, no edits. */
  archivedAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /**
   * Provenance of a fork (KOBE-87): the agent and published version this one was copied from.
   * No foreign key: the source may be a personal agent its owner later deletes. Null otherwise.
   */
  forkedFromAgentId: uuid(),
  forkedFromVersion: integer(),
  /**
   * The draft's memory setting (KOBE-1030, Agent builder 5.1): `all`, `notes_only` or `off`,
   * published with the next version; null keeps the current version's setting.
   */
  draftMemory: text().$type<AgentVersionMemorySetting>(),
  /**
   * The agent turn holding the draft (KOBE-1030, Agent builder 5.2): while that run is active,
   * member edits are held and applied after it. No foreign key: runs are a team table purged by
   * retention; a purged or ended run holds nothing.
   */
  builderRunId: uuid(),
});

const DRAFT_MEMORY_CHECK = "IN ('all', 'notes_only', 'off')";

/** Team table: agents published to a team by its Builders and Team admins (D8, D19). */
export const teamAgents = pgTable(
  "team_agents",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    // Creator; edits by other builders need team admin. Users are never deleted (NO ACTION).
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    ...definitionColumns(),
  },
  // Annotated: team_agents and team_agent_versions reference each other.
  (t): PgTableExtraConfigValue[] => [
    // (team_id, id): other team tables reference an agent with team_id included (KOBE-29 rule).
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "team_agents_current_version_fk",
      columns: [t.teamId, t.id, t.currentVersion],
      foreignColumns: [
        teamAgentVersions.teamId,
        teamAgentVersions.agentId,
        teamAgentVersions.version,
      ],
    }),
    unique("team_agents_slug_unique").on(t.teamId, t.slug),
    check("team_agents_slug_format", sql`${t.slug} ~ ${sql.raw(`'${SLUG_FORMAT}'`)}`),
    check(
      "team_agents_prompt_size",
      sql`octet_length(${t.prompt}) <= ${sql.raw(String(PROMPT_MAX_BYTES))}`,
    ),
    check(
      "team_agents_frontmatter_object",
      sql`jsonb_typeof(${t.frontmatter}) = 'object' AND octet_length(${t.frontmatter}::text) <= ${sql.raw(String(FRONTMATTER_MAX_BYTES))}`,
    ),
    check(
      "team_agents_fork_version",
      sql`${t.forkedFromVersion} IS NULL OR (${t.forkedFromAgentId} IS NOT NULL AND ${t.forkedFromVersion} > 0)`,
    ),
    check("team_agents_revision_positive", sql`${t.revision} > 0`),
    check(
      "team_agents_draft_memory",
      sql`${t.draftMemory} IS NULL OR ${t.draftMemory} ${sql.raw(DRAFT_MEMORY_CHECK)}`,
    ),
    // The agent turn listener finds the drafts a run held by this key.
    index("team_agents_builder_run_idx")
      .on(t.teamId, t.builderRunId)
      .where(sql`${t.builderRunId} IS NOT NULL`),
    check(
      "team_agents_current_version_positive",
      sql`${t.currentVersion} IS NULL OR ${t.currentVersion} > 0`,
    ),
  ],
);

/**
 * Site-wide (†): personal agents (owned by one user, usable in any of their teams, D9) and
 * gallery agents (no owner; site admins curate, everyone reads, teams fork). No RLS: the
 * server confines personal agents to their owner. No team data and no team foreign keys.
 */
export const siteAgents = pgTable(
  "site_agents",
  {
    id: uuid().primaryKey().defaultRandom(),
    scope: siteAgentScope().notNull(),
    ownerUserId: uuid().references(() => users.id),
    /**
     * Gallery agents seeded from the repo (KOBE-87): the definition's key and its generation (a
     * monotonic integer in the repo), so a restart seeds nothing, an upgrade publishes one new
     * version, and an older replica never overwrites a newer definition.
     */
    galleryKey: text(),
    galleryGeneration: integer(),
    /**
     * Why the agent is archived: "seed" when its definition left the repo (restored if it comes
     * back); null for archives by people, which seeding never undoes.
     */
    archivedBy: text(),
    /**
     * Customized by a site admin (KOBE-494, D19/D21 as amended 2026-10-23): the first edit of a
     * seeded gallery agent detaches it from its repo definition, so the seed no longer overwrites
     * it. `customizedFromGeneration` is the repo generation it was edited from; once the seed
     * records a newer `galleryGeneration` the console offers Compare and Reset to repository
     * (which clears all three). Users are deactivated, never deleted (NO ACTION).
     */
    customizedAt: timestamp({ withTimezone: true }),
    customizedBy: uuid().references(() => users.id),
    customizedFromGeneration: integer(),
    /**
     * The team a personal agent is bound to (KOBE-565, agents-roster AR8): a fork of team content
     * stays runnable and assignable in that team only. Permanent. No foreign key, like fork
     * provenance: the team may be deleted later (the agent is then unrunnable).
     */
    boundTeamId: uuid(),
    /**
     * The team of the run in `builder_run_id` (KOBE-1030): runs are a team table, so a personal or
     * gallery draft names the team whose run holds it. Set and cleared with `builder_run_id`.
     */
    builderTeamId: uuid(),
    ...definitionColumns(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "site_agents_current_version_fk",
      columns: [t.id, t.currentVersion],
      foreignColumns: [siteAgentVersions.agentId, siteAgentVersions.version],
    }),
    uniqueIndex("site_agents_personal_slug_unique")
      .on(t.ownerUserId, t.slug)
      .where(sql`${t.scope} = 'personal'`),
    uniqueIndex("site_agents_gallery_slug_unique")
      .on(t.slug)
      .where(sql`${t.scope} = 'gallery'`),
    uniqueIndex("site_agents_gallery_key_unique")
      .on(t.galleryKey)
      .where(sql`${t.galleryKey} IS NOT NULL`),
    check(
      "site_agents_gallery_generation",
      sql`${t.galleryGeneration} IS NULL OR ${t.galleryGeneration} > 0`,
    ),
    check(
      "site_agents_archived_by",
      sql`${t.archivedBy} IS NULL OR (${t.archivedBy} = 'seed' AND ${t.archivedAt} IS NOT NULL)`,
    ),
    // All or nothing, and only on a seeded gallery agent.
    check(
      "site_agents_customized",
      sql`(${t.customizedAt} IS NULL AND ${t.customizedBy} IS NULL AND ${t.customizedFromGeneration} IS NULL) OR (${t.customizedAt} IS NOT NULL AND ${t.customizedBy} IS NOT NULL AND ${t.customizedFromGeneration} > 0 AND ${t.galleryKey} IS NOT NULL)`,
    ),
    check("site_agents_bound_team_scope", sql`${t.boundTeamId} IS NULL OR ${t.scope} = 'personal'`),
    check("site_agents_gallery_key_scope", sql`${t.galleryKey} IS NULL OR ${t.scope} = 'gallery'`),
    // KOBE-831 (rename step RN-18): the gallery agent's key before the rename is never seeded
    // again, so a pod of an older release (rolling upgrade, rollback) fails its seed instead of
    // adding a second gallery agent next to the renamed one.
    check("site_agents_gallery_key_renamed", sql`${t.galleryKey} <> 'kobe'`),
    check(
      "site_agents_fork_version",
      sql`${t.forkedFromVersion} IS NULL OR (${t.forkedFromAgentId} IS NOT NULL AND ${t.forkedFromVersion} > 0)`,
    ),
    check(
      "site_agents_owner_by_scope",
      sql`(${t.scope} = 'personal') = (${t.ownerUserId} IS NOT NULL)`,
    ),
    check("site_agents_slug_format", sql`${t.slug} ~ ${sql.raw(`'${SLUG_FORMAT}'`)}`),
    check(
      "site_agents_prompt_size",
      sql`octet_length(${t.prompt}) <= ${sql.raw(String(PROMPT_MAX_BYTES))}`,
    ),
    check(
      "site_agents_frontmatter_object",
      sql`jsonb_typeof(${t.frontmatter}) = 'object' AND octet_length(${t.frontmatter}::text) <= ${sql.raw(String(FRONTMATTER_MAX_BYTES))}`,
    ),
    check("site_agents_revision_positive", sql`${t.revision} > 0`),
    check(
      "site_agents_draft_memory",
      sql`${t.draftMemory} IS NULL OR ${t.draftMemory} ${sql.raw(DRAFT_MEMORY_CHECK)}`,
    ),
    check(
      "site_agents_builder_turn",
      sql`(${t.builderRunId} IS NULL) = (${t.builderTeamId} IS NULL)`,
    ),
    index("site_agents_builder_run_idx")
      .on(t.builderRunId)
      .where(sql`${t.builderRunId} IS NOT NULL`),
    check(
      "site_agents_current_version_positive",
      sql`${t.currentVersion} IS NULL OR ${t.currentVersion} > 0`,
    ),
  ],
);

/** One frozen local skill version of a team agent version (KOBE-318). */
export interface StoredFrozenSkill {
  readonly name: string;
  readonly skill_id: string;
  readonly version: number;
}

/** `team_agent_versions.skill_manifest` as stored (the server validates it on every read). */
export interface StoredSkillManifest {
  readonly skills: readonly StoredFrozenSkill[];
}

/**
 * Memory setting of an agent version (KOBE-646, v1.3 SM23, Chris Q3): `all` (Notes and semantic
 * memory), `notes_only` (Notes only), `off` (no memory at all). Always the runner's memory, never
 * the agent owner's. Mirrors protocol `AGENT_MEMORY_SETTINGS` (a server test keeps them equal).
 */
export const AGENT_VERSION_MEMORY_SETTINGS = ["all", "notes_only", "off"] as const;
export type AgentVersionMemorySetting = (typeof AGENT_VERSION_MEMORY_SETTINGS)[number];

const versionColumns = () => ({
  version: integer().notNull(),
  frontmatter: jsonb().$type<Record<string, unknown>>().notNull(),
  prompt: text().notNull(),
  /**
   * The frozen tool manifest (D19, server `agents/manifest.ts`): the tools this version may ever
   * use, computed at publish time against the site floor (and the team's rules for team
   * agents). A ceiling, never a grant: run-time policy still decides every call.
   */
  toolManifest: jsonb().$type<Record<string, unknown>>().notNull(),
  // Users are deactivated, never deleted (NO ACTION).
  publishedBy: uuid()
    .notNull()
    .references(() => users.id),
  publishedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** The draft revision published; null for a rollback (which republishes an older version). */
  draftRevision: integer(),
  /** For a rollback: the version whose content this one republishes. */
  republishedFrom: integer(),
  /** KOBE-646: frozen with the version like the rest; versions from before it read `all`. */
  memory: text().$type<AgentVersionMemorySetting>().notNull().default("all"),
});

const versionChecks = (
  prefix: string,
  t: Record<
    | "version"
    | "prompt"
    | "frontmatter"
    | "toolManifest"
    | "draftRevision"
    | "republishedFrom"
    | "memory",
    AnyPgColumn
  >,
) => [
  check(`${prefix}_version_positive`, sql`${t.version} > 0`),
  check(
    `${prefix}_prompt_size`,
    sql`octet_length(${t.prompt}) <= ${sql.raw(String(PROMPT_MAX_BYTES))}`,
  ),
  check(
    `${prefix}_frontmatter_object`,
    sql`jsonb_typeof(${t.frontmatter}) = 'object' AND octet_length(${t.frontmatter}::text) <= ${sql.raw(String(FRONTMATTER_MAX_BYTES))}`,
  ),
  check(
    `${prefix}_tool_manifest_object`,
    sql`jsonb_typeof(${t.toolManifest}) = 'object' AND octet_length(${t.toolManifest}::text) <= ${sql.raw(String(MANIFEST_MAX_BYTES))}`,
  ),
  // A version comes from the draft or republishes an earlier version (rollback), never both.
  check(
    `${prefix}_origin`,
    sql`(${t.draftRevision} IS NULL) <> (${t.republishedFrom} IS NULL) AND (${t.draftRevision} IS NULL OR ${t.draftRevision} > 0) AND (${t.republishedFrom} IS NULL OR (${t.republishedFrom} > 0 AND ${t.republishedFrom} < ${t.version}))`,
  ),
  check(
    `${prefix}_memory`,
    sql`${t.memory} IN (${sql.raw(AGENT_VERSION_MEMORY_SETTINGS.map((v) => `'${v}'`).join(", "))})`,
  ),
];

/**
 * Team table: published versions of team agents (D19). Immutable (trigger); deleted only by the
 * team's cascade. Pinned by threads `(team_id, team_agent_id, agent_version)`.
 */
export const teamAgentVersions = pgTable(
  "team_agent_versions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    ...versionColumns(),
    /**
     * The frozen local skill versions (KOBE-318, SK28): the exact team skill version each named
     * local skill resolved to at publish, `{"skills": [{"name", "skill_id", "version"}]}` in the
     * agent's order. Runs load these versions, never a newer one; catalog skills (Kaiju's too)
     * are not listed and follow the team install. Nullable here only for the backfill: custom
     * migration 0140_agent_skill_manifest_backfill freezes existing versions and then requires a
     * manifest with the SQL-only check `team_agent_versions_skill_manifest`.
     */
    skillManifest: jsonb().$type<StoredSkillManifest>(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.teamId, t.agentId, t.version] }),
    // NO ACTION: an agent with versions can't be deleted (it is archived instead).
    foreignKey({
      name: "team_agent_versions_agent_fk",
      columns: [t.teamId, t.agentId],
      foreignColumns: [teamAgents.teamId, teamAgents.id],
    }),
    ...versionChecks("team_agent_versions", t),
  ],
);

/**
 * Site-wide (†): published versions of personal and gallery agents. The app role may only
 * SELECT and INSERT (tenancy grants); a trigger refuses changes from anyone else too. The server
 * confines personal versions to their agent's owner, as for `site_agents`.
 */
export const siteAgentVersions = pgTable(
  "site_agent_versions",
  {
    agentId: uuid().notNull(),
    ...versionColumns(),
    // Null for gallery versions the server published from the repo's definitions (KOBE-87).
    publishedBy: uuid().references(() => users.id),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.agentId, t.version] }),
    foreignKey({
      name: "site_agent_versions_agent_fk",
      columns: [t.agentId],
      foreignColumns: [siteAgents.id],
    }),
    ...versionChecks("site_agent_versions", t),
  ],
);
