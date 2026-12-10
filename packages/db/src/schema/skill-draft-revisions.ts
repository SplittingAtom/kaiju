import { sql } from "drizzle-orm";
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { skillDrafts, SKILL_DRAFT_MAX_FILES, SKILL_DRAFT_MAX_BYTES } from "./skill-drafts.js";
import { teams } from "./teams.js";

// Skill builder (KOBE-961, spec docs/specs/skill-builder.md SB-8..SB-10, SB-D4): every content
// change of a Workbench draft is a revision (who: a member, or a member's agent in a run; when; a
// one-line summary) holding the draft's file set after the change by content hash, so Undo and
// restore can put back any kept revision. The last SKILL_DRAFT_REVISIONS_KEPT are kept; older ones
// are squashed into the oldest kept one (its `squashed` counts them). Content lives once per draft
// in `skill_draft_blobs`, shared by revisions and queued edits, and goes when nothing names it.
// Builder edits made while an agent turn holds the draft (`skill_drafts.agent_run_id`) wait in
// `skill_draft_queued_edits` and are applied on top when the turn ends (SB-10).
//
// Team tables: team_id NOT NULL, ENABLE + FORCE RLS with the canonical policy and a break-glass read
// (custom migration `*_skill_draft_revisions_rls.sql`), deleted with their draft (cascade). They
// are working copies of the draft's own content: a legal hold keeps what an edit overwrites through
// the draft files' triggers (`skill_draft_file_history`), so dropping an old revision or blob loses
// nothing a hold needs.

/** Revisions kept per draft (SB-D4); older ones are squashed into the oldest kept. */
export const SKILL_DRAFT_REVISIONS_KEPT = 100;
/** A revision's one-line summary. */
export const SKILL_DRAFT_REVISION_SUMMARY_MAX = 200;
/** Who made a revision: the member, or the member's agent in a run (`run_id`). */
export const SKILL_DRAFT_REVISION_AUTHORS = ["member", "agent"] as const;
export type SkillDraftRevisionAuthor = (typeof SKILL_DRAFT_REVISION_AUTHORS)[number];

/** Mirrors skill_draft_files' path cap. */
const PATH_MAX_BYTES = 240;
/** A file set of at most 200 `{path, sha256}` pairs, as JSON. */
const FILES_MAX_BYTES = SKILL_DRAFT_MAX_FILES * (PATH_MAX_BYTES + 128);
const SHA256 = "'^[0-9a-f]{64}$'";

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const ts = () => timestamp({ withTimezone: true });

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/** One file of a revision: its package path and the content's hash in `skill_draft_blobs`. */
export interface SkillDraftRevisionFile {
  readonly path: string;
  readonly sha256: string;
}

/**
 * Team table: one revision of a draft, by the draft revision (`rev`) the change produced. `files`
 * is the whole file set after it. Immutable apart from `squashed` and `summary` (a squash rewrites
 * the oldest kept revision's), which only the server's pruning changes.
 */
export const skillDraftRevisions = pgTable(
  "skill_draft_revisions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    draftId: uuid().notNull(),
    rev: integer().notNull(),
    authorKind: text().$type<SkillDraftRevisionAuthor>().notNull(),
    /** The member, or the member whose agent made it. Users are never deleted (NO ACTION). */
    authorUserId: uuid()
      .notNull()
      .references(() => users.id),
    /** The agent's run (no key: runs are purged by retention; the id is what the builder links). */
    runId: uuid(),
    summary: text().notNull(),
    files: jsonb().$type<SkillDraftRevisionFile[]>().notNull(),
    /**
     * The revision whose files this one put back (a restore or an Undo); null for an edit. Undo
     * steps back from the revision a restore put back, so repeated Undos walk back in history.
     */
    restoredFrom: integer(),
    /** Older revisions squashed into this one (SB-D4). */
    squashed: integer().notNull().default(0),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.draftId, t.rev] }),
    foreignKey({
      name: "skill_draft_revisions_draft_fk",
      columns: [t.teamId, t.draftId],
      foreignColumns: [skillDrafts.teamId, skillDrafts.id],
    }).onDelete("cascade"),
    // Break-glass user grants by author.
    index("skill_draft_revisions_author_idx").on(t.teamId, t.authorUserId),
    check("skill_draft_revisions_rev_positive", sql`${t.rev} > 0`),
    check(
      "skill_draft_revisions_author",
      sql`${t.authorKind} IN (${list(SKILL_DRAFT_REVISION_AUTHORS)}) AND (${t.authorKind} = 'agent') = (${t.runId} IS NOT NULL)`,
    ),
    check(
      "skill_draft_revisions_summary",
      sql`char_length(${t.summary}) BETWEEN 1 AND ${sql.raw(String(SKILL_DRAFT_REVISION_SUMMARY_MAX))}`,
    ),
    check(
      "skill_draft_revisions_files",
      sql`jsonb_typeof(${t.files}) = 'array' AND jsonb_array_length(${t.files}) <= ${sql.raw(String(SKILL_DRAFT_MAX_FILES))} AND octet_length(${t.files}::text) <= ${sql.raw(String(FILES_MAX_BYTES))}`,
    ),
    check("skill_draft_revisions_squashed", sql`${t.squashed} >= 0`),
    check(
      "skill_draft_revisions_restored_from",
      sql`${t.restoredFrom} IS NULL OR (${t.restoredFrom} > 0 AND ${t.restoredFrom} < ${t.rev})`,
    ),
  ],
);

/**
 * Team table: one content of a draft's revisions and queued edits, by its SHA-256 (stored once per
 * draft). Exactly one of `text_content` (valid UTF-8 without NUL) and `bytes` is set, as for
 * skill_draft_files. Written once; removed when no kept revision or queued edit names it.
 */
export const skillDraftBlobs = pgTable(
  "skill_draft_blobs",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    draftId: uuid().notNull(),
    sha256: text().notNull(),
    textContent: text(),
    bytes: bytea(),
    size: integer().notNull(),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.draftId, t.sha256] }),
    foreignKey({
      name: "skill_draft_blobs_draft_fk",
      columns: [t.teamId, t.draftId],
      foreignColumns: [skillDrafts.teamId, skillDrafts.id],
    }).onDelete("cascade"),
    check("skill_draft_blobs_sha256", sql`${t.sha256} ~ ${sql.raw(SHA256)}`),
    check("skill_draft_blobs_one_content", sql`(${t.textContent} IS NULL) <> (${t.bytes} IS NULL)`),
    check(
      "skill_draft_blobs_size",
      sql`${t.size} = COALESCE(octet_length(${t.textContent}), octet_length(${t.bytes})) AND ${t.size} <= ${sql.raw(String(SKILL_DRAFT_MAX_BYTES))}`,
    ),
  ],
);

/**
 * Team table: a builder edit held while an agent turn holds the draft (SB-10), one per path (a
 * later edit of the same path replaces it). `sha256` names the new content in skill_draft_blobs;
 * null deletes the file. Applied on top, as one member revision per author, when the turn ends.
 */
export const skillDraftQueuedEdits = pgTable(
  "skill_draft_queued_edits",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    draftId: uuid().notNull(),
    path: text().notNull(),
    sha256: text(),
    authorUserId: uuid()
      .notNull()
      .references(() => users.id),
    queuedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.draftId, t.path] }),
    foreignKey({
      name: "skill_draft_queued_edits_draft_fk",
      columns: [t.teamId, t.draftId],
      foreignColumns: [skillDrafts.teamId, skillDrafts.id],
    }).onDelete("cascade"),
    // The content stays while an edit waits for it (a blob sweep can't take it).
    foreignKey({
      name: "skill_draft_queued_edits_blob_fk",
      columns: [t.teamId, t.draftId, t.sha256],
      foreignColumns: [skillDraftBlobs.teamId, skillDraftBlobs.draftId, skillDraftBlobs.sha256],
    }),
    // Break-glass user grants by author.
    index("skill_draft_queued_edits_author_idx").on(t.teamId, t.authorUserId),
    check(
      "skill_draft_queued_edits_path_size",
      sql`octet_length(${t.path}) BETWEEN 1 AND ${sql.raw(String(PATH_MAX_BYTES))}`,
    ),
    check(
      "skill_draft_queued_edits_sha256",
      sql`${t.sha256} IS NULL OR ${t.sha256} ~ ${sql.raw(SHA256)}`,
    ),
  ],
);
