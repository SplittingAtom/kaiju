import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { teams } from "./teams.js";

/**
 * What made a version (HTML iteration spec HI4): a member's save, a committed proposal, a
 * restore, or the content the file had before its first reviewed change (`before_review`, so the
 * agent's last direct write before a review is kept). The agent's own writes are not versioned.
 */
export const WORKSPACE_FILE_VERSION_ORIGINS = [
  "before_review",
  "member_save",
  "proposal_commit",
  "restore",
] as const;
export type WorkspaceFileVersionOrigin = (typeof WORKSPACE_FILE_VERSION_ORIGINS)[number];

/** A committed proposal's summary, at most this many characters (`FILE_EDIT_SUMMARY_MAX`). */
export const WORKSPACE_FILE_VERSION_SUMMARY_MAX = 500;

/**
 * Versions of a member's workspace files (KOBE-876, spec HI4/HI5): one row per reviewed change of
 * a text file in the (team, user) workspace, numbered per path (`version` 1, 2, ...). The content
 * stays where the manifest row had it: the workspace's content-addressed blob (`sha256`, and
 * `blob_key`, the object key the manifest row named). Workspace collection keeps a blob while a
 * version names it; `blob_key` is listed in BLOB_REF_COLUMNS (backups; project objects the
 * retention queue would free are kept while a version names them).
 *
 * `run_id` and `tool_call_id` name a committed proposal; deleting the run (thread retention)
 * clears both and keeps the version. Immutable otherwise (history is never rewritten: a restore
 * writes a new version). Retention (HI5, Site settings `workspace_file_versions.*`): per file the
 * newest N versions or those younger than D days, whichever keeps more; never while a legal hold
 * covers the member (delete and TRUNCATE guards). Workspace deletion and offboarding delete them
 * with the workspace. RLS, the run key, the legal-hold guard and the immutability trigger are
 * SQL-only (custom migration `*_workspace_file_versions_rls.sql`). Like workspace_files, not
 * readable under break-glass.
 */
export const workspaceFileVersions = pgTable(
  "workspace_file_versions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** Relative to /workspace (`workspace_files.path` rules). */
    path: text().notNull(),
    /** 1, 2, ... per (team, user, path). */
    version: integer().notNull(),
    sha256: text().notNull(),
    /** The content's object key, as the manifest row had it. */
    blobKey: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    origin: text().$type<WorkspaceFileVersionOrigin>().notNull(),
    /** A committed proposal's run (cleared when the run goes). */
    runId: uuid(),
    /** A committed proposal's tool call (a trigger clears it with `run_id`). */
    toolCallId: text(),
    /** A committed proposal's summary; null otherwise. */
    summary: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    // History of one file, newest first; the per-file numbering; retention's ranking.
    uniqueIndex("workspace_file_versions_path_uniq").on(t.teamId, t.userId, t.path, t.version),
    // Collection: does a version still name this content?
    index("workspace_file_versions_sha_idx").on(t.teamId, t.userId, t.sha256),
    // workspace_file_versions_run_fk: the SET NULL from a deleted run.
    index("workspace_file_versions_run_idx")
      .on(t.teamId, t.runId)
      .where(sql`${t.runId} IS NOT NULL`),
    check(
      "workspace_file_versions_path",
      sql`octet_length(${t.path}) BETWEEN 1 AND 1024 AND ${t.path} !~ '(^/|^\\.\\./|/\\.\\./|/\\.\\.$|^\\.\\.$|//)'`,
    ),
    check(
      "workspace_file_versions_content",
      sql`${t.sha256} ~ '^[0-9a-f]{64}$' AND char_length(${t.blobKey}) BETWEEN 1 AND 1024`,
    ),
    check("workspace_file_versions_numbers", sql`${t.version} > 0 AND ${t.size} >= 0`),
    check(
      "workspace_file_versions_origin",
      sql`${t.origin} IN ('before_review', 'member_save', 'proposal_commit', 'restore')`,
    ),
    // Only a committed proposal names a run, a tool call and a summary.
    check(
      "workspace_file_versions_proposal",
      sql`${t.origin} = 'proposal_commit' OR (${t.runId} IS NULL AND ${t.toolCallId} IS NULL AND ${t.summary} IS NULL)`,
    ),
    check(
      "workspace_file_versions_tool_call",
      sql`${t.toolCallId} IS NULL OR (${t.runId} IS NOT NULL AND char_length(${t.toolCallId}) BETWEEN 1 AND 200)`,
    ),
    check(
      "workspace_file_versions_summary",
      sql`${t.summary} IS NULL OR char_length(${t.summary}) BETWEEN 1 AND 500`,
    ),
  ],
);

export type WorkspaceFileVersionRow = typeof workspaceFileVersions.$inferSelect;
