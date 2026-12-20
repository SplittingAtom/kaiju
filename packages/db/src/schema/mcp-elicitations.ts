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
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";
import { runs } from "./runs.js";
import { teams } from "./teams.js";
import { threads } from "./threads.js";

/** `mcp_elicitations.status` (KOBE-986): pending until answered, then how. */
export const ELICITATION_STATUSES = ["pending", "accepted", "declined", "cancelled"] as const;
export type ElicitationStatus = (typeof ELICITATION_STATUSES)[number];
/** Who or what answered (`ELICITATION_ANSWERED_BY` in @kaiju/protocol). */
export const ELICITATION_ANSWERERS = ["member", "timeout", "run_ended", "kaiju", "rule"] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * Team table (KOBE-986, MCP-4): a connector's request for the member's input during a tool call
 * (an MCP 2026-07-28 `elicitation/create` inside an `input_required` answer). The row is the card
 * the conversation shows, the answer mcp-proxy collects, and the record that it was answered.
 * `content` holds an accepted answer only until the proxy collects it (`delivered_at`), then it is
 * cleared: answers are never kept. The audit log records the answer's existence, never `content`.
 */
export const mcpElicitations = pgTable(
  "mcp_elicitations",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    runId: uuid().notNull(),
    threadId: uuid().notNull(),
    /** The run's member: the only person who may answer. */
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** The sandbox whose call asked (the proxy polls with that sandbox's token). */
    sandboxId: text().notNull(),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** Pi's tool call id of the card it is shown on, and Pi's tool name. */
    toolCallId: text().notNull(),
    tool: text().notNull(),
    /** `form` or `url`. */
    mode: text().notNull(),
    /** What the card shows: message, fields or URL (no answer). */
    request: jsonb().$type<Record<string, unknown>>().notNull(),
    status: text().$type<ElicitationStatus>().notNull().default("pending"),
    answeredBy: text().$type<(typeof ELICITATION_ANSWERERS)[number]>(),
    /** Why Kaiju or a rule answered (`ELICITATION_REASONS`). */
    reason: text(),
    decidedBy: uuid().references(() => users.id),
    /** An accepted answer until mcp-proxy collected it; null afterwards. */
    content: jsonb().$type<Record<string, unknown>>(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    /** The last time mcp-proxy polled this pending request (KOBE-1025); null until its first poll. */
    proxyPolledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "mcp_elicitations_run_fk",
      columns: [t.teamId, t.runId],
      foreignColumns: [runs.teamId, runs.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mcp_elicitations_thread_fk",
      columns: [t.teamId, t.threadId],
      foreignColumns: [threads.teamId, threads.id],
    }).onDelete("cascade"),
    index("mcp_elicitations_run_idx").on(t.teamId, t.runId),
    index("mcp_elicitations_thread_idx").on(t.teamId, t.threadId),
    index("mcp_elicitations_connector_idx").on(t.connectorId),
    check("mcp_elicitations_mode", sql`${t.mode} IN ('form', 'url')`),
    check("mcp_elicitations_status", sql`${t.status} IN (${list(ELICITATION_STATUSES)})`),
    check(
      "mcp_elicitations_answered_by",
      sql`${t.answeredBy} IS NULL OR ${t.answeredBy} IN (${list(ELICITATION_ANSWERERS)})`,
    ),
    check(
      "mcp_elicitations_answered",
      sql`(${t.status} = 'pending') = (${t.answeredAt} IS NULL AND ${t.answeredBy} IS NULL)`,
    ),
    check(
      "mcp_elicitations_decided_by",
      sql`(${t.answeredBy} = 'member') = (${t.decidedBy} IS NOT NULL)`,
    ),
    check(
      "mcp_elicitations_content",
      sql`${t.content} IS NULL OR (${t.status} = 'accepted' AND jsonb_typeof(${t.content}) = 'object')`,
    ),
    check("mcp_elicitations_tool_call_id", sql`char_length(${t.toolCallId}) BETWEEN 1 AND 128`),
    check("mcp_elicitations_tool", sql`char_length(${t.tool}) BETWEEN 1 AND 256`),
    check("mcp_elicitations_request", sql`jsonb_typeof(${t.request}) = 'object'`),
  ],
);
