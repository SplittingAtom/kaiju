import { sql } from "drizzle-orm";
import {
  bigint,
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { PROJECT_KIND_VALUES, type ProjectKind } from "../git/types.js";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// Projects (KOBE-160 = 57b of KOBE-57, spec D23; contract: packages/protocol/src/projects.ts).
// Team tables: every key and foreign key includes team_id. File content lives in S3
// (`project_files.blob_ref`, listed in `blob-refs.ts`), never in Postgres.

/**
 * Effective project roles (KOBE-577, Workspaces PR3; protocol `projectRoleSchema`): `owner` manages
 * the project and its people, `editor` checks out and commits, `reader` views and converses. Every
 * workspace member is at least a reader (KOBE-587, projects-in-conversations RV1), so `reader` is
 * never stored: explicit rows name owners and editors only ({@link PROJECT_MEMBER_ROLE_VALUES}).
 */
export const PROJECT_ROLE_VALUES = ["owner", "editor", "reader"] as const;
export type ProjectRole = (typeof PROJECT_ROLE_VALUES)[number];

/** Roles an explicit `project_members` row may hold (RV1; protocol `projectMemberRoleSchema`). */
export const PROJECT_MEMBER_ROLE_VALUES = ["owner", "editor"] as const;
export type ProjectMemberRole = (typeof PROJECT_MEMBER_ROLE_VALUES)[number];

/**
 * The retired project visibilities (Workspaces PR2, removed by KOBE-587): only audit rows written
 * before the removal name them (`project.created`, `project.visibility_changed`).
 */
export const PROJECT_VISIBILITY_VALUES = ["workspace", "restricted"] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITY_VALUES)[number];

/**
 * How a change to the files is saved (KOBE-1201, Shared Folders section 4; protocol
 * `PROJECT_SAVE_MODES`): `direct` = each save is a new version, no checkout; `review` = check out,
 * commit, update.
 */
export const PROJECT_SAVE_MODE_VALUES = ["direct", "review"] as const;
export type ProjectSaveMode = (typeof PROJECT_SAVE_MODE_VALUES)[number];

/**
 * Who may edit besides owners and Workspace admins (KOBE-1201, SF3; protocol
 * `PROJECT_EDIT_ACCESS`): `contributors` = every Workspace contributor and the named editors;
 * `chosen` = the named editors only. Projects and Repos are always `chosen`.
 */
export const PROJECT_EDIT_ACCESS_VALUES = ["contributors", "chosen"] as const;
export type ProjectEditAccess = (typeof PROJECT_EDIT_ACCESS_VALUES)[number];

/** Who wrote a commit (CM1): a person (web, editor) or an agent's `commit_project` call. */
export const PROJECT_COMMIT_AUTHOR_KINDS = ["user", "agent"] as const;
export type ProjectCommitAuthorKind = (typeof PROJECT_COMMIT_AUTHOR_KINDS)[number];

/** Protocol `PROJECT_COMMIT_MESSAGE_MAX` (characters). */
export const PROJECT_COMMIT_MESSAGE_MAX = 500;
/**
 * Most files a version may hold in the database: a shared folder's limit (Shared Folders §9). The
 * server refuses a project over the protocol's `PROJECT_FILES_MAX` (500) first.
 */
export const PROJECT_TREE_FILES_MAX = 1000;
/** Protocol `PROJECT_FILE_MAX_BYTES`. */
export const PROJECT_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** `upload`: a person added it; `proposal`: an agent proposed it and an approval granted it. */
export const PROJECT_FILE_SOURCE_VALUES = ["upload", "proposal"] as const;
export type ProjectFileSource = (typeof PROJECT_FILE_SOURCE_VALUES)[number];

/** Protocol `PROJECT_INSTRUCTIONS_MAX_BYTES` (UTF-8 bytes, added to every thread's context). */
export const PROJECT_INSTRUCTIONS_MAX_BYTES = 8 * 1024;

const teamRef = () =>
  uuid()
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" });

/**
 * A project inside a team. `slug` is unique per team and names the read-only mount folder
 * (`/workspace/projects/<slug>`); same pattern and length as the protocol. `instructions` is
 * capped at 8 KiB (bytes, as the protocol). `default_agent_id` has no foreign key: the agent may
 * be a team, personal or gallery agent (two tables), so the server validates it; null = the team
 * default. `archived_at` is the normal way to retire a project; a hard delete is refused while
 * threads or memory still point at it (see `threads.project_id`, `memory_docs.project_id`).
 */
export const projects = pgTable(
  "projects",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    instructions: text().notNull().default(""),
    defaultAgentId: uuid(),
    /**
     * `project`, or `repo` (Workspace git G15, KOBE-757): a project whose record is a repository on
     * a connected git host (`git_repositories.project_id`); Kaiju keeps a mirror of its default
     * branch (G17). Set once by the conversion (G16); never back. Or `folder` (KOBE-1201, SF1): a
     * shared folder, set at creation and never converted.
     */
    kind: text().$type<ProjectKind>().notNull().default("project"),
    /** Folders always `direct`, Repos always `review` (`projects_save_mode_kind`). */
    saveMode: text().$type<ProjectSaveMode>().notNull().default("review"),
    /** Only a folder may be open to every contributor (`projects_edit_access_kind`). */
    editAccess: text().$type<ProjectEditAccess>().notNull().default("chosen"),
    /**
     * Attach to new conversations (KOBE-1208, AT9): only an active folder
     * (`projects_attach_to_new`), at most 5 per Workspace (a server rule).
     */
    attachToNew: boolean().notNull().default(false),
    /**
     * The current commit (CM1): `project_files` is its tree. Null until the first commit. The
     * SQL-only key (team_id, id, head_commit_id) -> project_commits (team_id, project_id, id) refuses deleting the head (GV3
     * pruning never may).
     */
    headCommitId: uuid(),
    /**
     * Storage attributed to the project (GV2), kept by the server with every commit and prune:
     * `live_*` = the head tree (`project_files`), `history_*` = the distinct blobs that only older
     * commits still reference (so live + history = what the project holds in the object store).
     */
    liveBytes: bigint({ mode: "number" }).notNull().default(0),
    liveObjects: integer().notNull().default(0),
    historyBytes: bigint({ mode: "number" }).notNull().default(0),
    historyObjects: integer().notNull().default(0),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    uniqueIndex("projects_slug_unique").on(t.teamId, t.slug),
    index("projects_team_active_idx")
      .on(t.teamId, t.name)
      .where(sql`${t.archivedAt} IS NULL`),
    // Read each time a conversation starts.
    index("projects_attach_to_new_idx")
      .on(t.teamId)
      .where(sql`${t.attachToNew}`),
    check(
      "projects_slug",
      sql`char_length(${t.slug}) <= 40 AND ${t.slug} ~ '^[a-z0-9][a-z0-9-]*$'`,
    ),
    check("projects_name", sql`char_length(btrim(${t.name})) BETWEEN 1 AND 100`),
    check("projects_description", sql`char_length(${t.description}) <= 500`),
    check(
      "projects_kind",
      sql`${t.kind} IN (${sql.raw(PROJECT_KIND_VALUES.map((k) => `'${k}'`).join(", "))})`,
    ),
    check(
      "projects_save_mode",
      sql`${t.saveMode} IN (${sql.raw(PROJECT_SAVE_MODE_VALUES.map((m) => `'${m}'`).join(", "))})`,
    ),
    check(
      "projects_save_mode_kind",
      sql`(${t.kind} <> 'folder' OR ${t.saveMode} = 'direct') AND (${t.kind} <> 'repo' OR ${t.saveMode} = 'review')`,
    ),
    check(
      "projects_edit_access",
      sql`${t.editAccess} IN (${sql.raw(PROJECT_EDIT_ACCESS_VALUES.map((a) => `'${a}'`).join(", "))})`,
    ),
    check("projects_edit_access_kind", sql`${t.kind} = 'folder' OR ${t.editAccess} = 'chosen'`),
    // AT9, SF7: only a folder is marked, and archiving it ends the mark.
    check(
      "projects_attach_to_new",
      sql`NOT ${t.attachToNew} OR (${t.kind} = 'folder' AND ${t.archivedAt} IS NULL)`,
    ),
    // SF2: a folder has no instructions and no default agent.
    check(
      "projects_folder_plain",
      sql`${t.kind} <> 'folder' OR (${t.instructions} = '' AND ${t.defaultAgentId} IS NULL)`,
    ),
    check(
      "projects_instructions",
      sql`octet_length(${t.instructions}) <= ${sql.raw(String(PROJECT_INSTRUCTIONS_MAX_BYTES))}`,
    ),
    check(
      "projects_storage_counts",
      sql`${t.liveBytes} >= 0 AND ${t.liveObjects} >= 0 AND ${t.historyBytes} >= 0 AND ${t.historyObjects} >= 0`,
    ),
    // projects_head_commit_fk (team_id, id, head_commit_id) -> project_commits is SQL-only
    // (`0200_workspaces_rls.sql`): drizzle cannot type a key between two tables that point at
    // each other.
  ],
);

/**
 * Explicit project members (PR3, RV1): owners and editors only; every other workspace member is an
 * implicit reader (KOBE-587 removed restricted visibility and the reader rows). "The last owner
 * stays" is a server rule. Removing a project removes its member rows.
 */
export const projectMembers = pgTable(
  "project_members",
  {
    teamId: teamRef(),
    projectId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    role: text().$type<ProjectMemberRole>().notNull().default("editor"),
    addedBy: uuid()
      .notNull()
      .references(() => users.id),
    addedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.projectId, t.userId] }),
    foreignKey({
      name: "project_members_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // "Which projects is this user in" (a member's explicit roles).
    index("project_members_user_idx").on(t.teamId, t.userId),
    check("project_members_role", sql`${t.role} IN ('owner', 'editor')`),
  ],
);

/**
 * One file of a project, synced read-only to `/workspace/projects/<slug>/<path>`. `path` is
 * relative to the project folder, `/`-separated, unique per project (same name and folder =
 * `already_exists`). `blob_ref` is the S3 key, suggested
 * `<prefix>teams/<team>/projects/<project>/files/<id>`: not a thread tree, so the thread purge
 * never touches it. A project's files go with the project (ON DELETE CASCADE); the legal-hold
 * guard refuses that while a hold covers the team, and the feature PR queues the blobs first.
 */
export const projectFiles = pgTable(
  "project_files",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    projectId: uuid().notNull(),
    path: text().notNull(),
    sizeBytes: bigint({ mode: "number" }).notNull(),
    sha256: text().notNull(),
    mimeType: text().notNull(),
    blobRef: text().notNull(),
    source: text().$type<ProjectFileSource>().notNull().default("upload"),
    addedBy: uuid()
      .notNull()
      .references(() => users.id),
    addedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "project_files_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    uniqueIndex("project_files_path_unique").on(t.teamId, t.projectId, t.path),
    index("project_files_blob_ref_idx").on(t.teamId, t.blobRef),
    check(
      "project_files_path",
      sql`char_length(${t.path}) BETWEEN 1 AND 1024 AND ${t.path} !~ '(^/|//|/$|\\\\)' AND ${t.path} !~ '(^|/)\\.\\.?(/|$)'`,
    ),
    check(
      "project_files_size",
      sql`${t.sizeBytes} BETWEEN 0 AND ${sql.raw(String(50 * 1024 * 1024))}`,
    ),
    check("project_files_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("project_files_source", sql`${t.source} IN ('upload', 'proposal')`),
  ],
);

/**
 * One commit of a project (KOBE-577, Workspaces CM1). `seq` counts 1, 2, 3... per project
 * (assigned under the project row lock); `parent_id` is the previous head, null for the first and
 * cleared when pruning (GV3) removes the parent (SQL-only key with `ON DELETE SET NULL
 * (parent_id)`, `0200_workspaces_rls.sql`). `author_user_id` is the member who committed, or whose
 * conversation's agent did (`author_kind agent`, with `thread_id`/`run_id`; both keys SQL-only and
 * cleared when the thread or run is purged: history outlives its conversation). `file_count` and
 * `bytes` describe the commit's whole tree. History is append-only: a revert is a new commit.
 */
export const projectCommits = pgTable(
  "project_commits",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    projectId: uuid().notNull(),
    seq: integer().notNull(),
    parentId: uuid(),
    authorUserId: uuid()
      .notNull()
      .references(() => users.id),
    authorKind: text().$type<ProjectCommitAuthorKind>().notNull(),
    threadId: uuid(),
    runId: uuid(),
    /**
     * The agent that saved it, as it was called then (KOBE-1207, UI8); null for a member's own
     * version, for one from before this column and for a personal agent, whose name is its owner's.
     * Kept here because thread_id and run_id go with the conversation.
     */
    agentName: text(),
    /** Saved by an agent in a scheduled run. */
    bySchedule: boolean().notNull().default(false),
    message: text().notNull(),
    fileCount: integer().notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "project_commits_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // The target of every same-project pointer (head, parent, checkout base): a key that includes
    // project_id, so none of them can name another project's commit.
    unique("project_commits_project_commit_unique").on(t.teamId, t.projectId, t.id),
    // One seq per project; also the history page (newest first) and "head's seq" lookups.
    uniqueIndex("project_commits_seq_unique").on(t.teamId, t.projectId, t.seq.desc()),
    // The SQL-only SET NULL keys look these up when a thread or run is purged.
    index("project_commits_thread_idx")
      .on(t.teamId, t.threadId)
      .where(sql`${t.threadId} IS NOT NULL`),
    index("project_commits_run_idx")
      .on(t.teamId, t.runId)
      .where(sql`${t.runId} IS NOT NULL`),
    index("project_commits_parent_idx")
      .on(t.teamId, t.parentId)
      .where(sql`${t.parentId} IS NOT NULL`),
    check("project_commits_seq", sql`${t.seq} >= 1`),
    check("project_commits_parent", sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
    check("project_commits_author_kind", sql`${t.authorKind} IN ('user', 'agent')`),
    check(
      "project_commits_agent",
      sql`${t.authorKind} = 'agent' OR (${t.agentName} IS NULL AND NOT ${t.bySchedule})`,
    ),
    check("project_commits_agent_name", sql`char_length(${t.agentName}) BETWEEN 1 AND 200`),
    check(
      "project_commits_message",
      sql`char_length(btrim(${t.message})) BETWEEN 1 AND ${sql.raw(String(PROJECT_COMMIT_MESSAGE_MAX))}`,
    ),
    check(
      "project_commits_counts",
      sql`${t.fileCount} BETWEEN 0 AND ${sql.raw(String(PROJECT_TREE_FILES_MAX))} AND ${t.bytes} >= 0`,
    ),
  ],
);

/**
 * The files of every version of a project (KOBE-1199, Shared Folders SV7), stored as changes: one
 * row per content a path had, valid for the commits `from_seq <= seq < until_seq` (`until_seq`
 * null = still current). A commit therefore writes rows only for the paths it changed, and "the
 * files at version N" are the rows whose range holds N, with no chain of changes to replay. Ranges
 * name seqs, not commits: pruning a commit from anywhere in history changes no row, and a row goes
 * only when no kept commit lies in its range (`services/server/src/projects/file-versions.ts`, the
 * one place that reads, writes and prunes these rows by version). `blob_ref` is the S3 key
 * (listed in `blob-refs.ts`): `files/<id>` keys of imported files (MG4) or the content-addressed
 * `teams/<t>/projects/<p>/blobs/<sha256>`, shared between versions. Rows go with their project;
 * the legal-hold guard refuses any delete while a hold covers the team.
 */
export const projectTreeEntries = pgTable(
  "project_tree_entries",
  {
    teamId: teamRef(),
    projectId: uuid().notNull(),
    path: text().notNull(),
    /** The first commit (`project_commits.seq`) with this content at this path. */
    fromSeq: integer().notNull(),
    /** The first later commit without it; null while it is in the head. */
    untilSeq: integer(),
    sha256: text().notNull(),
    blobRef: text().notNull(),
    sizeBytes: bigint({ mode: "number" }).notNull(),
    mimeType: text().notNull(),
    executable: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.projectId, t.path, t.fromSeq] }),
    foreignKey({
      name: "project_tree_entries_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    // The head's files: one current row per path.
    uniqueIndex("project_tree_entries_current_unique")
      .on(t.teamId, t.projectId, t.path)
      .where(sql`${t.untilSeq} IS NULL`),
    // "Does any kept version still reference this blob" (pruning, GV3).
    index("project_tree_entries_blob_ref_idx").on(t.teamId, t.blobRef),
    check(
      "project_tree_entries_range",
      sql`${t.fromSeq} >= 1 AND (${t.untilSeq} IS NULL OR ${t.untilSeq} > ${t.fromSeq})`,
    ),
    check(
      "project_tree_entries_path",
      sql`char_length(${t.path}) BETWEEN 1 AND 1024 AND ${t.path} !~ '(^/|//|/$|\\\\)' AND ${t.path} !~ '(^|/)\\.\\.?(/|$)'`,
    ),
    check(
      "project_tree_entries_size",
      sql`${t.sizeBytes} BETWEEN 0 AND ${sql.raw(String(PROJECT_FILE_MAX_BYTES))}`,
    ),
    check("project_tree_entries_sha256", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * A member's working copy of a project (CM2): one per (project, member). `base_commit_id` is the
 * commit the working copy started from (null for a project with no commit yet); its key refuses
 * deleting a checkout's base (GV3 pruning never may). Ends with Discard, a commit keeps it and
 * moves the base.
 */
export const projectCheckouts = pgTable(
  "project_checkouts",
  {
    teamId: teamRef(),
    projectId: uuid().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    baseCommitId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.projectId, t.userId] }),
    foreignKey({
      name: "project_checkouts_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "project_checkouts_base_fk",
      columns: [t.teamId, t.projectId, t.baseCommitId],
      foreignColumns: [projectCommits.teamId, projectCommits.projectId, projectCommits.id],
    }),
    // A member's checkouts (sync pull, mounts) and the base lookup when pruning.
    index("project_checkouts_user_idx").on(t.teamId, t.userId),
    index("project_checkouts_base_idx")
      .on(t.teamId, t.baseCommitId)
      .where(sql`${t.baseCommitId} IS NOT NULL`),
  ],
);
