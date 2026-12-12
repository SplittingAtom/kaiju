import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { teamMembers } from "./team-members.js";
import { teams } from "./teams.js";

/**
 * Context-aware starters (KOBE-1001, spec docs/specs/smart-starters.md section 7): chips written
 * for the files and tables a member attached to a new conversation. Two team tables, both one
 * member's own rows inside a Workspace, going with the membership (composite key, cascade). Read
 * and written only under `withTeam()` and always naming the acting member (never across members,
 * CS-8). Neither holds a file or table name, a column or a sample: only generated chip text and
 * hashes (privacy rule 3).
 */

/** One chip of a cached answer (at most four, each within the chip bounds). */
export interface ContextStarterCachedChip {
  readonly label: string;
  readonly prompt: string;
}

/**
 * One cached model answer per member and key (CS-8): `cache_key` is a SHA-256 over the member,
 * the agent and its tool and skill names, the model and each artifact's version (content hash or
 * schema hash). Rows expire after 24 h (ignored once expired, deleted by the nightly retention
 * step `context_starters`); turning the Workspace switch off deletes the Workspace's rows.
 */
export const contextStarterCache = pgTable(
  "context_starter_cache",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid().notNull(),
    cacheKey: text().notNull(),
    chips: jsonb().$type<ContextStarterCachedChip[]>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId, t.cacheKey] }),
    foreignKey({
      name: "context_starter_cache_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
    // Retention: expired rows per team.
    index("context_starter_cache_expires_idx").on(t.teamId, t.expiresAt),
    check("context_starter_cache_key", sql`${t.cacheKey} ~ '^[0-9a-f]{64}$'`),
    check(
      "context_starter_cache_chips",
      sql`jsonb_typeof(${t.chips}) = 'array' AND jsonb_array_length(${t.chips}) BETWEEN 1 AND 4 AND octet_length(${t.chips}::text) <= 8192`,
    ),
    check("context_starter_cache_expiry", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export type ContextStarterCacheRow = typeof contextStarterCache.$inferSelect;

/**
 * A member's own preference per Workspace (CS-4): `hidden` keeps context chips off their
 * composer (no request, no sample, no call). No row = shown. Changed by the member only, audited
 * `team.context_starters_hide_changed`.
 */
export const contextStarterMemberPrefs = pgTable(
  "context_starter_member_prefs",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid().notNull(),
    hidden: boolean().notNull().default(false),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({
      name: "context_starter_member_prefs_member_fk",
      columns: [t.teamId, t.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
  ],
);
