import { AGENT_QUESTION_ANSWERED_BY, AGENT_QUESTION_STATUSES } from "@kaiju/protocol";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { runs } from "./runs.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

export type AgentQuestionStatus = (typeof AGENT_QUESTION_STATUSES)[number];
export type AgentQuestionAnsweredBy = (typeof AGENT_QUESTION_ANSWERED_BY)[number];

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * Team table (KOBE-1167, AU-1; docs/specs/ask-user.md §5): the questions an agent asked the run's
 * member with `ask_user`. The row is the card the conversation shows, what the tool polls (AU-2)
 * and the member's answers. Unlike a connector's answers (`mcp_elicitations`), `answers` are kept:
 * they are conversation content (in the tool result and the session too), and the card shows them
 * on reload. Rows follow their run and thread (Workspace deletion and retention included). The
 * audit log records status and counts only, never `request` or `answers` (AU-13).
 */
export const agentQuestions = pgTable(
  "agent_questions",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    runId: uuid().notNull(),
    threadId: uuid().notNull(),
    /** The run's member: the only person who may answer (AU-10). */
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** Pi's tool call id of the `ask_user` call (a re-sent create finds the same row). */
    toolCallId: text().notNull(),
    /** The checked tool input (`askUserInputSchema`, defaults applied): title and questions. */
    request: jsonb().$type<Record<string, unknown>>().notNull(),
    status: text().$type<AgentQuestionStatus>().notNull().default("pending"),
    answeredBy: text().$type<AgentQuestionAnsweredBy>(),
    /** Why Kaiju declined it (`ASK_DECLINE_REASONS`). */
    reason: text(),
    /** The member who answered, skipped or replied. */
    decidedBy: uuid().references(() => users.id),
    /** `answered`: the answers keyed by question id (`askAnswersSchema`). */
    answers: jsonb().$type<Record<string, unknown>>(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp({ withTimezone: true }),
    /** The last `ask.poll` for this pending question; the sweep times out stranded ones. */
    lastPolledAt: timestamp({ withTimezone: true }),
    /**
     * KOBE-1169 (AU-4): the client key of the member's send that answered it `replied`, so a
     * resend of that request (same key, same thread) answers with the same result instead of
     * queuing the message again.
     */
    replyClientKey: text(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "agent_questions_run_fk",
      columns: [t.teamId, t.runId],
      foreignColumns: [runs.teamId, runs.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_questions_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    uniqueIndex("agent_questions_run_tool_call_uq").on(t.teamId, t.runId, t.toolCallId),
    index("agent_questions_thread_idx").on(t.teamId, t.threadId),
    uniqueIndex("agent_questions_reply_client_key_uq")
      .on(t.teamId, t.threadId, t.replyClientKey)
      .where(sql`${t.replyClientKey} IS NOT NULL`),
    // AU-8: one pending question per run (a parallel second call is declined `busy`).
    uniqueIndex("agent_questions_one_pending_uq")
      .on(t.teamId, t.runId)
      .where(sql`${t.status} = 'pending'`),
    // The timeout sweep's scan of pending questions.
    index("agent_questions_pending_idx")
      .on(t.teamId, t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    check("agent_questions_status", sql`${t.status} IN (${list(AGENT_QUESTION_STATUSES)})`),
    check(
      "agent_questions_answered_by",
      sql`${t.answeredBy} IS NULL OR ${t.answeredBy} IN (${list(AGENT_QUESTION_ANSWERED_BY)})`,
    ),
    check(
      "agent_questions_answered",
      sql`(${t.status} = 'pending') = (${t.answeredAt} IS NULL AND ${t.answeredBy} IS NULL)`,
    ),
    check(
      "agent_questions_decided_by",
      sql`(${t.answeredBy} IS NOT DISTINCT FROM 'member') = (${t.decidedBy} IS NOT NULL)`,
    ),
    // Each status with who resolves it (AGENT_QUESTION_RESOLVED_BY in @kaiju/protocol).
    check(
      "agent_questions_resolved_by",
      sql`CASE ${t.status}
        WHEN 'pending' THEN ${t.answeredBy} IS NULL
        WHEN 'timed_out' THEN ${t.answeredBy} IS NOT DISTINCT FROM 'timeout'
        WHEN 'declined' THEN ${t.answeredBy} IS NOT DISTINCT FROM 'kaiju'
        WHEN 'cancelled' THEN ${t.answeredBy} IS NOT DISTINCT FROM 'run_ended'
        ELSE ${t.answeredBy} IS NOT DISTINCT FROM 'member' END`,
    ),
    check("agent_questions_reason", sql`(${t.status} = 'declined') = (${t.reason} IS NOT NULL)`),
    check(
      "agent_questions_answers",
      sql`${t.answers} IS NULL OR (${t.status} = 'answered' AND jsonb_typeof(${t.answers}) = 'object')`,
    ),
    check("agent_questions_tool_call_id", sql`char_length(${t.toolCallId}) BETWEEN 1 AND 128`),
    check("agent_questions_request", sql`jsonb_typeof(${t.request}) = 'object'`),
    check(
      "agent_questions_reply_client_key",
      sql`${t.replyClientKey} IS NULL OR (${t.status} = 'replied' AND char_length(${t.replyClientKey}) BETWEEN 1 AND 128)`,
    ),
  ],
);
