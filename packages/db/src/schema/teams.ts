import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";

/**
 * A Workspace's lifecycle (KOBE-788, spec delete-workspace §5.1, D2): `active`, then after an
 * approved request `pending_deletion` (the 30-day grace period), `deleting` (the deletion job) and
 * `deleted` (the tombstone; the row is never deleted, D3). The `teams_deletion_guard` trigger
 * allows only these steps in this order (and cancel back to `active` from `pending_deletion`).
 */
export const TEAM_STATES = ["active", "pending_deletion", "deleting", "deleted"] as const;
export type TeamState = (typeof TEAM_STATES)[number];

/**
 * Who may delete a Workspace (§5.2, D22): a Site admin requests and a second approves (a
 * single-admin Site self-approves, flagged), or the Site owner alone. Stored on each request.
 */
export const WORKSPACE_DELETION_RULES = ["two_admins", "owner_only"] as const;
export type WorkspaceDeletionRule = (typeof WORKSPACE_DELETION_RULES)[number];

export const WORKSPACE_DELETION_REASON_MAX = 2000;

/** Site-wide. A team's slug names its sandbox namespace `<prefix><slug>` (≤ 63 chars). */
export const teams = pgTable(
  "teams",
  {
    id: uuid().primaryKey().defaultRandom(),
    slug: text().notNull().unique(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * The Site's Registry team (KOBE-330 review, coordinator decision): a dedicated team Kaiju
     * creates for the Registry, set at creation and never changed (trigger, 0160). Only such a
     * team can be the Registry team, so the Skill reviewer grant never adds anyone to an
     * ordinary team. At most one.
     */
    registry: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // ── deletion (KOBE-788, spec delete-workspace §5.1); every field is checked and stamped by
    // the teams_deletion_guard trigger, which is the boundary (the app role keeps UPDATE).
    state: text().$type<TeamState>().notNull().default("active"),
    /** A request while `state` is still `active`; cleared again by a denial or withdrawal. */
    deletionRequestedBy: uuid().references(() => users.id),
    deletionRequestedAt: timestamp({ withTimezone: true }),
    deletionReason: text(),
    /** The approval rule in force when the request was made (§5.2); later changes don't apply. */
    deletionRule: text().$type<WorkspaceDeletionRule>(),
    deletionApprovedBy: uuid().references(() => users.id),
    deletionApprovedAt: timestamp({ withTimezone: true }),
    /** Rule `two_admins` on a single-admin Site: the requester approved their own request. */
    deletionSelfApproved: boolean().notNull().default(false),
    /** End of the grace period: approval + 30 days (fixed, Q1). */
    deleteAfter: timestamp({ withTimezone: true }),
    /** The renewed confirmation after a legal hold was released (§5.6); null until then. */
    deletionConfirmedBy: uuid().references(() => users.id),
    deletionConfirmedAt: timestamp({ withTimezone: true }),
    deletionStartedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    /** The deletion job's step, cursor, counts and last error (DW-6). */
    deletionProgress: jsonb().$type<Record<string, unknown>>(),
    /** What the tombstone keeps: totals per area (§5.14, DW-9). */
    deletionSummary: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [
    check("teams_slug_format", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'`),
    uniqueIndex("teams_registry_uq")
      .on(t.registry)
      .where(sql`${t.registry}`),
    check("teams_state", sql`${t.state} IN ('active', 'pending_deletion', 'deleting', 'deleted')`),
    check("teams_deletion_rule", sql`${t.deletionRule} IN ('two_admins', 'owner_only')`),
    check(
      "teams_deletion_reason",
      sql`${t.deletionReason} IS NULL OR (btrim(${t.deletionReason}) <> '' AND char_length(${t.deletionReason}) <= ${sql.raw(String(WORKSPACE_DELETION_REASON_MAX))})`,
    ),
  ],
);
