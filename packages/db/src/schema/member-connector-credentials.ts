import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import {
  CONNECTOR_GRANT_HINT_MAX,
  CONNECTOR_GRANT_SEALED_MAX,
  STEP_UP_SCOPE_MAX,
  type ConnectorGrantKind,
} from "./connector-grants.js";
import { connectors } from "./connectors.js";

/**
 * User table (KOBE-934, docs/specs/site-member-credentials.md): a member's own credential for a
 * `member`-mode connector, set once for the whole Site and used in every Workspace that enables the
 * connector, unless that Workspace has its own grant for them (`connector_grants`) or turned
 * `team_connectors.member_site_credentials` off. Not a team table: RLS confines every row to the
 * member set by `withUser()` (`kaiju.user_id`), never another member, a Workspace admin or a Site
 * admin. The secret is stored only as KOBE-107 envelope text bound to user + connector; no API
 * returns it (the owner sees `hint`).
 */
export const memberConnectorCredentials = pgTable(
  "member_connector_credentials",
  {
    /** The owner: only this member's runs ever get it attached; the RLS key. */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectorId: uuid()
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    kind: text().$type<ConnectorGrantKind>().notNull().default("api_key"),
    /** KOBE-107 envelope text (`e1.` prefix); the plaintext never reaches Postgres. */
    sealed: text().notNull(),
    /** KEK id of `sealed` (`Envelope.keyIdOf`), so a rotation sweep can find stale rows. */
    keyId: text().notNull(),
    /** Masked display hint (last characters only), safe to show the owner. */
    hint: text().notNull(),
    /**
     * SHA-256 (hex) of the connector URL the credential was set for: it counts and opens only
     * while the connector still has that URL (the KOBE-303 rule), so a URL change by any path
     * never sends it to another server.
     */
    urlSha256: text().notNull(),
    /** Access-token expiry for `oauth` credentials (null for API keys); not secret. */
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** OAuth refresh lease (KOBE-778), as on `connector_grants`. Not secret. */
    refreshLeaseUntil: timestamp({ withTimezone: true }),
    /** Random id of the refresh holding the lease; only it may write the result or drop the row. */
    refreshLeaseOwner: uuid(),
    /** OAuth step-up scopes still to ask for (KOBE-1014), as on `connector_grants`. Not secret. */
    stepUpScope: text(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.connectorId] }),
    check(
      "member_connector_credentials_step_up_scope",
      sql`char_length(${t.stepUpScope}) <= ${sql.raw(String(STEP_UP_SCOPE_MAX))}`,
    ),
    check("member_connector_credentials_kind", sql`${t.kind} IN ('api_key', 'oauth')`),
    check(
      "member_connector_credentials_sealed",
      sql`${t.sealed} ~ '^e1\\.[A-Za-z0-9_.-]+$' AND char_length(${t.sealed}) <= ${sql.raw(String(CONNECTOR_GRANT_SEALED_MAX))}`,
    ),
    check("member_connector_credentials_key_id", sql`char_length(${t.keyId}) BETWEEN 1 AND 64`),
    check(
      "member_connector_credentials_hint",
      sql`char_length(${t.hint}) <= ${sql.raw(String(CONNECTOR_GRANT_HINT_MAX))}`,
    ),
    check("member_connector_credentials_url_sha256", sql`${t.urlSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
