import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { skillDrafts } from "./skill-drafts.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

// Skill builder (KOBE-963, spec docs/specs/skill-builder.md SB-10; KOBE-962 review L5): "the agent
// is told what changed" is per conversation. The revision of a draft the agent in one conversation
// last saw (it read or edited the draft there, or a run start of that conversation carried the
// members' changes), so a second conversation on the same draft still gets its own note. Replaced
// the per-draft `skill_drafts.agent_told_rev` (dropped by KOBE-969).
//
// Team table: team_id NOT NULL, ENABLE + FORCE RLS with the canonical policy (custom migration
// `*_skill_draft_thread_told_rls.sql`). No break-glass read: it holds a revision number, no
// content. Goes with its draft or its thread (cascade).

export const skillDraftThreadTold = pgTable(
  "skill_draft_thread_told",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    draftId: uuid().notNull(),
    threadId: uuid().notNull(),
    /** The draft revision the agent in this conversation last saw (it never goes back). */
    toldRev: integer().notNull(),
    toldAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.draftId, t.threadId] }),
    foreignKey({
      name: "skill_draft_thread_told_draft_fk",
      columns: [t.teamId, t.draftId],
      foreignColumns: [skillDrafts.teamId, skillDrafts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "skill_draft_thread_told_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    // A deleted conversation's rows go by this key (the cascade looks them up by thread).
    index("skill_draft_thread_told_thread_idx").on(t.teamId, t.threadId),
    check("skill_draft_thread_told_rev", sql`${t.toldRev} >= 0`),
  ],
);
