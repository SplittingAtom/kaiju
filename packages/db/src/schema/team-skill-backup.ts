import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { GIT_ORGANIZATION_MAX, GIT_REPOSITORY_NAME_MAX } from "../git/types.js";
import { gitConnections } from "./git.js";
import { teamSkillVersions } from "./skills.js";
import { teams } from "./teams.js";
import { users } from "./auth.js";

const ts = () => timestamp({ withTimezone: true });
const ERROR_MAX = sql.raw("500");

/**
 * Team table: where a Workspace backs its own skills up to (KOBE-1194), at most one repository of
 * one of its git connections. Disconnecting deletes the connection's row and with it this one, so
 * the backup stops; so does turning it off. Nothing here leaves the Workspace.
 */
export const teamSkillBackups = pgTable(
  "team_skill_backups",
  {
    teamId: uuid()
      .primaryKey()
      .references(() => teams.id, { onDelete: "cascade" }),
    connectionId: uuid().notNull(),
    /** The host's own id, followed through renames. */
    hostRepoId: text().notNull(),
    /** `organization/repository` as last seen on the host. */
    repository: text().notNull(),
    branch: text().notNull(),
    /** Why nothing could be pushed at all (the host, the connection, the Site), and the back-off. */
    lastError: text(),
    failures: integer().notNull().default(0),
    nextAttemptAt: ts(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "team_skill_backups_connection_fk",
      columns: [t.teamId, t.connectionId],
      foreignColumns: [gitConnections.teamId, gitConnections.id],
    }).onDelete("cascade"),
    check(
      "team_skill_backups_host_repo_id",
      sql`char_length(${t.hostRepoId}) BETWEEN 1 AND 64 AND ${t.hostRepoId} ~ '^[A-Za-z0-9_=-]+$'`,
    ),
    check(
      "team_skill_backups_repository",
      sql`char_length(${t.repository}) BETWEEN 3 AND ${sql.raw(String(GIT_ORGANIZATION_MAX + 1 + GIT_REPOSITORY_NAME_MAX))}`,
    ),
    check("team_skill_backups_branch", sql`char_length(${t.branch}) BETWEEN 1 AND 255`),
    check("team_skill_backups_failures", sql`${t.failures} >= 0`),
    check(
      "team_skill_backups_last_error",
      sql`${t.lastError} IS NULL OR char_length(${t.lastError}) <= ${ERROR_MAX}`,
    ),
  ],
);

/** Team table: what became of each published version in the backup; no row: still to be pushed. */
export const teamSkillBackupVersions = pgTable(
  "team_skill_backup_versions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teamSkillBackups.teamId, { onDelete: "cascade" }),
    skillId: uuid().notNull(),
    version: integer().notNull(),
    status: text().$type<"pushed" | "failed">().notNull(),
    commit: text(),
    tag: text(),
    pushedAt: ts(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    nextAttemptAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.skillId, t.version] }),
    foreignKey({
      name: "team_skill_backup_versions_version_fk",
      columns: [t.teamId, t.skillId, t.version],
      foreignColumns: [
        teamSkillVersions.teamId,
        teamSkillVersions.skillId,
        teamSkillVersions.version,
      ],
    }).onDelete("cascade"),
    check(
      "team_skill_backup_versions_status",
      sql`(${t.status} = 'pushed' AND ${t.commit} ~ '^[0-9a-f]{40}$' AND ${t.tag} IS NOT NULL AND ${t.pushedAt} IS NOT NULL AND ${t.lastError} IS NULL)
        OR (${t.status} = 'failed' AND ${t.commit} IS NULL AND ${t.lastError} IS NOT NULL AND ${t.attempts} > 0)`,
    ),
    check(
      "team_skill_backup_versions_last_error",
      sql`${t.lastError} IS NULL OR char_length(${t.lastError}) <= ${ERROR_MAX}`,
    ),
  ],
);
