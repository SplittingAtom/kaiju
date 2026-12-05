import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";
import { projects } from "./projects.js";
import { teamMembers } from "./team-members.js";
import { teams } from "./teams.js";

/**
 * Smart Starters (KOBE-893, spec docs/specs/smart-starters.md): suggestion chips on the
 * new-conversation screen, built from what the Workspace does. Three team tables; none of them
 * names a member who asked or used something (privacy rules §4): generated rows carry counts only.
 */

/** `generated` by the nightly job (SS1) or written by a Workspace `admin` (SSD5). */
export const SMART_STARTER_ORIGINS = ["generated", "admin"] as const;
export type SmartStarterOrigin = (typeof SMART_STARTER_ORIGINS)[number];

/** Popular resource kinds (SS3). */
export const SMART_STARTER_RESOURCE_KINDS = ["project", "project_file", "connector"] as const;
export type SmartStarterResourceKind = (typeof SMART_STARTER_RESOURCE_KINDS)[number];

/** A topic or resource counts only once this many distinct members contributed (SS1, SSD9). */
export const SMART_STARTER_MIN_MEMBERS = 3;
/** Bounds of a starter's chip text and composer text, in characters. */
export const SMART_STARTER_LABEL_MAX = 80;
export const SMART_STARTER_PROMPT_MAX = 500;
/** A connector item (tool or table name) and a project file path, in characters / bytes. */
export const SMART_STARTER_ITEM_MAX = 200;

const teamRef = () =>
  uuid()
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" });

/**
 * Popular-request chips (SS1, SSD5). `generated` rows come from the job: a topic at least
 * {@link SMART_STARTER_MIN_MEMBERS} distinct opted-in members asked about, reworded by a model
 * (`member_count`, `generated_at`, never an author); a refresh replaces them. `admin` rows are a
 * Workspace admin's own wording (`created_by`), always pinned, never counted. A hidden generated
 * suggestion keeps its row (`hidden_at`, `hidden_by`) so the job does not show it again.
 * Retention: generated rows not refreshed for 30 days go (nightly step `smart_starters`).
 */
export const smartStarters = pgTable(
  "smart_starters",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    origin: text().$type<SmartStarterOrigin>().notNull(),
    /** The chip's text. */
    label: text().notNull(),
    /** What the chip puts in the composer. */
    prompt: text().notNull(),
    /** Distinct members behind a generated starter (>= 3); null for an admin's. */
    memberCount: integer(),
    pinned: boolean().notNull().default(false),
    /** The admin who wrote it (`admin` rows only). Users are deactivated, never deleted. */
    createdBy: uuid().references(() => users.id),
    hiddenAt: timestamp({ withTimezone: true }),
    hiddenBy: uuid().references(() => users.id),
    /** When the job last produced it (`generated` rows only). */
    generatedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    // Serving (visible first) and retention (stale generated rows).
    index("smart_starters_team_origin_idx").on(t.teamId, t.origin, t.generatedAt),
    check("smart_starters_origin", sql`${t.origin} IN ('generated', 'admin')`),
    check(
      "smart_starters_text",
      sql`char_length(${t.label}) BETWEEN 1 AND 80 AND char_length(${t.prompt}) BETWEEN 1 AND 500`,
    ),
    check(
      "smart_starters_generated",
      sql`${t.origin} <> 'generated' OR (${t.memberCount} >= 3 AND ${t.generatedAt} IS NOT NULL AND ${t.createdBy} IS NULL)`,
    ),
    check(
      "smart_starters_admin",
      sql`${t.origin} <> 'admin' OR (${t.memberCount} IS NULL AND ${t.generatedAt} IS NULL AND ${t.createdBy} IS NOT NULL AND ${t.pinned} AND ${t.hiddenAt} IS NULL)`,
    ),
    check("smart_starters_hidden", sql`(${t.hiddenAt} IS NULL) = (${t.hiddenBy} IS NULL)`),
  ],
);

export type SmartStarterRow = typeof smartStarters.$inferSelect;

/**
 * Popular resources (SS3, SSD9): a project, a file of a project, or a connector (optionally one
 * of its tools or tables, `item`), with its Workspace-wide use in the window. Counts only; the
 * chips a member sees are filtered to what they can open when served. A project's rows go with the
 * project, a connector's with the connector. Retention: rows not recomputed for 30 days go.
 */
export const smartStarterResources = pgTable(
  "smart_starter_resources",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    kind: text().$type<SmartStarterResourceKind>().notNull(),
    projectId: uuid(),
    /** A project file's path inside the project (`project_file` only). */
    path: text(),
    connectorId: uuid().references(() => connectors.id, { onDelete: "cascade" }),
    /** A connector's tool or table name; null = the connector itself. */
    item: text(),
    useCount: integer().notNull(),
    memberCount: integer().notNull(),
    lastUsedAt: timestamp({ withTimezone: true }).notNull(),
    computedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "smart_starter_resources_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // One row per resource; NULLS NOT DISTINCT so a connector without item is unique too.
    unique("smart_starter_resources_uniq")
      .on(t.teamId, t.kind, t.projectId, t.path, t.connectorId, t.item)
      .nullsNotDistinct(),
    index("smart_starter_resources_computed_idx").on(t.teamId, t.computedAt),
    check(
      "smart_starter_resources_kind",
      sql`${t.kind} IN ('project', 'project_file', 'connector')`,
    ),
    check(
      "smart_starter_resources_ref",
      sql`(${t.kind} = 'project' AND ${t.projectId} IS NOT NULL AND ${t.path} IS NULL AND ${t.connectorId} IS NULL AND ${t.item} IS NULL)
       OR (${t.kind} = 'project_file' AND ${t.projectId} IS NOT NULL AND ${t.path} IS NOT NULL AND ${t.connectorId} IS NULL AND ${t.item} IS NULL)
       OR (${t.kind} = 'connector' AND ${t.connectorId} IS NOT NULL AND ${t.projectId} IS NULL AND ${t.path} IS NULL)`,
    ),
    check(
      "smart_starter_resources_path",
      sql`${t.path} IS NULL OR (octet_length(${t.path}) BETWEEN 1 AND 1024 AND ${t.path} !~ '(^/|^\\.\\./|/\\.\\./|/\\.\\.$|^\\.\\.$|//)')`,
    ),
    check(
      "smart_starter_resources_item",
      sql`${t.item} IS NULL OR char_length(${t.item}) BETWEEN 1 AND 200`,
    ),
    check(
      "smart_starter_resources_counts",
      sql`${t.memberCount} >= 3 AND ${t.useCount} >= ${t.memberCount}`,
    ),
  ],
);

export type SmartStarterResourceRow = typeof smartStarterResources.$inferSelect;

/**
 * Members who keep their conversations out of the Workspace's Smart Starters (SS2): one row per
 * opted-out member, no row = counted. Changed by the member only (audited
 * `team.smart_starters_opt_out_changed`); the row goes with the membership (composite key, cascade).
 */
export const smartStarterOptOuts = pgTable(
  "smart_starter_opt_outs",
  {
    teamId: teamRef(),
    userId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({
      name: "smart_starter_opt_outs_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
  ],
);
