import { randomUUID } from "node:crypto";
import {
  currentModelSql,
  sql,
  withTeam,
  type AgentScenarioSide,
  type FrozenAgentScenario,
  type KaijuDb,
  type KaijuTx,
  type TeamRole,
} from "@kaiju/db";
import { currentModelId, roundUsd } from "@kaiju/protocol";
import { teamRoleAllows } from "../../authz/permissions.js";
import { recordAudit } from "../../audit/record.js";
import { gatewayModelOf, resolveRunModel } from "../../runs/models.js";
import { evalBudgetBlock, evalBudgetBlockIn } from "../../skills/evals/budget.js";
import {
  ESTIMATE_BASE_INPUT_TOKENS,
  ESTIMATE_HISTORY_DAYS,
  ESTIMATE_HISTORY_LIMIT,
  ESTIMATE_JUDGE_TOKENS,
  ESTIMATE_MINUTES,
  ESTIMATE_OUTPUT_TOKENS,
  ESTIMATE_TURNS,
} from "../../skills/evals/estimate.js";
import { siteEvalLimits } from "../../skills/evals/runner.js";
import { judgeModelFor } from "../../skills/evals/start.js";
import { readVersion } from "../versions/records.js";
import { inLocation, type AgentLocation, type AgentRecord } from "../store.js";
import { scenariosById, type AgentScenario } from "./store.js";
import { insertScenarioRun } from "./runs-store.js";

// Estimate and Run (KOBE-1032, spec agent-builder 5.7, 5.15, AB-20): a scenario run is charged to
// the member who starts it, against their budget in the current Workspace, and starts only after
// they saw the estimate (`≈ $X, ≈ N min`) and confirmed it: Run sends back the draft revision and
// the execution count it was shown, and a draft that moved on since refuses with `estimate_stale`.
// The estimate follows the skill eval one (`skills/evals/estimate.ts`): the member's own recent
// scenario executions on the model, else their own ordinary runs on it, else the scenarios' sizes
// at catalog prices. Team admins (`team.budgets.manage`) get team-wide means.

export interface ScenarioStarter {
  readonly teamId: string;
  readonly userId: string;
  readonly role: TeamRole;
}

export interface ScenarioRunRequest {
  /** The scenarios to run, in the agent's order; undefined = all of them (Run all). */
  readonly scenarioIds?: readonly string[] | undefined;
  /** Compare with this published version: each scenario also runs on it (Compare with vN). */
  readonly compareVersion?: number | undefined;
}

export interface ScenarioEstimate {
  readonly executions: number;
  /** Null when the model has no catalog prices (shown as Unpriced). */
  readonly costUsd: number | null;
  readonly minutes: number;
  readonly basis: "team_history" | "own_history" | "suite_size";
}

export type ScenarioRefusal = {
  readonly status: 400 | 403 | 404 | 409 | 422;
  readonly code: string;
  readonly message: string;
};

const refuse = (
  status: ScenarioRefusal["status"],
  code: string,
  message: string,
): { ok: false; refusal: ScenarioRefusal } => ({ ok: false, refusal: { status, code, message } });

/** Open scenario runs at once: per member and per team. */
export const MAX_OPEN_SCENARIO_RUNS_PER_MEMBER = 3;
export const MAX_OPEN_SCENARIO_RUNS_PER_TEAM = 20;

export const ESTIMATE_STALE =
  "The agent or its scenarios changed since this estimate. Review the new estimate and click Run again.";

interface Prepared {
  readonly scenarios: readonly AgentScenario[];
  readonly draftRevision: number;
  readonly compareVersion: number | null;
  readonly models: Partial<Record<AgentScenarioSide, string>>;
  readonly sides: readonly AgentScenarioSide[];
}

/** The model a definition runs on in the team: its own pin, else the team default. */
async function modelFor(tx: KaijuTx, teamId: string, pinned: unknown): Promise<string | null> {
  const requested = typeof pinned === "string" ? pinned : undefined;
  const resolved = await resolveRunModel(tx, teamId, requested);
  return resolved.ok ? (resolved.model?.alias ?? null) : null;
}

async function prepare(
  db: KaijuDb,
  who: ScenarioStarter,
  agent: AgentRecord,
  location: AgentLocation,
  request: ScenarioRunRequest,
): Promise<{ ok: true; value: Prepared } | { ok: false; refusal: ScenarioRefusal }> {
  if (agent.archivedAt !== null)
    return refuse(409, "agent_archived", "This agent is archived. Unarchive it to run scenarios.");
  if (agent.status !== "active")
    return refuse(409, "agent_suspended", "This agent is suspended, so its scenarios can't run.");
  const ids = request.scenarioIds === undefined ? undefined : [...new Set(request.scenarioIds)];
  const loaded = await inLocation(db, location, async (tx) => {
    const scenarios = await scenariosById(tx, location, agent.id, ids);
    const version =
      request.compareVersion === undefined
        ? null
        : await readVersion(tx, agent.scope, agent.id, request.compareVersion);
    return { scenarios, version };
  });
  if (ids !== undefined && loaded.scenarios.length !== ids.length)
    return refuse(404, "scenario_not_found", "One of those scenarios no longer exists.");
  if (loaded.scenarios.length === 0) return refuse(422, "no_scenarios", "Add a scenario first.");
  if (request.compareVersion !== undefined && !loaded.version)
    return refuse(404, "version_not_found", "No such published version of this agent.");
  const models = await withTeam(db, who.teamId, async (tx) => ({
    draft: await modelFor(tx, who.teamId, agent.frontmatter.model),
    version: loaded.version
      ? await modelFor(tx, who.teamId, loaded.version.definition.frontmatter.model)
      : null,
  }));
  if (models.draft === null || (loaded.version && models.version === null))
    return refuse(
      409,
      "no_model",
      "The agent's model is not enabled in this Workspace, or the Workspace has no default model.",
    );
  const sides: AgentScenarioSide[] = loaded.version ? ["draft", "version"] : ["draft"];
  return {
    ok: true,
    value: {
      scenarios: loaded.scenarios,
      draftRevision: agent.revision,
      compareVersion: loaded.version ? loaded.version.version : null,
      models: {
        draft: models.draft,
        ...(models.version === null ? {} : { version: models.version }),
      },
      sides,
    },
  };
}

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const roundUsd4 = (x: number): number => roundUsd(x, 4);

interface Means {
  readonly costUsd: number | null;
  readonly durationMs: number;
}

/** Mean cost and duration of past scenario executions on `alias` (the caller's own unless teamWide). */
async function scenarioHistory(
  tx: KaijuTx,
  teamId: string,
  alias: string,
  only: string | null,
): Promise<Means | null> {
  const res = await tx.execute<Row>(sql`
    SELECT count(*) AS n, avg(cost) AS cost, avg(ms) AS ms FROM (
      SELECT coalesce(x.cost_usd, 0) + coalesce(x.judge_cost_usd, 0) AS cost,
             extract(epoch FROM (x.finished_at - x.started_at)) * 1000 AS ms
        FROM agent_scenario_results x
        JOIN agent_scenario_runs r ON r.team_id = x.team_id AND r.id = x.scenario_run_id
       WHERE x.team_id = ${teamId} AND x.state = 'done' AND x.outcome = 'completed'
         AND r.models ->> x.side = ${alias}
         AND (${only}::uuid IS NULL OR r.requested_by = ${only}::uuid)
         AND x.finished_at > now() - make_interval(days => ${ESTIMATE_HISTORY_DAYS})
       ORDER BY x.finished_at DESC LIMIT ${ESTIMATE_HISTORY_LIMIT}) h`);
  const r = res.rows[0] ?? {};
  return Number(r.n ?? 0) > 0 ? { costUsd: num(r.cost), durationMs: Number(r.ms ?? 0) } : null;
}

/** Mean cost and duration of ordinary completed runs on the model (the stand-in). */
async function runHistory(
  tx: KaijuTx,
  teamId: string,
  model: string,
  only: string | null,
): Promise<Means | null> {
  const res = await tx.execute<Row>(sql`
    SELECT count(*) AS n, avg(c.cost) AS cost,
           avg(extract(epoch FROM (r.ended_at - r.started_at)) * 1000) AS ms
      FROM (SELECT u.run_id, sum(u.cost_usd) AS cost, max(u.at) AS last
              FROM run_usage u
             WHERE u.team_id = ${teamId} AND u.kind = 'run'
               AND ${currentModelSql("u.model")} = ${currentModelId(model)}
               AND u.run_id IS NOT NULL
               AND (${only}::uuid IS NULL OR u.user_id = ${only}::uuid)
               AND u.at > now() - make_interval(days => ${ESTIMATE_HISTORY_DAYS})
             GROUP BY u.run_id ORDER BY last DESC LIMIT ${ESTIMATE_HISTORY_LIMIT}) c
      JOIN runs r ON r.team_id = ${teamId} AND r.id = c.run_id
     WHERE r.status = 'completed' AND r.started_at IS NOT NULL AND r.ended_at IS NOT NULL`);
  const r = res.rows[0] ?? {};
  return Number(r.n ?? 0) > 0 ? { costUsd: num(r.cost), durationMs: Number(r.ms ?? 0) } : null;
}

async function pricesOf(tx: KaijuTx, alias: string) {
  const res = await tx.execute<Row>(sql`
    SELECT input_usd_per_mtok AS input, output_usd_per_mtok AS output FROM model_catalog
     WHERE alias = ${alias}`);
  const input = num(res.rows[0]?.input);
  const output = num(res.rows[0]?.output);
  return input === null || output === null ? null : { input, output };
}

/** The cost of one execution from the scenario's size at catalog prices (no history). */
function sizedCost(
  prices: { input: number; output: number },
  scenario: Pick<AgentScenario, "prompt" | "expected">,
): number {
  const context = ESTIMATE_BASE_INPUT_TOKENS + Math.ceil(scenario.prompt.length / 4);
  const judged = scenario.expected !== null;
  const tokensIn = ESTIMATE_TURNS * context + (judged ? ESTIMATE_JUDGE_TOKENS.input : 0);
  const tokensOut =
    ESTIMATE_TURNS * ESTIMATE_OUTPUT_TOKENS + (judged ? ESTIMATE_JUDGE_TOKENS.output : 0);
  return (tokensIn * prices.input + tokensOut * prices.output) / 1_000_000;
}

/** "≈ $X, ≈ N min" for running `prepared` (inside the team's transaction). */
export async function estimateScenarioRunIn(
  tx: KaijuTx,
  who: ScenarioStarter,
  prepared: Pick<Prepared, "scenarios" | "models" | "sides">,
  concurrency: number,
): Promise<ScenarioEstimate> {
  const teamWide = teamRoleAllows(who.role, "team.budgets.manage");
  const only = teamWide ? null : who.userId;
  const executions = prepared.scenarios.length * prepared.sides.length;
  const waves = Math.ceil(executions / Math.max(1, concurrency));
  let cost: number | null = 0;
  let durationMs = 0;
  let sized = false;
  for (const side of prepared.sides) {
    const alias = prepared.models[side];
    if (alias === undefined) continue;
    let means = await scenarioHistory(tx, who.teamId, alias, only);
    if (!means) {
      const model = await gatewayModelOf(tx, alias);
      means = model ? await runHistory(tx, who.teamId, model, only) : null;
    }
    if (means) {
      durationMs = Math.max(durationMs, means.durationMs);
      cost =
        cost === null || means.costUsd === null
          ? null
          : cost + means.costUsd * prepared.scenarios.length;
      continue;
    }
    sized = true;
    const prices = await pricesOf(tx, alias);
    cost =
      cost === null || prices === null
        ? null
        : cost + prepared.scenarios.reduce((n, s) => n + sizedCost(prices, s), 0);
  }
  const minutes = sized
    ? waves * ESTIMATE_MINUTES
    : Math.max(1, Math.ceil((waves * durationMs) / 60_000));
  return {
    executions,
    costUsd: cost === null ? null : roundUsd4(cost),
    minutes,
    basis: sized ? "suite_size" : teamWide ? "team_history" : "own_history",
  };
}

/** The estimate before Run, and whether a budget or the team eval cap would refuse it. */
export async function estimateScenarioRun(
  db: KaijuDb,
  who: ScenarioStarter,
  agent: AgentRecord,
  location: AgentLocation,
  request: ScenarioRunRequest,
): Promise<
  | {
      ok: true;
      value: {
        estimate: ScenarioEstimate;
        /** What Run sends back (the draft revision and the executions shown). */
        revision: number;
        compareVersion: number | null;
        blocked: { code: string; message: string } | null;
      };
    }
  | { ok: false; refusal: ScenarioRefusal }
> {
  const prepared = await prepare(db, who, agent, location, request);
  if (!prepared.ok) return prepared;
  const limits = await siteEvalLimits(db);
  const value = await withTeam(db, who.teamId, async (tx) => ({
    estimate: await estimateScenarioRunIn(tx, who, prepared.value, limits.maxConcurrentSandboxes),
    blocked: await evalBudgetBlockIn(tx, who.teamId, who.userId),
  }));
  return {
    ok: true,
    value: {
      ...value,
      revision: prepared.value.draftRevision,
      compareVersion: prepared.value.compareVersion,
    },
  };
}

async function openRunsRefusal(tx: KaijuTx, who: ScenarioStarter): Promise<string | null> {
  const res = await tx.execute<{ mine: number | string; team: number | string }>(sql`
    SELECT count(*) FILTER (WHERE requested_by = ${who.userId}) AS mine, count(*) AS team
      FROM agent_scenario_runs WHERE team_id = ${who.teamId} AND status IN ('queued', 'running')`);
  const row = res.rows[0];
  if (Number(row?.mine ?? 0) >= MAX_OPEN_SCENARIO_RUNS_PER_MEMBER)
    return `You already have ${MAX_OPEN_SCENARIO_RUNS_PER_MEMBER} scenario runs going. Wait for one to finish or cancel one.`;
  if (Number(row?.team ?? 0) >= MAX_OPEN_SCENARIO_RUNS_PER_TEAM)
    return `This Workspace already has ${MAX_OPEN_SCENARIO_RUNS_PER_TEAM} scenario runs going. Try again later.`;
  return null;
}

const frozen = (s: AgentScenario): FrozenAgentScenario => ({
  id: s.id,
  title: s.title,
  prompt: s.prompt,
  expected: s.expected,
});

/**
 * Starts a scenario run the member confirmed (`estimated`: the draft revision and execution count
 * of the estimate they saw). Inserts the run and its queued executions; the runner does the rest.
 */
export async function startScenarioRun(
  db: KaijuDb,
  who: ScenarioStarter,
  agent: AgentRecord,
  location: AgentLocation,
  request: ScenarioRunRequest & {
    readonly estimated: { readonly revision: number; readonly executions: number };
  },
): Promise<
  | { ok: true; value: { scenarioRunId: string; estimate: ScenarioEstimate } }
  | { ok: false; refusal: ScenarioRefusal }
> {
  const blocked = await evalBudgetBlock(db, who.teamId, who.userId);
  if (blocked) return refuse(409, blocked.code, blocked.message);
  const prepared = await prepare(db, who, agent, location, request);
  if (!prepared.ok) return prepared;
  const p = prepared.value;
  const executions = p.scenarios.length * p.sides.length;
  if (p.draftRevision !== request.estimated.revision || executions !== request.estimated.executions)
    return refuse(409, "estimate_stale", ESTIMATE_STALE);
  const limits = await siteEvalLimits(db);
  const id = randomUUID();
  const out = await withTeam(db, who.teamId, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.agent-scenario-runs:${who.teamId}`}, 0))`,
    );
    const full = await openRunsRefusal(tx, who);
    if (full) return { full } as const;
    const estimate = await estimateScenarioRunIn(tx, who, p, limits.maxConcurrentSandboxes);
    const judged = p.scenarios.some((s) => s.expected !== null);
    const draftModel = p.models.draft ?? "";
    const judge = judged
      ? await judgeModelFor(tx, who.teamId, { requested: null, used: draftModel, fellBack: false })
      : null;
    await insertScenarioRun(tx, {
      teamId: who.teamId,
      id,
      agentScope: agent.scope,
      agentId: agent.id,
      requestedBy: who.userId,
      draftRevision: p.draftRevision,
      compareVersion: p.compareVersion,
      scenarios: p.scenarios.map(frozen),
      estimate: { ...estimate },
      models: p.models,
      judgeModel: judge === null ? null : { ...judge },
    });
    await recordAudit(tx, {
      action: "agent.scenarios.run_started",
      teamId: who.teamId,
      target: {
        agentId: agent.id,
        scope: agent.scope,
        slug: agent.slug,
        scenarioRunId: id,
        draftRevision: p.draftRevision,
        compareVersion: p.compareVersion,
        executions,
        estimateUsd: estimate.costUsd,
        estimateMinutes: estimate.minutes,
      },
    });
    return { estimate } as const;
  });
  if ("full" in out) return refuse(409, "too_many_scenario_runs", out.full);
  return { ok: true, value: { scenarioRunId: id, estimate: out.estimate } };
}
