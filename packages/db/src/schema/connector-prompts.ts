import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type {
  ConnectorPromptDefinition,
  ConnectorPromptState,
  ProposedConnectorPrompt,
} from "../connectors/prompts.js";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";

/**
 * Site-wide (†): the prompts a connector lists (MCP prompts as slash commands, KOBE-988; D27 as
 * amended 2026-12-19). The refresh lists them through mcp-proxy with the connector's probe
 * credential and pins each one by its definition (name, title, description, arguments), hashed
 * by Kaiju. Only a Site admin's approval makes a prompt usable, and only in Workspaces whose
 * admins enabled it (`team_connectors.enabled_prompts`). No prompt text lives here (it depends on
 * the arguments and is fetched when a member uses the prompt). Like `connector_ui_resources`, a
 * drifted row keeps the approved definition and carries the live one in `proposed`; no team data;
 * deleting the connector deletes its rows.
 */
export const connectorPrompts = pgTable(
  "connector_prompts",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** The prompt's name on the connector (its identity there). */
    name: text().notNull(),
    /** The pinned definition: the approved one, else the one last listed. */
    definition: jsonb().$type<ConnectorPromptDefinition>().notNull(),
    /** SHA-256 (hex) of `definition`'s canonical JSON, computed by Kaiju. */
    pinnedHash: text().notNull(),
    state: text().$type<ConnectorPromptState>().notNull().default("proposed"),
    /** On a drifted row: the live definition awaiting review. */
    proposed: jsonb().$type<ProposedConnectorPrompt>(),
    /** The Site admin who approved (or rejected) the pinned definition. */
    reviewedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp({ withTimezone: true }),
    /** The last listing that had it. */
    listedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("connector_prompts_connector_name").on(t.connectorId, t.name),
    check(
      "connector_prompts_name",
      sql`char_length(${t.name}) BETWEEN 1 AND 128 AND ${t.name} ~ '^[!-~]+$'`,
    ),
    check(
      "connector_prompts_definition",
      sql`jsonb_typeof(${t.definition}) = 'object' AND octet_length(${t.definition}::text) <= 262144`,
    ),
    check("connector_prompts_pinned_hash", sql`${t.pinnedHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "connector_prompts_state",
      sql`${t.state} IN ('proposed', 'approved', 'drifted', 'rejected')`,
    ),
    check(
      "connector_prompts_proposed",
      sql`(${t.proposed} IS NULL) = (${t.state} <> 'drifted') AND (${t.proposed} IS NULL OR jsonb_typeof(${t.proposed}) = 'object')`,
    ),
    // Nothing a Site admin never reviewed is approved (or drifted from an approval).
    check(
      "connector_prompts_reviewed",
      sql`${t.state} NOT IN ('approved', 'drifted', 'rejected') OR ${t.reviewedAt} IS NOT NULL`,
    ),
  ],
);
