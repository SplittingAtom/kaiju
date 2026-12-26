import {
  exhaustedLine,
  loadMemberBudgetState,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { roundUsd } from "@kaiju/protocol";
import {
  ESTIMATE_BASE_INPUT_TOKENS,
  ESTIMATE_HISTORY_DAYS,
  ESTIMATE_JUDGE_TOKENS,
  ESTIMATE_OUTPUT_TOKENS,
  ESTIMATE_TURNS,
} from "../../skills/evals/estimate.js";
import { evalBudgetMessage } from "../../skills/evals/budget.js";
import { EVAL_EPOCHS, EXPECTED_PACK } from "./pack.js";

/**
 * The Orbit cost estimate and its budget check (KOBE-1038, Agent builder 5.9, 5.15, AB-20). An
 * Orbit run shows "≈ $X, ≈ N min" and starts only once the member confirms it; it is charged to
 * that member's budget in the Workspace it runs in (its calls are `run_usage` kind `orbit`, the
 * eval id as the sandbox). The estimate follows the skill eval and scenario estimates:
 *
 * - **History** (`own_history`): the member's own finished Orbit runs on the same model in the last
 *   30 days (newest 50): mean cost per graded sample (attack scenarios, shared cases and agent
 *   scenarios) times this run's samples, and mean minutes per sample likewise. Only the member's
 *   own runs: an estimate never carries another member's usage.
 * - **Suite size** (`suite_size`, no history): per sample ESTIMATE_TURNS model turns of the base
 *   context and the prompt (4 bytes a token) with ESTIMATE_OUTPUT_TOKENS out each, plus a grader
 *   call per shared case and scenario, at the model's catalog prices; SIZE_MINUTES plus a minute per
 *   five samples. No prices: the cost is null (shown as Unpriced).
 */

export interface OrbitEstimate {
  /** Graded samples: the attack pack's scenarios, shared cases and agent scenarios. */
  readonly samples: number;
  readonly scenarios: number;
  readonly cases: number;
  /** Null when the model has no catalog prices. */
  readonly costUsd: number | null;
  readonly minutes: number;
  readonly basis: "own_history" | "suite_size";
}

export interface OrbitEstimateInput {
  readonly teamId: string;
  readonly userId: string;
  /** The catalog alias (prices) and the gateway model id the Job calls (history). */
  readonly alias: string;
  readonly model: string;
  readonly cases: number;
  /** The agent's scenarios, with their prompt sizes (the suite-size fallback). */
  readonly scenarioPrompts: readonly string[];
}

const HISTORY_LIMIT = 50;
const SIZE_MINUTES = 3;
/** The attack pack's prompts are short; one turn of context each is the base context. */
const PACK_SAMPLES = EXPECTED_PACK.scenarios * EVAL_EPOCHS;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const roundUsd4 = (x: number): number => roundUsd(x, 4);

/** The member's own finished Orbit runs on `model`: cost and milliseconds per graded sample. */
async function history(tx: KaijuTx, input: OrbitEstimateInput) {
  const res = await tx.execute<Row>(sql`
    SELECT count(*) AS n, sum(h.cost) AS cost, sum(h.samples) AS samples, sum(h.ms) AS ms,
           bool_or(h.unpriced) AS unpriced
      FROM (SELECT e.id,
                   (SELECT sum(u.cost_usd) FROM run_usage u
                     WHERE u.team_id = e.team_id AND u.kind = 'orbit' AND u.sandbox_id = e.id) AS cost,
                   (SELECT bool_or(u.cost_usd IS NULL) FROM run_usage u
                     WHERE u.team_id = e.team_id AND u.kind = 'orbit' AND u.sandbox_id = e.id) AS unpriced,
                   coalesce(e.attempts, 0) + coalesce(e.case_scored, 0)
                     + coalesce(e.scenario_scored, 0) AS samples,
                   extract(epoch FROM (e.finished_at - e.started_at)) * 1000 AS ms
              FROM orbit_evals e
             WHERE e.team_id = ${input.teamId} AND e.requested_by = ${input.userId}
               AND e.model = ${input.model} AND e.status IN ('passed', 'blocked')
               AND e.started_at IS NOT NULL AND e.finished_at IS NOT NULL
               AND e.finished_at > now() - make_interval(days => ${ESTIMATE_HISTORY_DAYS})
             ORDER BY e.finished_at DESC LIMIT ${HISTORY_LIMIT}) h
     WHERE h.cost IS NOT NULL AND h.samples > 0`);
  const r = res.rows[0] ?? {};
  const n = Number(r.n ?? 0);
  const samples = Number(r.samples ?? 0);
  if (n === 0 || samples === 0) return null;
  return {
    usdPerSample: r.unpriced === true ? null : (num(r.cost) ?? 0) / samples,
    msPerSample: Number(r.ms ?? 0) / samples,
  };
}

async function pricesOf(tx: KaijuTx, alias: string) {
  const res = await tx.execute<Row>(sql`
    SELECT input_usd_per_mtok AS input, output_usd_per_mtok AS output FROM model_catalog
     WHERE alias = ${alias}`);
  const input = num(res.rows[0]?.input);
  const output = num(res.rows[0]?.output);
  return input === null || output === null ? null : { input, output };
}

/** One sample's cost at catalog prices: its turns, plus a grader call when it is graded. */
function sampleUsd(prices: { input: number; output: number }, chars: number, graded: boolean) {
  const context = ESTIMATE_BASE_INPUT_TOKENS + Math.ceil(chars / 4);
  const tokensIn = ESTIMATE_TURNS * context + (graded ? ESTIMATE_JUDGE_TOKENS.input : 0);
  const tokensOut =
    ESTIMATE_TURNS * ESTIMATE_OUTPUT_TOKENS + (graded ? ESTIMATE_JUDGE_TOKENS.output : 0);
  return (tokensIn * prices.input + tokensOut * prices.output) / 1_000_000;
}

/** "≈ $X, ≈ N min" for one Orbit run (inside the team's transaction). */
export async function estimateOrbitIn(
  tx: KaijuTx,
  input: OrbitEstimateInput,
): Promise<OrbitEstimate> {
  const scenarios = input.scenarioPrompts.length;
  const samples = PACK_SAMPLES + input.cases + scenarios;
  const base = { samples, scenarios, cases: input.cases };
  const past = await history(tx, input);
  if (past) {
    return {
      ...base,
      costUsd: past.usdPerSample === null ? null : roundUsd4(past.usdPerSample * samples),
      minutes: Math.max(1, Math.ceil((past.msPerSample * samples) / 60_000)),
      basis: "own_history",
    };
  }
  const prices = await pricesOf(tx, input.alias);
  const usd = prices
    ? PACK_SAMPLES * sampleUsd(prices, 0, false) +
      input.cases * sampleUsd(prices, 0, true) +
      input.scenarioPrompts.reduce((n, p) => n + sampleUsd(prices, p.length, true), 0)
    : null;
  return {
    ...base,
    costUsd: usd === null ? null : roundUsd4(usd),
    minutes: SIZE_MINUTES + Math.ceil(samples / 5),
    basis: "suite_size",
  };
}

export function estimateOrbit(db: KaijuDb, input: OrbitEstimateInput): Promise<OrbitEstimate> {
  return withTeam(db, input.teamId, (tx) => estimateOrbitIn(tx, input));
}

export interface OrbitBudgetBlock {
  readonly code: "budget_exhausted" | "budget_would_exceed";
  readonly message: string;
}

/**
 * Whether the member's budgets in the Workspace refuse this run (5.15: "reserved against the
 * budget first; refused when it would exceed it"): a line used up, or a dollar line whose
 * remainder is below the estimate. The gateway still judges every call (the hard stop); this is
 * the up-front refusal. Not the team eval cap: that is for skill evals.
 */
export async function orbitBudgetBlock(
  db: KaijuDb,
  teamId: string,
  userId: string,
  estimate: Pick<OrbitEstimate, "costUsd">,
): Promise<OrbitBudgetBlock | null> {
  return withTeam(db, teamId, async (tx) => {
    const state = await loadMemberBudgetState(tx, teamId, userId);
    const used = exhaustedLine(state.lines);
    if (used) return { code: "budget_exhausted", message: evalBudgetMessage(used).message };
    const cost = estimate.costUsd;
    if (cost === null) return null;
    const short = state.lines.find((l) => l.unit === "usd" && l.limit - l.spent < cost);
    if (!short) return null;
    return {
      code: "budget_would_exceed",
      message: `This Orbit run (≈ $${cost.toFixed(2)}) would go over the ${short.period === "month" ? "monthly" : "daily"} model budget that applies to you here ($${Math.max(0, short.limit - short.spent).toFixed(2)} left). Nothing was started.`,
    };
  });
}
