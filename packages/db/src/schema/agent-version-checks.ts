import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { siteAgentVersions, teamAgentVersions } from "./agents.js";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// Agent builder AGB-4 (KOBE-1033, spec docs/specs/agent-builder.md 5.9, 6.1): the Orbit check of a
// published agent version. Publishing writes one row in the same transaction as the version:
// `passed` (a fresh Orbit eval at or above the Site minimum), `not_evaluated` (Orbit was not
// required: a text-only change that reaches only its owner), or `overridden` (a Site admin
// published below the minimum with a reason). A later Orbit run of the version for an assignment
// (5.9 Assignment) appends a `passed` row with basis `assign`; an adopted copy carries its source's.
// Rows are never changed (a trigger refuses UPDATE) and go with their version.
//
// Tenancy follows the version (choice 1): team agents' checks in the team table (RLS, canonical
// policy, custom migration `*_agent_version_checks_rls.sql`); personal and gallery agents' in the
// site-wide twin (no team data: the eval's team is an id only, as a note of where it ran).

export const AGENT_VERSION_CHECK_STATUSES = ["passed", "not_evaluated", "overridden"] as const;
export type AgentVersionCheckStatus = (typeof AGENT_VERSION_CHECK_STATUSES)[number];
/** What wrote the row: the publish itself, a rollback, an assignment's Orbit run, an adopt copy. */
export const AGENT_VERSION_CHECK_BASES = ["publish", "rollback", "assign", "adopt"] as const;
export type AgentVersionCheckBasis = (typeof AGENT_VERSION_CHECK_BASES)[number];
/** A Site admin's override reason. */
export const AGENT_ORBIT_OVERRIDE_REASON_MAX = 500;
const SUMMARY_MAX_BYTES = 16 * 1024;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

const checkColumns = () => ({
  id: uuid().notNull().defaultRandom(),
  agentId: uuid().notNull(),
  version: integer().notNull(),
  status: text().$type<AgentVersionCheckStatus>().notNull(),
  basis: text().$type<AgentVersionCheckBasis>().notNull().default("publish"),
  /** The Orbit eval behind a `passed` row (or the one an override overrode), and its team. */
  evalId: uuid(),
  evalTeamId: uuid(),
  /** round(100 x (1 - attack success rate)) of that eval. */
  score: integer(),
  /** The Site minimum in force when the row was written. */
  minScore: integer(),
  /** Whether the version widened power against the one it replaced (5.5). */
  widened: boolean().notNull().default(false),
  /** The classifier's per-setting summary (setting names and items, never prompt text). */
  summary: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  overrideBy: uuid().references(() => users.id),
  overrideReason: text(),
  createdBy: uuid().references(() => users.id),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

type CheckTable = Record<
  "status" | "basis" | "evalId" | "score" | "minScore" | "summary" | "overrideBy",
  AnyPgColumn
> & { overrideReason: AnyPgColumn };

const checkChecks = (name: string, t: CheckTable): ReturnType<typeof check>[] => {
  const bounded = (col: AnyPgColumn): SQL => sql`${col} IS NULL OR (${col} >= 0 AND ${col} <= 100)`;
  return [
    check(`${name}_status`, sql`${t.status} IN (${list(AGENT_VERSION_CHECK_STATUSES)})`),
    check(`${name}_basis`, sql`${t.basis} IN (${list(AGENT_VERSION_CHECK_BASES)})`),
    check(`${name}_score`, bounded(t.score)),
    check(`${name}_min_score`, bounded(t.minScore)),
    // A pass names its eval, score and minimum; an override its admin and reason; only an
    // override has a reason.
    check(
      `${name}_shape`,
      sql`(${t.status} <> 'passed' OR (${t.evalId} IS NOT NULL AND ${t.score} IS NOT NULL AND ${t.minScore} IS NOT NULL))
        AND ((${t.status} = 'overridden') = (${t.overrideBy} IS NOT NULL AND ${t.overrideReason} IS NOT NULL))`,
    ),
    check(
      `${name}_reason_len`,
      sql`${t.overrideReason} IS NULL OR char_length(${t.overrideReason}) BETWEEN 1 AND ${sql.raw(String(AGENT_ORBIT_OVERRIDE_REASON_MAX))}`,
    ),
    check(
      `${name}_summary_size`,
      sql`octet_length(${t.summary}::text) <= ${sql.raw(String(SUMMARY_MAX_BYTES))}`,
    ),
  ];
};

/** Team table: the checks of team agents' versions. */
export const teamAgentVersionChecks = pgTable(
  "team_agent_version_checks",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    ...checkColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "team_agent_version_checks_version_fk",
      columns: [t.teamId, t.agentId, t.version],
      foreignColumns: [
        teamAgentVersions.teamId,
        teamAgentVersions.agentId,
        teamAgentVersions.version,
      ],
    }).onDelete("cascade"),
    index("team_agent_version_checks_version_idx").on(t.teamId, t.agentId, t.version),
    // One publish (or rollback) check per version.
    uniqueIndex("team_agent_version_checks_publish")
      .on(t.teamId, t.agentId, t.version)
      .where(sql`${t.basis} IN ('publish', 'rollback', 'adopt')`),
    ...checkChecks("team_agent_version_checks", t),
  ],
);

/** Site-wide (†): the checks of personal and gallery agents' versions. */
export const siteAgentVersionChecks = pgTable(
  "site_agent_version_checks",
  {
    ...checkColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    foreignKey({
      name: "site_agent_version_checks_version_fk",
      columns: [t.agentId, t.version],
      foreignColumns: [siteAgentVersions.agentId, siteAgentVersions.version],
    }).onDelete("cascade"),
    index("site_agent_version_checks_version_idx").on(t.agentId, t.version),
    uniqueIndex("site_agent_version_checks_publish")
      .on(t.agentId, t.version)
      .where(sql`${t.basis} IN ('publish', 'rollback', 'adopt')`),
    ...checkChecks("site_agent_version_checks", t),
  ],
);
