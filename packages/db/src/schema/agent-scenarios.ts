import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { agentScope, siteAgents, teamAgents } from "./agents.js";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// Agent builder AGB-3 (KOBE-1032, spec docs/specs/agent-builder.md 5.7, 6.1 rows 4-6, AB-6,
// AB-21): an agent's test scenarios and the runs that execute them.
//
// Scenarios belong to the agent, not a version, and follow its tenancy (6.1, choice 1): a team
// agent's in the team table `team_agent_scenarios` (team_id NOT NULL, ENABLE + FORCE RLS with the
// canonical policy and a break-glass read, custom migration `*_agent_scenarios_rls.sql`), a
// personal or gallery agent's in the site-wide `site_agent_scenarios` beside `site_agents` (no team
// data, no team keys; the server confines personal rows to their owner as for `site_agents`). Both
// go with their agent (cascade). At most AGENT_SCENARIOS_MAX per agent (a trigger).
//
// Runs and their results hold team data (replies, tool calls), so they are always team tables of
// the Workspace that paid: `agent_scenario_runs` (one Run / Run all / Compare) and
// `agent_scenario_results` (one execution: a scenario on the draft or on the compared version).
// Like `orbit_evals`, a run has no key to the agent tables: it outlives the agent as history. Each
// execution is an eval thread (`threads.agent_scenario_run_id`) in its own ephemeral sandbox.

/** Scenarios per agent (spec 5.7). */
export const AGENT_SCENARIOS_MAX = 25;
export const AGENT_SCENARIO_TITLE_MAX = 200;
export const AGENT_SCENARIO_PROMPT_MAX = 8_000;
export const AGENT_SCENARIO_EXPECTED_MAX = 2_000;
/** A result's reply excerpt (bytes) and its judge reason (characters). */
export const AGENT_SCENARIO_REPLY_MAX_BYTES = 8_192;
export const AGENT_SCENARIO_REASON_MAX = 1_000;
/** Tool calls listed per result. */
export const AGENT_SCENARIO_TOOL_CALLS_MAX = 50;

export const AGENT_SCENARIO_RUN_STATES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "budget_stopped",
] as const;
export type AgentScenarioRunState = (typeof AGENT_SCENARIO_RUN_STATES)[number];
/** Where one execution is: waiting for a slot, its sandbox starting, its run, its judge, done. */
export const AGENT_SCENARIO_RESULT_STATES = [
  "queued",
  "starting",
  "running",
  "collecting",
  "done",
] as const;
export type AgentScenarioResultState = (typeof AGENT_SCENARIO_RESULT_STATES)[number];
/** Which side of a run an execution is: the draft, or the published version compared with it. */
export const AGENT_SCENARIO_SIDES = ["draft", "version"] as const;
export type AgentScenarioSide = (typeof AGENT_SCENARIO_SIDES)[number];
/** How a finished execution ended. */
export const AGENT_SCENARIO_OUTCOMES = ["completed", "failed", "timed_out", "error"] as const;
export type AgentScenarioOutcome = (typeof AGENT_SCENARIO_OUTCOMES)[number];
export const AGENT_SCENARIO_VERDICTS = ["pass", "fail"] as const;
export type AgentScenarioVerdict = (typeof AGENT_SCENARIO_VERDICTS)[number];
/** 25 scenarios, each on the draft and on the compared version. */
export const AGENT_SCENARIO_MAX_EXECUTIONS = AGENT_SCENARIOS_MAX * 2;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const ts = () => timestamp({ withTimezone: true });
const TERMINAL = list(["completed", "failed", "cancelled", "budget_stopped"]);

const scenarioColumns = () => ({
  id: uuid().notNull().defaultRandom(),
  agentId: uuid().notNull(),
  title: text().notNull(),
  prompt: text().notNull(),
  /** What a good reply does; the judge grades replies against it. Null: no verdict. */
  expected: text(),
  /** Order in the agent's list (0-based); ties break by creation. */
  position: integer().notNull().default(0),
  // Users are deactivated, never deleted (NO ACTION).
  createdBy: uuid()
    .notNull()
    .references(() => users.id),
  createdAt: ts().notNull().defaultNow(),
  updatedBy: uuid()
    .notNull()
    .references(() => users.id),
  updatedAt: ts().notNull().defaultNow(),
});

const scenarioChecks = (
  prefix: string,
  t: Record<"title" | "prompt" | "expected" | "position", AnyPgColumn>,
) => [
  check(
    `${prefix}_title`,
    sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(AGENT_SCENARIO_TITLE_MAX))}`,
  ),
  check(
    `${prefix}_prompt`,
    sql`char_length(${t.prompt}) BETWEEN 1 AND ${sql.raw(String(AGENT_SCENARIO_PROMPT_MAX))}`,
  ),
  check(
    `${prefix}_expected`,
    sql`${t.expected} IS NULL OR char_length(${t.expected}) BETWEEN 1 AND ${sql.raw(String(AGENT_SCENARIO_EXPECTED_MAX))}`,
  ),
  check(
    `${prefix}_position`,
    sql`${t.position} BETWEEN 0 AND ${sql.raw(String(AGENT_SCENARIOS_MAX - 1))}`,
  ),
];

/** Team table: a team agent's scenarios (cap and RLS in the custom migration). */
export const teamAgentScenarios = pgTable(
  "team_agent_scenarios",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    ...scenarioColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    foreignKey({
      name: "team_agent_scenarios_agent_fk",
      columns: [t.teamId, t.agentId],
      foreignColumns: [teamAgents.teamId, teamAgents.id],
    }).onDelete("cascade"),
    index("team_agent_scenarios_agent_idx").on(t.teamId, t.agentId, t.position),
    ...scenarioChecks("team_agent_scenarios", t),
  ],
);

/** Site-wide: a personal or gallery agent's scenarios (no team data; cap in the migration). */
export const siteAgentScenarios = pgTable(
  "site_agent_scenarios",
  {
    ...scenarioColumns(),
  },
  (t) => [
    primaryKey({ columns: [t.id] }),
    foreignKey({
      name: "site_agent_scenarios_agent_fk",
      columns: [t.agentId],
      foreignColumns: [siteAgents.id],
    }).onDelete("cascade"),
    index("site_agent_scenarios_agent_idx").on(t.agentId, t.position),
    ...scenarioChecks("site_agent_scenarios", t),
  ],
);

/** A scenario as a run froze it (the run keeps what it ran, whatever happens to the agent's). */
export interface FrozenAgentScenario {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
}

/**
 * Team table: one scenario run in this Workspace. `draft_revision` is the draft's revision when it
 * started (null: the draft is not a side); `compare_version` the published version it is compared
 * with (null: none). At least one side. Each execution records what it really ran (`tested`).
 */
export const agentScenarioRuns = pgTable(
  "agent_scenario_runs",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    agentScope: agentScope().notNull(),
    agentId: uuid().notNull(),
    requestedBy: uuid()
      .notNull()
      .references(() => users.id),
    draftRevision: integer(),
    compareVersion: integer(),
    status: text().$type<AgentScenarioRunState>().notNull().default("queued"),
    /** Frozen copies of the scenarios run (`FrozenAgentScenario[]`). */
    scenarios: jsonb().$type<FrozenAgentScenario[]>().notNull(),
    /** The estimate the member confirmed before Run (AB-20). */
    estimate: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The model each side runs on: `{ draft?: alias, version?: alias }`. */
    models: jsonb().$type<Record<string, string>>().notNull(),
    /** The judge chosen at start; null when no scenario has an expected behaviour. */
    judgeModel: jsonb().$type<Record<string, unknown>>(),
    progressTotal: integer().notNull(),
    progressDone: integer().notNull().default(0),
    /** Pass/fail counts, tokens and cost once completed. */
    totals: jsonb().$type<Record<string, unknown>>(),
    failure: jsonb().$type<Record<string, unknown>>(),
    cancelRequestedAt: ts(),
    startedAt: ts().notNull().defaultNow(),
    finishedAt: ts(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.id] }),
    index("agent_scenario_runs_agent_idx").on(t.teamId, t.agentScope, t.agentId, t.startedAt),
    index("agent_scenario_runs_open_idx")
      .on(t.teamId, t.startedAt)
      .where(sql`${t.status} IN ('queued', 'running')`),
    index("agent_scenario_runs_requester_idx").on(t.teamId, t.requestedBy),
    check(
      "agent_scenario_runs_sides",
      sql`(${t.draftRevision} IS NOT NULL OR ${t.compareVersion} IS NOT NULL)
        AND (${t.draftRevision} IS NULL OR ${t.draftRevision} > 0)
        AND (${t.compareVersion} IS NULL OR ${t.compareVersion} > 0)`,
    ),
    check("agent_scenario_runs_status", sql`${t.status} IN (${list(AGENT_SCENARIO_RUN_STATES)})`),
    check(
      "agent_scenario_runs_json",
      sql`jsonb_typeof(${t.scenarios}) = 'array'
        AND jsonb_array_length(${t.scenarios}) BETWEEN 1 AND ${sql.raw(String(AGENT_SCENARIOS_MAX))}
        AND jsonb_typeof(${t.estimate}) = 'object' AND jsonb_typeof(${t.models}) = 'object'
        AND (${t.judgeModel} IS NULL OR jsonb_typeof(${t.judgeModel}) = 'object')
        AND (${t.totals} IS NULL OR jsonb_typeof(${t.totals}) = 'object')
        AND (${t.failure} IS NULL OR jsonb_typeof(${t.failure}) = 'object')`,
    ),
    check(
      "agent_scenario_runs_progress",
      sql`${t.progressDone} >= 0 AND ${t.progressDone} <= ${t.progressTotal}
        AND ${t.progressTotal} BETWEEN 1 AND ${sql.raw(String(AGENT_SCENARIO_MAX_EXECUTIONS))}`,
    ),
    check(
      "agent_scenario_runs_outcome",
      sql`(${t.totals} IS NOT NULL) = (${t.status} = 'completed')
        AND (${t.failure} IS NOT NULL) = (${t.status} IN ('failed', 'budget_stopped'))
        AND (${t.finishedAt} IS NOT NULL) = (${t.status} IN (${TERMINAL}))`,
    ),
  ],
);

/** One tool call of an execution as listed in its result (never its input or output). */
export interface AgentScenarioToolCall {
  readonly tool: string;
  /** `allowed`, `denied` (by policy: would ask, not allow-listed…) or `skipped` (a connector write). */
  readonly outcome: "allowed" | "denied" | "skipped";
  readonly reason?: string;
  readonly isError?: boolean;
}

/**
 * Team table: one execution, a scenario on one side. `thread_id` is its eval thread (SQL-only
 * foreign key ON DELETE SET NULL, custom migration); `tested` the draft revision or version its
 * run really started on; the rest is set exactly when it is done.
 */
export const agentScenarioResults = pgTable(
  "agent_scenario_results",
  {
    teamId: uuid().notNull(),
    scenarioRunId: uuid().notNull(),
    scenarioId: uuid().notNull(),
    side: text().$type<AgentScenarioSide>().notNull(),
    state: text().$type<AgentScenarioResultState>().notNull().default("queued"),
    /** How often the reaper took it over from a replica that stopped beating. */
    takeovers: smallint().notNull().default(0),
    threadId: uuid(),
    runId: uuid(),
    deadlineAt: ts(),
    tested: integer(),
    outcome: text().$type<AgentScenarioOutcome>(),
    reply: text(),
    toolCalls: jsonb().$type<AgentScenarioToolCall[]>(),
    verdict: text().$type<AgentScenarioVerdict>(),
    verdictReason: text(),
    tokensIn: integer(),
    tokensOut: integer(),
    costUsd: numeric({ precision: 14, scale: 6 }),
    judgeCostUsd: numeric({ precision: 14, scale: 6 }),
    startedAt: ts(),
    finishedAt: ts(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.scenarioRunId, t.scenarioId, t.side] }),
    foreignKey({
      name: "agent_scenario_results_run_fk",
      columns: [t.teamId, t.scenarioRunId],
      foreignColumns: [agentScenarioRuns.teamId, agentScenarioRuns.id],
    }).onDelete("cascade"),
    index("agent_scenario_results_open_idx")
      .on(t.teamId, t.state)
      .where(sql`${t.state} <> 'done'`),
    index("agent_scenario_results_thread_idx")
      .on(t.teamId, t.threadId)
      .where(sql`${t.threadId} IS NOT NULL`),
    check("agent_scenario_results_side", sql`${t.side} IN (${list(AGENT_SCENARIO_SIDES)})`),
    check(
      "agent_scenario_results_state",
      sql`${t.state} IN (${list(AGENT_SCENARIO_RESULT_STATES)})`,
    ),
    check("agent_scenario_results_takeovers", sql`${t.takeovers} BETWEEN 0 AND 100`),
    check(
      "agent_scenario_results_done",
      sql`(${t.outcome} IS NOT NULL) = (${t.state} = 'done')
        AND (${t.finishedAt} IS NOT NULL) = (${t.state} = 'done')
        AND (${t.outcome} IS NULL OR ${t.outcome} IN (${list(AGENT_SCENARIO_OUTCOMES)}))`,
    ),
    check(
      "agent_scenario_results_verdict",
      sql`(${t.verdict} IS NULL OR ${t.verdict} IN (${list(AGENT_SCENARIO_VERDICTS)}))
        AND (${t.verdictReason} IS NULL OR char_length(${t.verdictReason}) <= ${sql.raw(String(AGENT_SCENARIO_REASON_MAX))})`,
    ),
    check(
      "agent_scenario_results_reply",
      sql`${t.reply} IS NULL OR octet_length(${t.reply}) <= ${sql.raw(String(AGENT_SCENARIO_REPLY_MAX_BYTES))}`,
    ),
    check(
      "agent_scenario_results_tool_calls",
      sql`${t.toolCalls} IS NULL OR (jsonb_typeof(${t.toolCalls}) = 'array'
        AND jsonb_array_length(${t.toolCalls}) <= ${sql.raw(String(AGENT_SCENARIO_TOOL_CALLS_MAX))})`,
    ),
    check(
      "agent_scenario_results_numbers",
      sql`(${t.tested} IS NULL OR ${t.tested} > 0)
        AND (${t.tokensIn} IS NULL OR ${t.tokensIn} >= 0)
        AND (${t.tokensOut} IS NULL OR ${t.tokensOut} >= 0)
        AND (${t.costUsd} IS NULL OR ${t.costUsd} >= 0)
        AND (${t.judgeCostUsd} IS NULL OR ${t.judgeCostUsd} >= 0)`,
    ),
    check(
      "agent_scenario_results_live",
      sql`${t.state} IN ('queued', 'done') OR ${t.deadlineAt} IS NOT NULL`,
    ),
  ],
);
