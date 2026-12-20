import {
  SYSTEM_ACTOR,
  sql,
  withTeam,
  type AgentScenarioOutcome,
  type AgentScenarioSide,
  type AgentScenarioToolCall,
  type AgentScenarioVerdict,
  type AgentScope,
  type FrozenAgentScenario,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { createThread } from "../../threads/repository.js";
import type { AgentPin, DraftPin } from "../versions.js";

// The scenario run queue in Postgres (KOBE-1032, spec agent-builder 5.7, 11 choice 8): runs, their
// executions and every state change, shaped like the skill eval queue (`skills/evals/store.ts`).
// Executions share the team's eval sandboxes with skill evals: a claim takes the skill eval
// lock of the team and counts the active executions of both, so the team's eval cap holds for
// them together. No retries: an execution that fails is recorded as such (the member reruns).

export const SCENARIO_CHANNEL = "kaiju_agent_scenario";
const ACTIVE = sql.raw(`('starting', 'running', 'collecting')`);
const OPEN = sql.raw(`('queued', 'running')`);

export async function notifyScenarioRun(tx: KaijuTx, teamId: string, runId: string) {
  await tx.execute(sql`SELECT pg_notify(${SCENARIO_CHANNEL}, ${`${teamId}:${runId}`})`);
}

export interface NewScenarioRun {
  readonly teamId: string;
  readonly id: string;
  readonly agentScope: AgentScope;
  readonly agentId: string;
  readonly requestedBy: string;
  readonly draftRevision: number | null;
  readonly compareVersion: number | null;
  readonly scenarios: readonly FrozenAgentScenario[];
  readonly estimate: Record<string, unknown>;
  readonly models: Partial<Record<AgentScenarioSide, string>>;
  readonly judgeModel: Record<string, unknown> | null;
}

export const sidesOf = (r: {
  readonly draftRevision: number | null;
  readonly compareVersion: number | null;
}): AgentScenarioSide[] => [
  ...(r.draftRevision === null ? [] : (["draft"] as const)),
  ...(r.compareVersion === null ? [] : (["version"] as const)),
];

/** Inserts the run and one queued result per scenario and side (in the team's transaction). */
export async function insertScenarioRun(tx: KaijuTx, r: NewScenarioRun): Promise<void> {
  const sides = sidesOf(r);
  await tx.execute(sql`
    INSERT INTO agent_scenario_runs (team_id, id, agent_scope, agent_id, requested_by,
      draft_revision, compare_version, scenarios, estimate, models, judge_model, progress_total)
    VALUES (${r.teamId}, ${r.id}, ${r.agentScope}, ${r.agentId}, ${r.requestedBy},
      ${r.draftRevision}, ${r.compareVersion}, ${JSON.stringify(r.scenarios)}::jsonb,
      ${JSON.stringify(r.estimate)}::jsonb, ${JSON.stringify(r.models)}::jsonb,
      ${r.judgeModel === null ? null : JSON.stringify(r.judgeModel)}::jsonb,
      ${r.scenarios.length * sides.length})`);
  for (const s of r.scenarios) {
    for (const side of sides) {
      await tx.execute(sql`
        INSERT INTO agent_scenario_results (team_id, scenario_run_id, scenario_id, side)
        VALUES (${r.teamId}, ${r.id}, ${s.id}, ${side})`);
    }
  }
  await notifyScenarioRun(tx, r.teamId, r.id);
}

/** One execution a replica took to run now. */
export interface ClaimedScenario {
  readonly teamId: string;
  readonly scenarioRunId: string;
  readonly scenarioId: string;
  readonly side: AgentScenarioSide;
  readonly userId: string;
  readonly agentScope: AgentScope;
  readonly agentId: string;
  readonly threadId: string;
  readonly deadlineAt: Date;
  readonly scenario: FrozenAgentScenario;
  readonly model: string | null;
  readonly judgeAlias: string | null;
}

export type ExecutionKey = Pick<
  ClaimedScenario,
  "teamId" | "scenarioRunId" | "scenarioId" | "side" | "threadId"
>;

const keyOf = (e: ExecutionKey) => sql`team_id = ${e.teamId}
  AND scenario_run_id = ${e.scenarioRunId} AND scenario_id = ${e.scenarioId}
  AND side = ${e.side} AND thread_id = ${e.threadId}`;

/** Whether the team has a queued execution of an open run (a cheap look before the lock). */
export async function hasQueuedScenario(db: KaijuDb, teamId: string): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const res = await tx.execute(sql`
      SELECT 1 FROM agent_scenario_results x
        JOIN agent_scenario_runs r ON r.team_id = x.team_id AND r.id = x.scenario_run_id
       WHERE x.team_id = ${teamId} AND x.state = 'queued' AND r.status IN ${OPEN}
         AND r.cancel_requested_at IS NULL
       LIMIT 1`);
    return res.rows.length > 0;
  });
}

/** Deletes the queued (never started) executions of closed runs: they will never run. */
export async function settleClosedScenarios(
  tx: KaijuTx,
  teamId: string,
  runId: string | null,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM agent_scenario_results x USING agent_scenario_runs r
     WHERE x.team_id = ${teamId} AND x.state = 'queued'
       ${runId === null ? sql`` : sql`AND x.scenario_run_id = ${runId}`}
       AND r.team_id = x.team_id AND r.id = x.scenario_run_id
       AND (r.status NOT IN ${OPEN} OR r.cancel_requested_at IS NOT NULL)`);
}

interface ClaimRow extends Record<string, unknown> {
  scenario_run_id: string;
  scenario_id: string;
  side: AgentScenarioSide;
  requested_by: string;
  agent_scope: AgentScope;
  agent_id: string;
  compare_version: number | null;
  scenarios: FrozenAgentScenario[];
  models: Partial<Record<AgentScenarioSide, string>>;
  judge_model: { alias?: string } | null;
}

/**
 * Takes the next queued execution of an open run in the team, if fewer than `cap` executions of
 * the team (skill evals and scenarios together) are active, under the team's skill eval lock. The
 * execution gets its eval thread (the agent's draft as a builder test thread, or the compared
 * version), its deadline and state `starting`. A thread that can't be made (the agent or version
 * is gone, the requester can no longer pin it) records the execution as an error instead.
 */
export async function claimNextScenario(
  db: KaijuDb,
  teamId: string,
  opts: { readonly cap: number; readonly wallClockMs: number },
): Promise<ClaimedScenario | null> {
  return withTeam(db, teamId, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kobe.skill-eval:${teamId}`}, 0))`,
    );
    const active = await tx.execute<{ n: number | string }>(sql`
      SELECT (SELECT count(*) FROM skill_eval_results WHERE team_id = ${teamId} AND state IN ${ACTIVE})
           + (SELECT count(*) FROM agent_scenario_results WHERE team_id = ${teamId} AND state IN ${ACTIVE})
             AS n`);
    if (Number(active.rows[0]?.n ?? 0) >= opts.cap) return null;
    const next = await tx.execute<ClaimRow>(sql`
      SELECT x.scenario_run_id, x.scenario_id, x.side, r.requested_by, r.agent_scope, r.agent_id,
             r.compare_version, r.scenarios, r.models, r.judge_model
        FROM agent_scenario_results x
        JOIN agent_scenario_runs r ON r.team_id = x.team_id AND r.id = x.scenario_run_id
        -- Only a requester who is still an active member of the team.
        JOIN team_members m ON m.team_id = r.team_id AND m.user_id = r.requested_by
        JOIN users u ON u.id = r.requested_by AND u.deactivated_at IS NULL
       WHERE x.team_id = ${teamId} AND x.state = 'queued' AND r.status IN ${OPEN}
         AND r.cancel_requested_at IS NULL
       ORDER BY r.started_at, r.id, x.scenario_id, x.side
       LIMIT 1
       FOR UPDATE OF x SKIP LOCKED`);
    const row = next.rows[0];
    if (!row) return null;
    const scenario = row.scenarios.find((s) => s.id === row.scenario_id);
    const key = sql`team_id = ${teamId} AND scenario_run_id = ${row.scenario_run_id}
      AND scenario_id = ${row.scenario_id} AND side = ${row.side}`;
    await tx.execute(sql`
      UPDATE agent_scenario_runs SET status = 'running', updated_at = now()
       WHERE team_id = ${teamId} AND id = ${row.scenario_run_id} AND status = 'queued'`);
    const draft = row.side === "draft";
    const thread = scenario
      ? await tx
          .transaction((sp) =>
            createThread(sp, {
              teamId,
              ownerUserId: row.requested_by,
              projectId: null,
              agent: pinOf(row, draft),
              ...(draft ? { isTest: true } : {}),
              agentScenarioRunId: row.scenario_run_id,
              title: `Scenario: ${scenario.title}`.slice(0, 200),
              modelAlias: row.models[row.side] ?? null,
            }),
          )
          .catch(() => null)
      : null;
    if (!thread || !scenario) {
      await tx.execute(sql`
        UPDATE agent_scenario_results
           SET state = 'done', outcome = 'error', started_at = now(), finished_at = now(),
               tool_calls = '[]'::jsonb, updated_at = now()
         WHERE ${key}`);
      await progressAndMaybeComplete(tx, teamId, row.scenario_run_id);
      return null;
    }
    const deadline = await tx.execute<{ deadline_at: Date | string }>(sql`
      UPDATE agent_scenario_results
         SET state = 'starting', thread_id = ${thread.thread_id}, run_id = NULL,
             deadline_at = now() + make_interval(secs => ${opts.wallClockMs / 1000}),
             started_at = coalesce(started_at, now()), updated_at = now()
       WHERE ${key}
      RETURNING deadline_at`);
    await notifyScenarioRun(tx, teamId, row.scenario_run_id);
    return {
      teamId,
      scenarioRunId: row.scenario_run_id,
      scenarioId: row.scenario_id,
      side: row.side,
      userId: row.requested_by,
      agentScope: row.agent_scope,
      agentId: row.agent_id,
      threadId: thread.thread_id,
      deadlineAt: new Date(deadline.rows[0]?.deadline_at ?? Date.now()),
      scenario,
      model: row.models[row.side] ?? null,
      judgeAlias: scenario.expected !== null ? (row.judge_model?.alias ?? null) : null,
    };
  });
}

function pinOf(row: ClaimRow, draft: boolean): AgentPin | DraftPin {
  if (draft || row.compare_version === null)
    return { agentScope: row.agent_scope, agentId: row.agent_id, agentVersion: null };
  return { agentScope: row.agent_scope, agentId: row.agent_id, agentVersion: row.compare_version };
}

/** The running replica's heartbeat (the reaper takes over executions whose beat stopped). */
export async function scenarioHeartbeat(db: KaijuDb, e: ExecutionKey): Promise<boolean> {
  return withTeam(db, e.teamId, async (tx) => {
    const res = await tx.execute(sql`
      UPDATE agent_scenario_results SET updated_at = now() WHERE ${keyOf(e)} AND state IN ${ACTIVE}`);
    return res.rowCount === 1;
  });
}

export async function markScenario(
  db: KaijuDb,
  e: ExecutionKey,
  state: "running" | "collecting",
  runId?: string,
): Promise<boolean> {
  return withTeam(db, e.teamId, async (tx) => {
    const res = await tx.execute(sql`
      UPDATE agent_scenario_results
         SET state = ${state}, run_id = coalesce(${runId ?? null}::uuid, run_id), updated_at = now()
       WHERE ${keyOf(e)} AND state IN ${ACTIVE}`);
    return res.rowCount === 1;
  });
}

/** Whether the run is still open (not cancelled, ended or budget-stopped). */
export async function scenarioRunOpen(db: KaijuDb, teamId: string, runId: string) {
  return withTeam(db, teamId, async (tx) => {
    const res = await tx.execute(sql`
      SELECT 1 FROM agent_scenario_runs
       WHERE team_id = ${teamId} AND id = ${runId} AND status IN ${OPEN}
         AND cancel_requested_at IS NULL`);
    return res.rows.length > 0;
  });
}

/** What an execution produced (its result row's columns). */
export interface ScenarioAttempt {
  readonly outcome: AgentScenarioOutcome;
  readonly tested: number | null;
  readonly runId: string | null;
  readonly reply: string | null;
  readonly toolCalls: readonly AgentScenarioToolCall[];
  readonly verdict: AgentScenarioVerdict | null;
  readonly verdictReason: string | null;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsd: number;
  readonly judgeCostUsd: number;
}

/**
 * Records a finished execution (only while it is still this attempt's and its run is open; a
 * cancelled run's execution is dropped), its run's progress and, once every execution is done,
 * the run's totals (completed).
 */
export async function recordScenario(
  db: KaijuDb,
  e: ExecutionKey,
  a: ScenarioAttempt,
): Promise<"done" | "completed" | "stale"> {
  return withTeam(db, e.teamId, async (tx) => {
    const run = await tx.execute<{ status: string; cancel_requested_at: Date | null }>(sql`
      SELECT status, cancel_requested_at FROM agent_scenario_runs
       WHERE team_id = ${e.teamId} AND id = ${e.scenarioRunId} FOR UPDATE`);
    const r = run.rows[0];
    if (!r || r.status !== "running" || r.cancel_requested_at !== null) return "stale";
    const done = await tx.execute(sql`
      UPDATE agent_scenario_results
         SET state = 'done', outcome = ${a.outcome}, tested = ${a.tested}, run_id = ${a.runId},
             reply = ${a.reply}, tool_calls = ${JSON.stringify(a.toolCalls)}::jsonb,
             verdict = ${a.verdict}, verdict_reason = ${a.verdictReason},
             tokens_in = ${a.tokensIn}, tokens_out = ${a.tokensOut},
             cost_usd = ${a.costUsd}, judge_cost_usd = ${a.judgeCostUsd},
             finished_at = now(), deadline_at = NULL, updated_at = now()
       WHERE ${keyOf(e)} AND state IN ${ACTIVE}`);
    if (done.rowCount !== 1) return "stale";
    return (await progressAndMaybeComplete(tx, e.teamId, e.scenarioRunId)) ? "completed" : "done";
  });
}

/** Counts one more done execution; completes the run with its totals when all are done. */
async function progressAndMaybeComplete(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<boolean> {
  await tx.execute(sql`
    UPDATE agent_scenario_runs SET progress_done = least(progress_done + 1, progress_total),
           updated_at = now()
     WHERE team_id = ${teamId} AND id = ${runId}`);
  await notifyScenarioRun(tx, teamId, runId);
  const pending = await tx.execute(sql`
    SELECT 1 FROM agent_scenario_results
     WHERE team_id = ${teamId} AND scenario_run_id = ${runId} AND state <> 'done' LIMIT 1`);
  if (pending.rows.length > 0) return false;
  const totals = await runTotals(tx, teamId, runId);
  const res = await tx.execute<{ agent_scope: AgentScope; agent_id: string }>(sql`
    UPDATE agent_scenario_runs
       SET status = 'completed', totals = ${JSON.stringify(totals)}::jsonb, finished_at = now(),
           updated_at = now()
     WHERE team_id = ${teamId} AND id = ${runId} AND status = 'running'
    RETURNING agent_scope, agent_id`);
  const row = res.rows[0];
  if (!row) return false;
  await auditFinished(tx, teamId, runId, row, "completed", totals);
  return true;
}

export interface ScenarioTotals {
  readonly passed: number;
  readonly failed: number;
  readonly errors: number;
  readonly executions: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsd: number;
}

/** Pass/fail counts, tokens and cost of a run's done executions. */
export async function runTotals(tx: KaijuTx, teamId: string, runId: string) {
  const res = await tx.execute<Record<string, string | number | null>>(sql`
    SELECT count(*) AS executions,
           count(*) FILTER (WHERE verdict = 'pass') AS passed,
           count(*) FILTER (WHERE verdict = 'fail') AS failed,
           count(*) FILTER (WHERE outcome IN ('error', 'failed', 'timed_out')) AS errors,
           coalesce(sum(tokens_in), 0) AS tokens_in, coalesce(sum(tokens_out), 0) AS tokens_out,
           coalesce(sum(cost_usd), 0) + coalesce(sum(judge_cost_usd), 0) AS cost
      FROM agent_scenario_results
     WHERE team_id = ${teamId} AND scenario_run_id = ${runId} AND state = 'done'`);
  const r = res.rows[0] ?? {};
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    executions: n("executions"),
    passed: n("passed"),
    failed: n("failed"),
    errors: n("errors"),
    tokensIn: n("tokens_in"),
    tokensOut: n("tokens_out"),
    costUsd: Math.round(n("cost") * 1e6) / 1e6,
  } satisfies ScenarioTotals;
}

async function slugOf(tx: KaijuTx, teamId: string, scope: AgentScope, agentId: string) {
  const res =
    scope === "team"
      ? await tx.execute<{ slug: string }>(
          sql`SELECT slug FROM team_agents WHERE team_id = ${teamId} AND id = ${agentId}`,
        )
      : await tx.execute<{ slug: string }>(sql`SELECT slug FROM site_agents WHERE id = ${agentId}`);
  // The audit's slug format: an agent deleted meanwhile is named by a placeholder.
  return res.rows[0]?.slug ?? "deleted-agent";
}

/** `agent.scenarios.run_finished` (a system event: the runner, the reaper or a cancel ends it). */
export async function auditFinished(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  agent: { readonly agent_scope: AgentScope; readonly agent_id: string },
  status: "completed" | "failed" | "cancelled" | "budget_stopped",
  totals: ScenarioTotals,
  actor?: { readonly kind: "user"; readonly id: string },
): Promise<void> {
  await recordAudit(tx, {
    action: "agent.scenarios.run_finished",
    teamId,
    ...(actor ? { actor } : { actor: SYSTEM_ACTOR }),
    target: {
      agentId: agent.agent_id,
      scope: agent.agent_scope,
      slug: await slugOf(tx, teamId, agent.agent_scope, agent.agent_id),
      scenarioRunId: runId,
      status,
      passed: totals.passed,
      failed: totals.failed,
      errors: totals.errors,
      costUsd: totals.costUsd,
    },
  });
}

/**
 * Ends an open run without completing it (`cancelled` by its requester or offboarding, `failed`,
 * or `budget_stopped`): nothing more starts, running executions are dropped by their replica or the
 * reaper, done ones stay as partial results. Whether it was open.
 */
export async function closeScenarioRun(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  status: "cancelled" | "failed" | "budget_stopped",
  failure: { readonly code: string; readonly message: string } | null,
  actor?: { readonly kind: "user"; readonly id: string },
): Promise<boolean> {
  const res = await tx.execute<{ agent_scope: AgentScope; agent_id: string }>(sql`
    UPDATE agent_scenario_runs
       SET status = ${status}, finished_at = now(), updated_at = now(),
           cancel_requested_at = CASE WHEN ${status} = 'cancelled' THEN now() ELSE cancel_requested_at END,
           failure = ${failure === null ? null : JSON.stringify(failure)}::jsonb
     WHERE team_id = ${teamId} AND id = ${runId} AND status IN ${OPEN}
    RETURNING agent_scope, agent_id`);
  const row = res.rows[0];
  if (!row) return false;
  await settleClosedScenarios(tx, teamId, runId);
  // Executions still running stop being this run's: their replica's record is then stale.
  await tx.execute(sql`
    UPDATE agent_scenario_results
       SET state = 'done', outcome = 'error', finished_at = now(), deadline_at = NULL,
           tool_calls = coalesce(tool_calls, '[]'::jsonb), updated_at = now()
     WHERE team_id = ${teamId} AND scenario_run_id = ${runId} AND state IN ${ACTIVE}`);
  await notifyScenarioRun(tx, teamId, runId);
  await auditFinished(tx, teamId, runId, row, status, await runTotals(tx, teamId, runId), actor);
  return true;
}
