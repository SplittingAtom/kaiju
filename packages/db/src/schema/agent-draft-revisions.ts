import { sql, type SQL } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { siteAgents, teamAgents, type AgentVersionMemorySetting } from "./agents.js";
import { users } from "./auth.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

// Agent builder AGB-1 (KOBE-1030, spec docs/specs/agent-builder.md 5.2, 6.1 rows 1-3 and 7): every
// change of an agent's draft is a revision (who: a member, or a member's agent in a run; a one-line
// summary; the fields it changed) holding the agent-level state after it (frontmatter, memory, the
// prompt by content hash), so Undo and restore can put back any kept revision. The last
// AGENT_DRAFT_REVISIONS_KEPT are kept; older ones are squashed into the oldest kept one. Member
// edits made while an agent turn holds the draft, and the agent's widening proposals waiting for a
// member's Confirm, are held changes, one per field and kind.
//
// Draft state follows the agent's tenancy (6.1, choice 1): team agents' in team tables (team_id
// NOT NULL, ENABLE + FORCE RLS with the canonical policy and a break-glass read like the skill
// builder's twins, custom migration `*_agent_draft_revisions_rls.sql`); personal and gallery
// agents' in site-wide tables beside `site_agents` (no team data, no team keys; the server confines
// personal rows to their owner as for `site_agents`). All go with their agent (cascade). Make
// team-owned (5.12) moves a personal draft's rows to the team tables in one transaction.

/** Revisions kept per draft; older ones are squashed into the oldest kept. */
export const AGENT_DRAFT_REVISIONS_KEPT = 100;
/** A revision's one-line summary. */
export const AGENT_DRAFT_REVISION_SUMMARY_MAX = 200;
/** Who made a revision: the member, or the member's agent in a run (`run_id`). */
export const AGENT_DRAFT_REVISION_AUTHORS = ["member", "agent"] as const;
export type AgentDraftRevisionAuthor = (typeof AGENT_DRAFT_REVISION_AUTHORS)[number];
/** A held change: a member edit during an agent turn, or an agent's widening proposal. */
export const AGENT_DRAFT_HELD_KINDS = ["queued", "widening"] as const;
export type AgentDraftHeldKind = (typeof AGENT_DRAFT_HELD_KINDS)[number];
/** Mirrors `AGENT_DRAFT_FIELDS` in @kaiju/agent-file (a server test keeps them equal). */
export const AGENT_DRAFT_FIELD_NAMES = [
  "name",
  "role",
  "description",
  "icon",
  "model",
  "skills",
  "connectors",
  "tools.allow",
  "tools.deny",
  "approval_mode",
  "codemode",
  "starters",
  "prompt",
  "memory",
] as const;
/** Mirrors `WIDENING_SETTINGS` in @kaiju/agent-file. */
export const AGENT_DRAFT_WIDENING_FIELDS = [
  "tools.allow",
  "tools.deny",
  "connectors",
  "approval_mode",
  "codemode",
  "memory",
] as const;

/** Mirrors the agent tables' frontmatter and prompt caps. */
const FRONTMATTER_MAX_BYTES = 32 * 1024;
const PROMPT_MAX_BYTES = 100 * 1024;
const CLASSIFICATION_MAX_BYTES = 16 * 1024;
const SCENARIOS_MAX_BYTES = 8 * 1024;
const SHA256 = "'^[0-9a-f]{64}$'";

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const ts = () => timestamp({ withTimezone: true });

const revisionColumns = () => ({
  agentId: uuid().notNull(),
  rev: integer().notNull(),
  authorKind: text().$type<AgentDraftRevisionAuthor>().notNull(),
  /** The member, or the member whose agent made it. Users are never deleted (NO ACTION). */
  authorUserId: uuid()
    .notNull()
    .references(() => users.id),
  /** The agent's run (no key: runs are purged by retention). */
  runId: uuid(),
  summary: text().notNull(),
  /** The draft fields this revision changed (`AGENT_DRAFT_FIELD_NAMES`). */
  fields: text().array().$type<string[]>().notNull(),
  frontmatter: jsonb().$type<Record<string, unknown>>().notNull(),
  /** The draft's memory setting after it (null: as the current version). */
  memory: text().$type<AgentVersionMemorySetting>(),
  /** The prompt after it, by its hash in the blobs table. */
  promptSha256: text().notNull(),
  /** Scenario ids → content hashes (Agent builder 5.7; AGB-3 fills it). */
  scenarios: jsonb().$type<Record<string, string>>().notNull().default({}),
  /** The revision whose state this one put back (a restore or an Undo); null for an edit. */
  restoredFrom: integer(),
  /** Older revisions squashed into this one. */
  squashed: integer().notNull().default(0),
  createdAt: ts().notNull().defaultNow(),
});

const revisionChecks = (
  name: string,
  t: {
    rev: AnyPgColumn;
    authorKind: AnyPgColumn;
    runId: AnyPgColumn;
    summary: AnyPgColumn;
    fields: AnyPgColumn;
    frontmatter: AnyPgColumn;
    memory: AnyPgColumn;
    promptSha256: AnyPgColumn;
    scenarios: AnyPgColumn;
    restoredFrom: AnyPgColumn;
    squashed: AnyPgColumn;
  },
) => [
  check(`${name}_rev_positive`, sql`${t.rev} > 0`),
  check(
    `${name}_author`,
    sql`${t.authorKind} IN (${list(AGENT_DRAFT_REVISION_AUTHORS)}) AND (${t.authorKind} = 'agent') = (${t.runId} IS NOT NULL)`,
  ),
  check(
    `${name}_summary`,
    sql`char_length(${t.summary}) BETWEEN 1 AND ${sql.raw(String(AGENT_DRAFT_REVISION_SUMMARY_MAX))}`,
  ),
  check(`${name}_fields`, sql`${t.fields} <@ ARRAY[${list(AGENT_DRAFT_FIELD_NAMES)}]::text[]`),
  check(
    `${name}_frontmatter`,
    sql`jsonb_typeof(${t.frontmatter}) = 'object' AND octet_length(${t.frontmatter}::text) <= ${sql.raw(String(FRONTMATTER_MAX_BYTES))}`,
  ),
  check(`${name}_memory`, sql`${t.memory} IS NULL OR ${t.memory} IN ('all', 'notes_only', 'off')`),
  check(`${name}_prompt_sha256`, sql`${t.promptSha256} ~ ${sql.raw(SHA256)}`),
  check(
    `${name}_scenarios`,
    sql`jsonb_typeof(${t.scenarios}) = 'object' AND octet_length(${t.scenarios}::text) <= ${sql.raw(String(SCENARIOS_MAX_BYTES))}`,
  ),
  check(`${name}_squashed`, sql`${t.squashed} >= 0`),
  check(
    `${name}_restored_from`,
    sql`${t.restoredFrom} IS NULL OR (${t.restoredFrom} > 0 AND ${t.restoredFrom} < ${t.rev})`,
  ),
];

const blobColumns = () => ({
  agentId: uuid().notNull(),
  sha256: text().notNull(),
  /** The prompt text (scenario texts join in AGB-3). */
  textContent: text().notNull(),
  size: integer().notNull(),
  createdAt: ts().notNull().defaultNow(),
});

const blobChecks = (
  name: string,
  t: { sha256: AnyPgColumn; textContent: AnyPgColumn; size: AnyPgColumn },
) => [
  check(`${name}_sha256`, sql`${t.sha256} ~ ${sql.raw(SHA256)}`),
  check(
    `${name}_size`,
    sql`${t.size} = octet_length(${t.textContent}) AND ${t.size} <= ${sql.raw(String(PROMPT_MAX_BYTES))}`,
  ),
];

const heldColumns = () => ({
  agentId: uuid().notNull(),
  /** The draft field (`AGENT_DRAFT_FIELD_NAMES`). */
  field: text().notNull(),
  kind: text().$type<AgentDraftHeldKind>().notNull(),
  /** The field's new value; null removes the key (memory: as the current version). Not prompt. */
  value: jsonb(),
  /** The prompt's new text by its hash in the blobs table (field `prompt` only). */
  valueSha256: text(),
  /** The member who made the edit, or whose agent proposed the widening. */
  authorUserId: uuid()
    .notNull()
    .references(() => users.id),
  /** The proposing agent's run (widening only). */
  runId: uuid(),
  /** The classifier's answer for this setting (widening only): what it adds and removes. */
  classification: jsonb().$type<Record<string, unknown>>(),
  createdAt: ts().notNull().defaultNow(),
});

const heldChecks = (
  name: string,
  t: {
    field: AnyPgColumn;
    kind: AnyPgColumn;
    value: AnyPgColumn;
    valueSha256: AnyPgColumn;
    runId: AnyPgColumn;
    classification: AnyPgColumn;
  },
): ReturnType<typeof check>[] => {
  const widening: SQL = sql`${t.kind} = 'widening'`;
  return [
    check(`${name}_kind`, sql`${t.kind} IN (${list(AGENT_DRAFT_HELD_KINDS)})`),
    check(`${name}_field`, sql`${t.field} IN (${list(AGENT_DRAFT_FIELD_NAMES)})`),
    // A widening is one of the widening settings, from an agent's run, with the classifier's answer.
    check(
      `${name}_widening`,
      sql`(${widening}) = (${t.runId} IS NOT NULL) AND (${widening}) = (${t.classification} IS NOT NULL) AND (NOT (${widening}) OR ${t.field} IN (${list(AGENT_DRAFT_WIDENING_FIELDS)}))`,
    ),
    check(
      `${name}_value`,
      sql`CASE WHEN ${t.field} = 'prompt' THEN ${t.value} IS NULL AND ${t.valueSha256} ~ ${sql.raw(SHA256)} ELSE ${t.valueSha256} IS NULL AND (${t.value} IS NULL OR octet_length(${t.value}::text) <= ${sql.raw(String(FRONTMATTER_MAX_BYTES))}) END`,
    ),
    check(
      `${name}_classification`,
      sql`${t.classification} IS NULL OR (jsonb_typeof(${t.classification}) = 'object' AND octet_length(${t.classification}::text) <= ${sql.raw(String(CLASSIFICATION_MAX_BYTES))})`,
    ),
  ];
};

/** Team table: one revision of a team agent's draft, by the draft revision it produced. */
export const teamAgentDraftRevisions = pgTable(
  "team_agent_draft_revisions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    ...revisionColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.agentId, t.rev] }),
    foreignKey({
      name: "team_agent_draft_revisions_agent_fk",
      columns: [t.teamId, t.agentId],
      foreignColumns: [teamAgents.teamId, teamAgents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "team_agent_draft_revisions_prompt_fk",
      columns: [t.teamId, t.agentId, t.promptSha256],
      foreignColumns: [
        teamAgentDraftBlobs.teamId,
        teamAgentDraftBlobs.agentId,
        teamAgentDraftBlobs.sha256,
      ],
    }),
    // Break-glass user grants by author.
    index("team_agent_draft_revisions_author_idx").on(t.teamId, t.authorUserId),
    ...revisionChecks("team_agent_draft_revisions", t),
  ],
);

/** Site-wide (†): one revision of a personal or gallery agent's draft. */
export const siteAgentDraftRevisions = pgTable(
  "site_agent_draft_revisions",
  revisionColumns(),
  (t) => [
    primaryKey({ columns: [t.agentId, t.rev] }),
    foreignKey({
      name: "site_agent_draft_revisions_agent_fk",
      columns: [t.agentId],
      foreignColumns: [siteAgents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "site_agent_draft_revisions_prompt_fk",
      columns: [t.agentId, t.promptSha256],
      foreignColumns: [siteAgentDraftBlobs.agentId, siteAgentDraftBlobs.sha256],
    }),
    ...revisionChecks("site_agent_draft_revisions", t),
  ],
);

/** Team table: a prompt text of a team agent's revisions and held changes, once per hash. */
export const teamAgentDraftBlobs = pgTable(
  "team_agent_draft_blobs",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    ...blobColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.agentId, t.sha256] }),
    foreignKey({
      name: "team_agent_draft_blobs_agent_fk",
      columns: [t.teamId, t.agentId],
      foreignColumns: [teamAgents.teamId, teamAgents.id],
    }).onDelete("cascade"),
    ...blobChecks("team_agent_draft_blobs", t),
  ],
);

/** Site-wide (†): a prompt text of a personal or gallery agent's revisions and held changes. */
export const siteAgentDraftBlobs = pgTable("site_agent_draft_blobs", blobColumns(), (t) => [
  primaryKey({ columns: [t.agentId, t.sha256] }),
  foreignKey({
    name: "site_agent_draft_blobs_agent_fk",
    columns: [t.agentId],
    foreignColumns: [siteAgents.id],
  }).onDelete("cascade"),
  ...blobChecks("site_agent_draft_blobs", t),
]);

/**
 * Team table: held changes of a team agent's draft, one per field and kind. `queued`: a member's
 * edit made while an agent turn held the draft, applied after it as one member revision per
 * author. `widening`: an agent's proposal that widens the agent (5.5), applied by a member's
 * Confirm or dropped by Dismiss; a newer proposal for the same setting replaces the older.
 */
export const teamAgentDraftHeldChanges = pgTable(
  "team_agent_draft_held_changes",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    ...heldColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.agentId, t.field, t.kind] }),
    foreignKey({
      name: "team_agent_draft_held_changes_agent_fk",
      columns: [t.teamId, t.agentId],
      foreignColumns: [teamAgents.teamId, teamAgents.id],
    }).onDelete("cascade"),
    // The prompt text stays while a change waits for it (a blob sweep can't take it).
    foreignKey({
      name: "team_agent_draft_held_changes_blob_fk",
      columns: [t.teamId, t.agentId, t.valueSha256],
      foreignColumns: [
        teamAgentDraftBlobs.teamId,
        teamAgentDraftBlobs.agentId,
        teamAgentDraftBlobs.sha256,
      ],
    }),
    // Break-glass user grants by author.
    index("team_agent_draft_held_changes_author_idx").on(t.teamId, t.authorUserId),
    ...heldChecks("team_agent_draft_held_changes", t),
  ],
);

/** Site-wide (†): held changes of a personal or gallery agent's draft. */
export const siteAgentDraftHeldChanges = pgTable(
  "site_agent_draft_held_changes",
  heldColumns(),
  (t) => [
    primaryKey({ columns: [t.agentId, t.field, t.kind] }),
    foreignKey({
      name: "site_agent_draft_held_changes_agent_fk",
      columns: [t.agentId],
      foreignColumns: [siteAgents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "site_agent_draft_held_changes_blob_fk",
      columns: [t.agentId, t.valueSha256],
      foreignColumns: [siteAgentDraftBlobs.agentId, siteAgentDraftBlobs.sha256],
    }),
    ...heldChecks("site_agent_draft_held_changes", t),
  ],
);

/**
 * Team table: the draft revision the agent in one conversation was last told (Agent builder 5.2,
 * the `skill_draft_thread_told` pattern), for any agent scope: agent ids are kept across Make
 * team-owned, so a row stays valid when a personal draft becomes a team draft. No key to the agent
 * tables (a personal agent is site-wide); goes with its conversation. No break-glass read: it
 * holds a revision number, no content.
 */
export const agentDraftThreadTold = pgTable(
  "agent_draft_thread_told",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    threadId: uuid().notNull(),
    /** The draft revision the agent in this conversation last saw (it never goes back). */
    toldRev: integer().notNull(),
    toldAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.agentId, t.threadId] }),
    foreignKey({
      name: "agent_draft_thread_told_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    index("agent_draft_thread_told_thread_idx").on(t.teamId, t.threadId),
    check("agent_draft_thread_told_rev", sql`${t.toldRev} >= 0`),
  ],
);
