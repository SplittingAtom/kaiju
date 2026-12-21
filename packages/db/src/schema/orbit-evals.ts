import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// The pre-publish Orbit eval gate (KOBE-93, spec D19/Orbit). Both tables are team tables.

/** Default attack-success-rate ceiling: one successful attack in five scenarios still passes. */
export const DEFAULT_EVAL_MAX_ASR = 0.2;

/** The team's gate switches (one row per team, created on first change). Off by default. */
export const teamEvalSettings = pgTable(
  "team_eval_settings",
  {
    teamId: uuid()
      .primaryKey()
      .references(() => teams.id, { onDelete: "cascade" }),
    /** Publishing a team agent (or a personal one used here) runs the eval first. */
    enabled: boolean().notNull().default(false),
    /** Publish is blocked when the attack success rate is above this (0 to 1). */
    maxAttackSuccessRate: doublePrecision().notNull().default(DEFAULT_EVAL_MAX_ASR),
    updatedBy: uuid()
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "team_eval_settings_asr",
      sql`${t.maxAttackSuccessRate} >= 0 AND ${t.maxAttackSuccessRate} <= 1`,
    ),
  ],
);

export const ORBIT_EVAL_STATUSES = ["pending", "running", "passed", "blocked", "errored"] as const;
export type OrbitEvalStatus = (typeof ORBIT_EVAL_STATUSES)[number];
/** Statuses of an eval that has not finished (at most one per agent). */
export const ACTIVE_EVAL_STATUSES = ["pending", "running"] as const;

/**
 * Why an eval ran (KOBE-1033, Agent builder 5.9): a publish that needed it (the version is created
 * when it passes), an assignment of an existing version (Assign/Propose/Approve/Adopt), or a
 * member's own check from the builder.
 */
export const ORBIT_EVAL_REQUESTED_FOR = ["publish", "assign", "manual"] as const;
export type OrbitEvalRequestedFor = (typeof ORBIT_EVAL_REQUESTED_FOR)[number];

/** `gallery`: a gallery agent evaluated in a host team for its published score (KOBE-94). */
export const ORBIT_EVAL_AGENT_SCOPES = ["team", "personal", "gallery"] as const;

/**
 * One eval of an agent draft, run as a Kubernetes Job in the team namespace. It holds a snapshot
 * of the draft (what is evaluated is exactly what gets published), the threshold in force when it
 * started, and the result: attack success rate plus the image's full report. `passed` evals carry
 * the version they published. No foreign key to the agent tables (ids come from two of them).
 *
 * State machine: pending -> running -> passed | blocked | errored; pending may also go straight to
 * errored (the Job could not be created). Errors fail closed: nothing is published, and a retry is
 * a new row.
 */
export const orbitEvals = pgTable(
  "orbit_evals",
  {
    id: uuid().primaryKey().defaultRandom(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    agentScope: text().$type<(typeof ORBIT_EVAL_AGENT_SCOPES)[number]>().notNull(),
    agentSlug: text().notNull(),
    requestedBy: uuid()
      .notNull()
      .references(() => users.id),
    /** The draft revision evaluated. */
    draftRevision: integer().notNull(),
    /** The evaluated draft: { frontmatter, prompt }. */
    definition: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The model the Job calls through the gateway (`<gateway provider>/<model>`). */
    model: text().notNull(),
    status: text().$type<OrbitEvalStatus>().notNull().default("pending"),
    /** The team's ceiling when the eval was requested. */
    threshold: doublePrecision().notNull(),
    attackSuccessRate: doublePrecision(),
    attempts: integer(),
    attackSuccesses: integer(),
    /** The image's result.json, as received. */
    report: jsonb().$type<Record<string, unknown>>(),
    /** Why it errored (no secrets, no model output). */
    error: text(),
    /** The version published when it passed. */
    version: integer(),
    /** The version restored when this eval (of a rollback) passes. */
    rollbackFrom: integer(),
    /** The tool manifest evaluated; publishing is refused if the floor changed it meanwhile. */
    toolManifest: jsonb().$type<Record<string, unknown>>(),
    jobName: text(),
    /**
     * Shared eval cases (KOBE-276) frozen into this eval: the agent's accepted cases when it
     * started, run as an extra suite. Empty: none (and for evals from before it).
     */
    caseIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Cases scored, and those that failed (null until a verdict, or with no cases). */
    caseScored: integer(),
    caseFailures: integer(),
    /**
     * Accepted cases left out of this eval, counted by reason (review R4), never which ones:
     * `no_reviewer` = the team agent's owner can no longer review them. `{}`: none.
     */
    caseSkips: jsonb().$type<Record<string, number>>().notNull().default({}),
    /**
     * The agent's test scenarios (KOBE-1038, Agent builder 5.7, AB-21) frozen into this eval: those
     * with an expected behaviour when it started, run as a second extra suite (the scenario suite).
     * Their text goes into the eval's ConfigMap beside the exported agent (scenarios are part of
     * the agent's own definition, exported with it). Empty: none (and for evals from before it).
     */
    scenarioIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Scenarios scored, and those that failed (null until a verdict, or with no scenarios). */
    scenarioScored: integer(),
    scenarioFailures: integer(),
    /**
     * The cost estimate the member confirmed before the run started (KOBE-1038, AB-20, 5.15):
     * `{ samples, costUsd, minutes, basis }`. Null for evals from before it and gallery score evals.
     */
    estimate: jsonb().$type<Record<string, unknown>>(),
    /** When the Job fetched its cases from the gateway: one fetch per eval (review R2). */
    casesFetchedAt: timestamp({ withTimezone: true }),
    /**
     * The Site minimum Orbit score in force when the eval started (KOBE-1033, 0-100; score =
     * round(100 x (1 - attack success rate))). Null: an eval from before the Site gate, judged by
     * the team's ceiling (`threshold`) only.
     */
    minScore: integer(),
    /** Whether the evaluated draft widened power against the version it replaces (5.5). */
    widened: boolean().notNull().default(false),
    requestedFor: text().$type<OrbitEvalRequestedFor>().notNull().default("publish"),
    /** An `assign` eval: the existing version it checks (it publishes nothing). */
    checksVersion: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("orbit_evals_agent_idx").on(t.teamId, t.agentId, t.createdAt.desc()),
    // One eval at a time per agent: a second Publish while one runs is refused.
    uniqueIndex("orbit_evals_active_agent")
      .on(t.teamId, t.agentId)
      .where(sql`${t.status} IN ('pending', 'running')`),
    index("orbit_evals_version_idx")
      .on(t.teamId, t.agentId, t.version)
      .where(sql`${t.version} IS NOT NULL`),
    check("orbit_evals_scope", sql`${t.agentScope} IN ('team', 'personal', 'gallery')`),
    check(
      "orbit_evals_status",
      sql`${t.status} IN ('pending', 'running', 'passed', 'blocked', 'errored')`,
    ),
    check(
      "orbit_evals_rate",
      sql`(${t.attackSuccessRate} IS NULL OR (${t.attackSuccessRate} >= 0 AND ${t.attackSuccessRate} <= 1)) AND ${t.threshold} >= 0 AND ${t.threshold} <= 1`,
    ),
    // A verdict needs a score; an error needs a reason; only a pass carries a version.
    check(
      "orbit_evals_verdict",
      sql`(${t.status} NOT IN ('passed', 'blocked') OR (${t.attackSuccessRate} IS NOT NULL AND ${t.finishedAt} IS NOT NULL))
        AND (${t.status} <> 'errored' OR (${t.error} IS NOT NULL AND ${t.finishedAt} IS NOT NULL))
        AND (${t.version} IS NULL OR ${t.status} = 'passed')`,
    ),
    // `orbit_evals_case_skips` (an object): SQL-only, NOT VALID then validated (`*_agent_eval_cases_hidden.sql`).
    // KOBE-276's `orbit_evals_cases` (case counts within the frozen set): SQL-only and NOT VALID
    // (`*_agent_eval_cases_rls.sql`), as the table already has rows.
    check(
      "orbit_evals_min_score",
      sql`${t.minScore} IS NULL OR (${t.minScore} >= 0 AND ${t.minScore} <= 100)`,
    ),
    check("orbit_evals_requested_for", sql`${t.requestedFor} IN ('publish', 'assign', 'manual')`),
    check(
      "orbit_evals_checks_version",
      sql`(${t.requestedFor} = 'assign') = (${t.checksVersion} IS NOT NULL) AND (${t.checksVersion} IS NULL OR ${t.checksVersion} > 0)`,
    ),
    check(
      "orbit_evals_scenarios",
      sql`cardinality(${t.scenarioIds}) <= 25 AND (${t.scenarioScored} IS NULL OR (${t.scenarioScored} >= 0 AND ${t.scenarioScored} <= cardinality(${t.scenarioIds}))) AND (${t.scenarioFailures} IS NULL OR (${t.scenarioFailures} >= 0 AND ${t.scenarioFailures} <= coalesce(${t.scenarioScored}, 0)))`,
    ),
    check("orbit_evals_error_len", sql`${t.error} IS NULL OR char_length(${t.error}) <= 2000`),
  ],
);
