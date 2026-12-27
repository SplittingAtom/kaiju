import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type {
  ConnectorResourceTemplateDefinition,
  ConnectorResourceTemplateState,
  ProposedResourceTemplate,
} from "../connectors/resources.js";
import { users } from "./auth.js";
import { connectors } from "./connectors.js";

/**
 * Site-wide (†): the resource templates a connector lists (KOBE-1119, RS-1; spec
 * connector-resources §4.1, CR-2). The refresh lists them through mcp-proxy with the connector's
 * probe credential and pins each one by its definition (uriTemplate, name, title, description,
 * mimeType), hashed by Kaiju. New templates wait (`pending`); a changed approved one is
 * `disabled` with the live definition in `proposed` until a Site admin approves it again. Listed
 * resources are not pinned (they are data). No team data; `ui://` templates never land here
 * (KOBE-433 keeps them); deleting the connector deletes its rows.
 */
export const connectorResourceTemplates = pgTable(
  "connector_resource_templates",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** The template's RFC 6570 URI template (its identity on the connector). */
    uriTemplate: text().notNull(),
    /** The pinned definition: the approved one, else the one last listed. */
    definition: jsonb().$type<ConnectorResourceTemplateDefinition>().notNull(),
    /** SHA-256 (hex) of `definition`'s canonical JSON, computed by Kaiju. */
    pinnedHash: text().notNull(),
    state: text().$type<ConnectorResourceTemplateState>().notNull().default("pending"),
    /** On a disabled row that drifted: the live definition awaiting review. */
    proposed: jsonb().$type<ProposedResourceTemplate>(),
    /** The Site admin who approved the pinned definition. */
    approvedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp({ withTimezone: true }),
    /** The last listing that had it. */
    listedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("connector_resource_templates_connector_uri").on(t.connectorId, t.uriTemplate),
    check(
      "connector_resource_templates_uri",
      sql`octet_length(${t.uriTemplate}) BETWEEN 1 AND 2048 AND ${t.uriTemplate} !~ '[[:cntrl:]]' AND lower(${t.uriTemplate}) NOT LIKE 'ui:%'`,
    ),
    check(
      "connector_resource_templates_definition",
      sql`jsonb_typeof(${t.definition}) = 'object' AND octet_length(${t.definition}::text) <= 32768`,
    ),
    check("connector_resource_templates_pinned_hash", sql`${t.pinnedHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "connector_resource_templates_state",
      sql`${t.state} IN ('pending', 'approved', 'disabled')`,
    ),
    // Only a disabled row carries a proposal (the live definition of a drifted approval).
    check(
      "connector_resource_templates_proposed",
      sql`${t.proposed} IS NULL OR (${t.state} = 'disabled' AND jsonb_typeof(${t.proposed}) = 'object' AND octet_length(${t.proposed}::text) <= 32768)`,
    ),
    // Nothing a Site admin never approved is approved.
    check(
      "connector_resource_templates_approved",
      sql`${t.state} <> 'approved' OR ${t.approvedAt} IS NOT NULL`,
    ),
  ],
);
