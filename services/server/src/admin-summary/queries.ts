import { periodStarts, sql, type KaijuTx } from "@kaiju/db";

/**
 * The console homes' summary aggregates (KOBE-852, AO-3), one cheap query each, for one team
 * (inside `withTeam()`; every query still names `team_id`). Windows are the last 24 hours and
 * the last 7 days, passed as bound timestamps so the `(team_id, <time>)` indexes bound each scan:
 * `run_usage_team_at_idx`, `runs_team_created_idx`, `approvals_team_created_idx` and
 * `runs_skill_uses_idx` (team_id uuid equality and timestamptz comparisons are LEAKPROOF, so they
 * stay index conditions under FORCE ROW LEVEL SECURITY). The queries are exported so the db tests
 * can EXPLAIN them.
 */

export interface SummaryWindows {
  /** now − 24 h. */
  readonly day: Date;
  /** now − 7 d. */
  readonly week: Date;
  /** now − 1 h: the Site's provider check. */
  readonly hour: Date;
  readonly now: Date;
}

export function windowsAt(now: Date): SummaryWindows {
  return {
    now,
    hour: new Date(now.getTime() - 3_600_000),
    day: new Date(now.getTime() - 86_400_000),
    week: new Date(now.getTime() - 7 * 86_400_000),
  };
}

/** One figure for the 24 h and the 7 d window. */
export interface Windowed<T> {
  readonly day: T;
  readonly week: T;
}

type Row = Record<string, unknown>;
const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const nOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100;
const usd = (v: unknown): number => Math.round(n(v) * 1e6) / 1e6;

async function one(tx: KaijuTx, query: ReturnType<typeof sql>): Promise<Row> {
  const res = await tx.execute<Row>(query);
  return res.rows[0] ?? {};
}

// --- Runs (conversations and failures) ---------------------------------------------------------

export interface RunFigures {
  readonly runs: number;
  /** Distinct threads with a run in the window. */
  readonly conversations: number;
  readonly failedRuns: number;
}

export const runsQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT count(*) FILTER (WHERE r.created_at >= ${w.day}) AS day_runs,
         count(DISTINCT r.thread_id) FILTER (WHERE r.created_at >= ${w.day}) AS day_threads,
         count(*) FILTER (WHERE r.created_at >= ${w.day} AND r.status = 'failed') AS day_failed,
         count(*) AS week_runs,
         count(DISTINCT r.thread_id) AS week_threads,
         count(*) FILTER (WHERE r.status = 'failed') AS week_failed
    FROM runs r
   WHERE r.team_id = ${teamId}::uuid AND r.created_at >= ${w.week} AND r.kind = 'message'`;

export async function runFigures(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<Windowed<RunFigures>> {
  const r = await one(tx, runsQuery(teamId, w));
  const of = (p: "day" | "week"): RunFigures => ({
    runs: n(r[`${p}_runs`]),
    conversations: n(r[`${p}_threads`]),
    failedRuns: n(r[`${p}_failed`]),
  });
  return { day: of("day"), week: of("week") };
}

// --- Tool calls ---------------------------------------------------------------------------------

export interface ToolCallFigures {
  readonly toolCalls: number;
  readonly failedToolCalls: number;
}

/**
 * Tool results of the window's message runs (the same runs the failed-run share counts), read per
 * run through the partial `run_events_tool_result_idx` (team_id, run_id, is_error flag) WHERE
 * type = 'tool.result' (review M1): only tool results, never the run's text deltas, and the flag
 * expression repeats the index's word for word so the read is index-only. OFFSET 0 keeps the
 * lateral a per-run scan. D18 compacts events 7 days after a run ends, so every run of the 7-day
 * window still has them.
 */
export const toolCallsQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT count(*) FILTER (WHERE r.created_at >= ${w.day}) AS day_calls,
         count(*) FILTER (WHERE r.created_at >= ${w.day} AND t.err) AS day_failed,
         count(*) AS week_calls,
         count(*) FILTER (WHERE t.err) AS week_failed
    FROM runs r
   CROSS JOIN LATERAL (
           SELECT (e.payload -> 'is_error') = 'true'::jsonb AS err
             FROM run_events e
            WHERE e.team_id = r.team_id AND e.run_id = r.id AND e.type = 'tool.result'
           OFFSET 0) t
   WHERE r.team_id = ${teamId}::uuid AND r.created_at >= ${w.week} AND r.kind = 'message'
     AND r.events_compacted_at IS NULL`;

export async function toolCallFigures(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<Windowed<ToolCallFigures>> {
  const r = await one(tx, toolCallsQuery(teamId, w));
  return {
    day: { toolCalls: n(r.day_calls), failedToolCalls: n(r.day_failed) },
    week: { toolCalls: n(r.week_calls), failedToolCalls: n(r.week_failed) },
  };
}

// --- Model usage and provider errors (run_usage) ------------------------------------------------

export interface UsageFigures {
  readonly calls: number;
  readonly tokens: number;
  readonly costUsd: number;
  /** Calls the provider (or the gateway in front of it) answered with a 5xx or 429. */
  readonly providerErrors: number;
}

/** A provider error: the upstream failed (5xx) or refused for load (429). */
const PROVIDER_ERROR = sql.raw(`(u.status >= 500 OR u.status = 429)`);
const TOKENS = sql.raw(
  `(u.input_tokens::bigint + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens)`,
);

/** Every figure from one range scan of `run_usage_team_at_idx`. */
export const usageQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT count(*) FILTER (WHERE u.at >= ${w.hour}) AS hour_calls,
         count(*) FILTER (WHERE u.at >= ${w.hour} AND ${PROVIDER_ERROR}) AS hour_errors,
         count(*) FILTER (WHERE u.at >= ${w.day}) AS day_calls,
         COALESCE(sum(${TOKENS}) FILTER (WHERE u.at >= ${w.day}), 0) AS day_tokens,
         COALESCE(sum(u.cost_usd) FILTER (WHERE u.at >= ${w.day}), 0) AS day_cost,
         count(*) FILTER (WHERE u.at >= ${w.day} AND ${PROVIDER_ERROR}) AS day_errors,
         count(*) AS week_calls,
         COALESCE(sum(${TOKENS}), 0) AS week_tokens,
         COALESCE(sum(u.cost_usd), 0) AS week_cost,
         count(*) FILTER (WHERE ${PROVIDER_ERROR}) AS week_errors
    FROM run_usage u
   WHERE u.team_id = ${teamId}::uuid AND u.at >= ${w.week}`;

export interface UsageWithHour extends Windowed<UsageFigures> {
  readonly hour: { readonly calls: number; readonly errors: number };
}

export async function usageFigures(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<UsageWithHour> {
  const r = await one(tx, usageQuery(teamId, w));
  const of = (p: "day" | "week"): UsageFigures => ({
    calls: n(r[`${p}_calls`]),
    tokens: n(r[`${p}_tokens`]),
    costUsd: usd(r[`${p}_cost`]),
    providerErrors: n(r[`${p}_errors`]),
  });
  return {
    day: of("day"),
    week: of("week"),
    hour: { calls: n(r.hour_calls), errors: n(r.hour_errors) },
  };
}

export interface ProviderErrors {
  /** The gateway provider name (`<provider>/<model>`'s first part). */
  readonly provider: string;
  readonly day: number;
  readonly week: number;
}

/** Providers with errors in the window, most first (at most five). */
export const providerErrorsQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT split_part(u.model, '/', 1) AS provider,
         count(*) FILTER (WHERE u.at >= ${w.day}) AS day_errors,
         count(*) AS week_errors
    FROM run_usage u
   WHERE u.team_id = ${teamId}::uuid AND u.at >= ${w.week} AND ${PROVIDER_ERROR}
   GROUP BY 1
   ORDER BY week_errors DESC, provider
   LIMIT 5`;

export async function providerErrors(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<ProviderErrors[]> {
  const res = await tx.execute<Row>(providerErrorsQuery(teamId, w));
  return res.rows.map((r) => ({
    provider: String(r.provider),
    day: n(r.day_errors),
    week: n(r.week_errors),
  }));
}

// --- Budget (this month) ------------------------------------------------------------------------

export interface BudgetFigures {
  /** The Workspace's monthly budget; null when none is set. */
  readonly monthlyUsd: number | null;
  readonly monthlyTokens: number | null;
  /** Spent this calendar month (UTC), from the daily counters budgets use. */
  readonly monthUsd: number;
  readonly monthTokens: number;
}

export async function teamBudgetFigures(
  tx: KaijuTx,
  teamId: string,
  now: Date,
): Promise<BudgetFigures> {
  const { month } = periodStarts(now);
  const r = await one(
    tx,
    sql`SELECT (SELECT b.monthly_usd FROM team_budgets b
                 WHERE b.team_id = ${teamId}::uuid AND b.user_id IS NULL) AS monthly_usd,
               (SELECT b.monthly_tokens FROM team_budgets b
                 WHERE b.team_id = ${teamId}::uuid AND b.user_id IS NULL) AS monthly_tokens,
               (SELECT COALESCE(sum(s.cost_usd), 0) FROM model_spend_daily s
                 WHERE s.team_id = ${teamId}::uuid AND s.day >= ${month}::date) AS month_usd,
               (SELECT COALESCE(sum(s.tokens), 0) FROM model_spend_daily s
                 WHERE s.team_id = ${teamId}::uuid AND s.day >= ${month}::date) AS month_tokens`,
  );
  return {
    monthlyUsd: r.monthly_usd === null || r.monthly_usd === undefined ? null : n(r.monthly_usd),
    monthlyTokens:
      r.monthly_tokens === null || r.monthly_tokens === undefined ? null : n(r.monthly_tokens),
    monthUsd: usd(r.month_usd),
    monthTokens: n(r.month_tokens),
  };
}

/** The Site's monthly limits and this month's spend (site tables). */
export async function siteBudgetFigures(tx: KaijuTx, now: Date): Promise<BudgetFigures> {
  const { month } = periodStarts(now);
  const r = await one(
    tx,
    sql`SELECT (SELECT l.monthly_usd FROM site_model_limits l WHERE l.id = 1) AS monthly_usd,
               (SELECT l.monthly_tokens FROM site_model_limits l WHERE l.id = 1) AS monthly_tokens,
               (SELECT COALESCE(sum(s.cost_usd), 0) FROM site_model_spend_daily s
                 WHERE s.day >= ${month}::date) AS month_usd,
               (SELECT COALESCE(sum(s.tokens), 0) FROM site_model_spend_daily s
                 WHERE s.day >= ${month}::date) AS month_tokens`,
  );
  return {
    monthlyUsd: r.monthly_usd === null || r.monthly_usd === undefined ? null : n(r.monthly_usd),
    monthlyTokens:
      r.monthly_tokens === null || r.monthly_tokens === undefined ? null : n(r.monthly_tokens),
    monthUsd: usd(r.month_usd),
    monthTokens: n(r.month_tokens),
  };
}

// --- Approvals ----------------------------------------------------------------------------------

export interface ApprovalFigures {
  readonly asked: number;
  /** Allowed or denied by a person (expiries are not answers). */
  readonly answered: number;
  /** Median seconds from asking to a person's answer; null with no answers. */
  readonly medianAnswerSeconds: number | null;
}

const ANSWER_SECONDS = sql.raw(`extract(epoch FROM a.decided_at - a.created_at)`);

export const approvalsQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT count(*) FILTER (WHERE a.created_at >= ${w.day}) AS day_asked,
         count(*) FILTER (WHERE a.created_at >= ${w.day} AND a.decided_by IS NOT NULL) AS day_answered,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY ${ANSWER_SECONDS})
           FILTER (WHERE a.created_at >= ${w.day} AND a.decided_by IS NOT NULL) AS day_median,
         count(*) AS week_asked,
         count(*) FILTER (WHERE a.decided_by IS NOT NULL) AS week_answered,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY ${ANSWER_SECONDS})
           FILTER (WHERE a.decided_by IS NOT NULL) AS week_median
    FROM approvals a
   WHERE a.team_id = ${teamId}::uuid AND a.created_at >= ${w.week}`;

export async function approvalFigures(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<Windowed<ApprovalFigures>> {
  const r = await one(tx, approvalsQuery(teamId, w));
  const of = (p: "day" | "week"): ApprovalFigures => ({
    asked: n(r[`${p}_asked`]),
    answered: n(r[`${p}_answered`]),
    medianAnswerSeconds: nOrNull(r[`${p}_median`]),
  });
  return { day: of("day"), week: of("week") };
}

// --- Skills -------------------------------------------------------------------------------------

export interface SkillUses {
  readonly name: string;
  readonly source: string;
  readonly day: number;
  readonly week: number;
}

/**
 * The Workspace's most used skills (SKILL.md reads, KOBE-297) through `runs_skill_uses_idx`, whose
 * predicate is repeated word for word. Members' personal skills are left out: their names are
 * their own (the per-skill usage view shows them only to their owner).
 */
export const topSkillsQuery = (teamId: string, w: SummaryWindows) => sql`
  SELECT u.use ->> 'name' AS name, u.use ->> 'source' AS source,
         count(*) FILTER (WHERE r.created_at >= ${w.day}) AS day_uses,
         count(*) AS week_uses
    FROM runs r
   CROSS JOIN LATERAL jsonb_array_elements(r.skills_used) AS u(use)
   WHERE r.team_id = ${teamId}::uuid
     AND jsonb_array_length(r.skills_used) > 0
     AND r.created_at >= ${w.week}
     AND u.use ->> 'source' <> 'personal'
   GROUP BY 1, 2
   ORDER BY week_uses DESC, name
   LIMIT 5`;

export async function topSkills(
  tx: KaijuTx,
  teamId: string,
  w: SummaryWindows,
): Promise<SkillUses[]> {
  const res = await tx.execute<Row>(topSkillsQuery(teamId, w));
  return res.rows.map((r) => ({
    name: String(r.name),
    source: String(r.source),
    day: n(r.day_uses),
    week: n(r.week_uses),
  }));
}
