import { sql } from "drizzle-orm";
import {
  boolean,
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
  uuid,
} from "drizzle-orm/pg-core";
import { agentScope, siteAgentVersions, teamAgentVersions } from "./agents.js";
import { MODEL_ALIAS_PATTERN, type ThinkingLevelValue } from "./models.js";
import { users } from "./auth.js";
import { projects } from "./projects.js";
import { teams } from "./teams.js";

// Conversations (spec D15, §5.4). Team tables: every key and foreign key includes team_id, so
// foreign-key checks and cascades (which bypass RLS) can never reach another team's rows. Other
// areas reference a thread as (team_id, thread_id) → threads (team_id, id) for the same reason.

/** One move of a thread between projects (CE19); null = no project. */
export interface ThreadProjectMove {
  readonly at: string;
  readonly from: string | null;
  readonly to: string | null;
  /**
   * How many of the thread's message runs had started when it moved: the marker goes on the next
   * one. A count, not a time: a run's `started_at` is its transaction's start, which can precede
   * a move it waited for on the thread lock.
   */
  readonly runs: number;
}

/** The moves a thread keeps (the newest); older ones lose their marker. */
export const THREAD_PROJECT_MOVES_MAX = 20;

export const threadStatus = pgEnum("thread_status", ["idle", "running", "interrupted"]);
export type ThreadStatus = (typeof threadStatus.enumValues)[number];

const teamRef = () =>
  uuid()
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" });

/**
 * A conversation. `leaf_entry_id` marks the active branch of the entry tree. `agent_scope`/
 * `agent_id`/`agent_version` pin the published agent version the thread started on (D19, KOBE-46).
 * Agents live in two tables (team_agents, site_agents), so the pin's foreign keys go through
 * two generated columns: `team_agent_id` (set for team agents) → team_agent_versions and
 * `site_agent_id` (personal and gallery agents) → site_agent_versions; MATCH SIMPLE skips
 * the null one. Both are NO ACTION, so a pinned version can never be deleted. Null agent = the
 * site default agent. `project_id` → projects (KOBE-160) is ON DELETE RESTRICT: a project is
 * archived, and a hard delete must first detach or delete its threads (they are authors' private
 * content, never silently orphaned, and a shared thread must be unshared with it).
 *
 * `tsv` (§5.4; the title, weight A) is a stored generated column added in SQL by migration
 * `*_thread_search.sql`, like `thread_entries.tsv`; neither is declared here (the entry column depends
 * on a SQL function) and the app never writes or selects them. Search: `searchThreads`.
 * **Never run `drizzle-kit push`** against a Kaiju database: it diffs the live schema against these
 * declarations and would drop both `tsv` columns (and anything else SQL-only). Migrations only.
 */
export const threads = pgTable(
  "threads",
  {
    teamId: teamRef(),
    id: uuid().notNull().defaultRandom(),
    // Users are deactivated, never deleted; NO ACTION keeps a stray delete from erasing history.
    ownerUserId: uuid()
      .notNull()
      .references(() => users.id),
    projectId: uuid(),
    agentScope: agentScope(),
    agentId: uuid(),
    agentVersion: integer(),
    /** Generated: `agent_id` when the pinned agent is a team agent (foreign key target). */
    teamAgentId: uuid().generatedAlwaysAs(sql`CASE WHEN agent_scope = 'team' THEN agent_id END`),
    /** Generated: `agent_id` when the pinned agent is personal or gallery (foreign key target). */
    siteAgentId: uuid().generatedAlwaysAs(
      sql`CASE WHEN agent_scope IN ('personal', 'gallery') THEN agent_id END`,
    ),
    title: text(),
    leafEntryId: text(),
    status: threadStatus().notNull().default("idle"),
    sharedToProject: boolean().notNull().default(false),
    /**
     * Shared read-only with every member of the team (CE20, KOBE-221). At most one share scope:
     * `threads_share_scope` (SQL-only, `0106_thread_share_team_checks.sql`) refuses it together
     * with `shared_to_project`, and on a test thread. `threads/share.ts` in the server maps the two
     * columns to the wire `visibility` (private | project | team).
     */
    sharedToTeam: boolean().notNull().default(false),
    deletedAt: timestamp({ withTimezone: true }),
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Last allocated `thread_entries.seq`. Only the seq trigger may change it (by exactly 1). */
    lastEntrySeq: integer().notNull().default(0),
    /**
     * Set when the user stopped the active run while messages were queued (KOBE-26): the queue
     * waits until the user resumes it or sends a new message. Null = the queue moves.
     */
    queuePausedAt: timestamp({ withTimezone: true }),
    /**
     * The model the owner chose for this thread (KOBE-44, D30): a catalog alias, passed as the
     * run's requested alias. Null = the team's default. No foreign key on purpose: an alias the
     * team disables or the install removes stays chosen, and the run fails
     * `agent_model_not_enabled` instead of silently switching models.
     */
    modelAlias: text(),
    /**
     * The thinking level the owner chose for this conversation (KOBE-260). Null = the model's
     * default. Clamped to the site and team settings when each run starts, so a choice made for
     * one model stays valid for another.
     */
    thinkingLevel: text().$type<ThinkingLevelValue>(),
    /**
     * Builder test pane thread (KOBE-85): chats with the agent's unpublished draft, so
     * `agent_version` stays null while `agent_id` is set (see `threads_agent_pin`). Kept out of
     * thread lists, search, Trash, sharing and the inventory's "used" counts; its runs still bill.
     */
    isTest: boolean().notNull().default(false),
    /**
     * The schedule that created this thread (KOBE-172; the "Scheduled" folder). Null for ordinary
     * threads. Foreign key (team_id, schedule_id) → schedules ON DELETE SET NULL (schedule_id) is
     * SQL-only (migration `0087_schedules_rls.sql`): drizzle cannot null one column of a key.
     */
    scheduleId: uuid(),
    /**
     * A Workbench test chat (KOBE-323, SK13): an ordinary thread (listed in the rail's Workbench
     * group, under team retention) whose runs load only its draft's current revision. Stays true
     * when the draft is gone (`skill_draft_id` cleared): its runs then refuse, never widening to
     * the member's usual skills. Never a builder test thread (`is_test`).
     */
    skillTest: boolean().notNull().default(false),
    /**
     * The draft a test chat runs (KOBE-323). SQL-only (`0144_thread_skill_test_checks.sql`, like
     * `schedule_id`): foreign key (team_id, skill_draft_id) → skill_drafts ON DELETE SET NULL
     * (skill_draft_id), so it never names another team's draft; checks `threads_skill_draft_test`
     * (set only on a test chat) and `threads_skill_test_not_builder`; index
     * `threads_skill_draft_idx` (team_id, skill_draft_id) WHERE skill_draft_id IS NOT NULL.
     */
    skillDraftId: uuid(),
    /**
     * An eval thread (KOBE-325, SK16): one execution of a skill eval, run by the eval runner in its
     * own ephemeral sandbox (wire slot `e-<thread id>`), never by a member's send. Stays true when
     * the eval run is gone (`skill_eval_run_id` cleared). Never a test chat or builder thread.
     */
    skillEval: boolean().notNull().default(false),
    /**
     * The eval run this thread belongs to (KOBE-325). SQL-only (`*_skill_evals_rls.sql`): foreign
     * key (team_id, skill_eval_run_id) → skill_eval_runs ON DELETE SET NULL (skill_eval_run_id);
     * checks `threads_skill_eval_run` (set only on an eval thread) and `threads_skill_eval_only`.
     */
    skillEvalRunId: uuid(),
    /**
     * An agent scenario run's execution thread (KOBE-1032, Agent builder 5.7): an eval thread
     * (`skill_eval` true, `skill_eval_run_id` null) the scenario runner runs in its own ephemeral
     * sandbox, on the agent's draft (`is_test`, no version) or on a published version. SQL-only
     * (`*_agent_scenarios_rls.sql`): foreign key (team_id, agent_scenario_run_id) →
     * agent_scenario_runs ON DELETE SET NULL (agent_scenario_run_id); check
     * `threads_agent_scenario_run` (set only on an eval thread of no skill eval); set at creation
     * and only ever cleared.
     */
    agentScenarioRunId: uuid(),
    /** When the owner pinned the thread (CE19; the Pinned group sorts by it). Null = not pinned. */
    pinnedAt: timestamp({ withTimezone: true }),
    /** When the thread was archived (CE19): out of the normal groups, retention unchanged. */
    archivedAt: timestamp({ withTimezone: true }),
    /** The owner renamed the thread (CE18): auto-titling never changes the title again. */
    titleLocked: boolean().notNull().default(false),
    /**
     * The thread this one was forked from (CE16, KOBE-215). Foreign key (team_id,
     * forked_from_thread_id) → threads ON DELETE SET NULL (forked_from_thread_id) is SQL-only
     * (migration `0096_thread_fork_fk.sql`), like `schedule_id`: purging the source (retention,
     * Trash, Delete forever) keeps the fork and only clears the link, never `team_id`.
     * Set at INSERT only, never re-pointed: trigger `threads_guard_forked_from` (same migration)
     * refuses any UPDATE except to NULL (the key's own SET NULL), so provenance has no cycles.
     */
    forkedFromThreadId: uuid(),
    /**
     * The entry the fork was taken at. Provenance text, no foreign key: the fork copies entries
     * with their ids, so this names an entry of the fork too and is kept when the source goes
     * (null source + entry = "forked from a thread that no longer exists").
     */
    forkedAtEntryId: text(),
    /**
     * The owner's moves of the thread between projects (CE19, KOBE-220), oldest first, at most
     * {@link THREAD_PROJECT_MOVES_MAX}: `{ at, from, to }` (ISO time, project ids or null for no
     * project). The chat marks each on the next run after it (`GET /v1/threads/{id}/markers`).
     * Ids only, no foreign key: a deleted project leaves a move to "a project you can't open".
     */
    projectMoves: jsonb().$type<readonly ThreadProjectMove[]>().notNull().default([]),
    /**
     * The team folder the thread is filed in (KOBE-534, TF2); null = not in a folder (`Current`).
     * Seen by everyone who may read the thread. SQL-only (`*_thread_folders_rls.sql`, like
     * `schedule_id`): foreign key `threads_folder_fk` (team_id, folder_id) → thread_folders ON
     * DELETE SET NULL (folder_id); check `threads_folder_not_test` (NOT VALID: a builder test,
     * Workbench or eval thread never has a folder); index `threads_folder_idx` (team_id,
     * folder_id, last_activity_at DESC, id DESC) WHERE folder_id IS NOT NULL AND deleted_at IS
     * NULL, IF NOT EXISTS so large sites can build it CONCURRENTLY first (docs/install.md).
     */
    folderId: uuid(),
  },
  // Annotated: threads and thread_entries reference each other (leaf and thread foreign keys).
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "threads_leaf_entry_fk",
      columns: [t.teamId, t.id, t.leafEntryId],
      foreignColumns: [threadEntries.teamId, threadEntries.threadId, threadEntries.entryId],
    }),
    // Thread list (D9, §6.1): the owner's live threads by recent activity; id is the keyset tiebreak.
    index("threads_owner_activity_idx")
      .on(t.teamId, t.ownerUserId, t.lastActivityAt.desc(), t.id.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    index("threads_project_activity_idx")
      .on(t.teamId, t.projectId, t.lastActivityAt.desc(), t.id.desc())
      .where(sql`${t.projectId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    // Trash and the 30-day hard purge (D18).
    index("threads_deleted_idx")
      .on(t.teamId, t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL`),
    // The pinned version (D19). NO ACTION: versions are never deleted while a thread pins them.
    foreignKey({
      name: "threads_team_agent_version_fk",
      columns: [t.teamId, t.teamAgentId, t.agentVersion],
      foreignColumns: [
        teamAgentVersions.teamId,
        teamAgentVersions.agentId,
        teamAgentVersions.version,
      ],
    }),
    foreignKey({
      name: "threads_site_agent_version_fk",
      columns: [t.siteAgentId, t.agentVersion],
      foreignColumns: [siteAgentVersions.agentId, siteAgentVersions.version],
    }),
    foreignKey({
      name: "threads_project_fk",
      columns: [t.teamId, t.projectId],
      foreignColumns: [projects.teamId, projects.id],
    }).onDelete("restrict"),
    // The Pinned group (CE19): the owner's pinned live threads by pin time.
    index("threads_owner_pinned_idx")
      .on(t.teamId, t.ownerUserId, t.pinnedAt.desc(), t.id.desc())
      .where(sql`${t.pinnedAt} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    // The Archived group (CE19, KOBE-220): `threads_owner_archived_idx` on (team_id,
    // owner_user_id, archived_at DESC NULLS LAST, id DESC NULLS LAST) WHERE archived_at IS NOT
    // NULL AND deleted_at IS NULL. SQL-only (`0104_thread_project_moves_checks.sql`), IF NOT
    // EXISTS so large sites can build it CONCURRENTLY first (docs/install.md, "Upgrading").
    // Shared with me (CE20, KOBE-221): `threads_team_shared_idx` on (team_id, last_activity_at
    // DESC, id DESC) WHERE shared_to_team AND deleted_at IS NULL, and `threads_share_scope`. Both
    // SQL-only (`0106_thread_share_team_checks.sql`), like KOBE-220's.
    // A source's forks: the fork key's ON DELETE SET NULL looks them up on every purge.
    index("threads_forked_from_idx")
      .on(t.teamId, t.forkedFromThreadId)
      .where(sql`${t.forkedFromThreadId} IS NOT NULL`),
    index("threads_schedule_idx")
      .on(t.teamId, t.scheduleId, t.lastActivityAt.desc())
      .where(sql`${t.scheduleId} IS NOT NULL`),
    // Usage per version (inventory, KOBE-48) and the foreign keys' checks on a team's cascade.
    index("threads_team_agent_idx")
      .on(t.teamId, t.teamAgentId, t.agentVersion)
      .where(sql`${t.teamAgentId} IS NOT NULL`),
    index("threads_site_agent_idx")
      .on(t.teamId, t.siteAgentId, t.agentVersion)
      .where(sql`${t.siteAgentId} IS NOT NULL`),
    check(
      "threads_agent_pin",
      sql`(${t.agentId} IS NULL) = (${t.agentScope} IS NULL) AND ((${t.agentId} IS NULL) = (${t.agentVersion} IS NULL) OR (${t.isTest} AND ${t.agentId} IS NOT NULL AND ${t.agentVersion} IS NULL)) AND (${t.agentVersion} IS NULL OR ${t.agentVersion} > 0)`,
    ),
    // A test thread follows a draft, so it is never shared or in a project (KOBE-85).
    check(
      "threads_test_private",
      sql`NOT ${t.isTest} OR (${t.projectId} IS NULL AND NOT ${t.sharedToProject})`,
    ),
    check("threads_last_entry_seq", sql`${t.lastEntrySeq} >= 0`),
    // KOBE-220's `threads_project_moves_shape` (an array of at most THREAD_PROJECT_MOVES_MAX):
    // SQL-only and NOT VALID (`0104_thread_project_moves_checks.sql`), like KOBE-234's checks.
    check("threads_fork_not_self", sql`${t.forkedFromThreadId} IS DISTINCT FROM ${t.id}`),
    check(
      "threads_forked_at_entry_id_length",
      sql`${t.forkedAtEntryId} IS NULL OR char_length(${t.forkedAtEntryId}) BETWEEN 1 AND 128`,
    ),
    // KOBE-260's `threads_thinking_level` (a level or null): SQL-only and NOT VALID
    // (`0126_thinking_level_checks.sql`), as threads is large and locked by the column add.
    check(
      "threads_model_alias",
      sql`${t.modelAlias} IS NULL OR ${t.modelAlias} ~ ${sql.raw(`'${MODEL_ALIAS_PATTERN}'`)}`,
    ),
  ],
);

/**
 * Pi session format v3 entries, mirrored one-to-one (D15): `entry_id`/`parent_id` are Pi's ids,
 * `type` is Pi's entry type (message, compaction, context_edit, branch_summary, …; text, so a Pi
 * 1.0.x patch adding a type needs no migration). `seq` is the per-thread append order (for
 * rebuilding the JSONL); a trigger assigns it, like `run_events.seq`. Payloads over 64 KB go to S3
 * via `blob_ref`. `tsv` (search text of user/assistant messages, SQL-only) is generated from
 * `type` + `payload`, so writers must store the Pi entry shape (`payload.message.content`).
 */
export const threadEntries = pgTable(
  "thread_entries",
  {
    teamId: teamRef(),
    threadId: uuid().notNull(),
    entryId: text().notNull(),
    parentId: text(),
    seq: integer().notNull().default(0),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    blobRef: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.teamId, t.threadId, t.entryId] }),
    foreignKey({
      name: "thread_entries_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_entries_parent_fk",
      columns: [t.teamId, t.threadId, t.parentId],
      foreignColumns: [t.teamId, t.threadId, t.entryId],
    }),
    unique("thread_entries_seq_unique").on(t.teamId, t.threadId, t.seq),
    // Children of an entry (branch navigation) and the parent foreign key's delete checks.
    index("thread_entries_parent_idx").on(t.teamId, t.threadId, t.parentId),
    // KOBE-18 adds two SQL-only indexes (migration *_retention_rls.sql, IF NOT EXISTS so operators
    // can build them CONCURRENTLY first): thread_entries_blob_ref_idx and threads_retention_idx.
    check("thread_entries_seq_positive", sql`${t.seq} > 0`),
    check("thread_entries_entry_id_length", sql`char_length(${t.entryId}) BETWEEN 1 AND 128`),
    check("thread_entries_type_nonempty", sql`${t.type} <> ''`),
  ],
);
