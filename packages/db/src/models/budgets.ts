import { sql } from "drizzle-orm";
import type { KaijuDb, KaijuTx } from "../client.js";
import {
  DEFAULT_REQUESTS_PER_MINUTE,
  type BudgetPeriod,
  type BudgetScope,
  type BudgetUnit,
} from "../schema/budgets.js";
import { WORKSPACE_SPEND_USER_ID } from "@kaiju/protocol";
import { GATEWAY_MODEL_SQL } from "./gateway-names.js";

/**
 * Budget state for one member of one team (KOBE-42, D30), read inside that team's transaction:
 * every budget that applies (site, team, the member's own), each with its period's spend, and
 * the member's request rate. Spend comes from the daily counters the `run_usage` trigger keeps.
 * Shared by the model-gateway's call gate, the run orchestrator's new-run gate and the server's
 * budget monitor, so all three judge the same numbers.
 */
/**
 * A line's scope: a budget (site, team, user-in-team), or the team eval cap (`eval`, KOBE-327),
 * which only skill evals' calls carry and only `kind` eval / eval_judge spend counts toward.
 */
export type BudgetLineScope = BudgetScope | "eval";

export interface BudgetLine {
  readonly scope: BudgetLineScope;
  /** Set for a user-in-team budget. */
  readonly userId: string | undefined;
  readonly period: BudgetPeriod;
  /** First day of the period (UTC, `YYYY-MM-DD`). */
  readonly periodStart: string;
  /** Dollars at catalog prices, or tokens (input + output + cache reads + cache writes). */
  readonly unit: BudgetUnit;
  readonly limit: number;
  readonly spent: number;
  /**
   * The limit and spend as the numeric text Postgres holds (never through a float). The used-up
   * test compares these; `limit` and `spent` are for display, percentages and estimates.
   */
  readonly limitExact?: string;
  readonly spentExact?: string;
}

const EXACT_SCALE = 12;

/** A numeric's text (`12.5`, `0.0000000001`) as an integer count of 1e-12 units. */
export function scaledDecimal(text: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`not a plain decimal: ${text}`);
  const frac = (m[3] ?? "").padEnd(EXACT_SCALE, "0").slice(0, EXACT_SCALE);
  const units = BigInt(`${m[2]}${frac}`);
  return m[1] === "-" ? -units : units;
}

/** Spend has reached the limit, exactly when both are known as numeric text. */
export function lineUsedUp(line: BudgetLine): boolean {
  if (line.spentExact !== undefined && line.limitExact !== undefined) {
    return scaledDecimal(line.spentExact) >= scaledDecimal(line.limitExact);
  }
  return line.spent >= line.limit;
}

export interface MemberBudgetState {
  readonly lines: readonly BudgetLine[];
  /**
   * The team eval cap (scope `eval`, month): applies to skill evals' calls only, beside `lines`
   * (KOBE-327). Empty when the team sets no cap, and from {@link loadTeamBudgetLines}.
   */
  readonly evalLines?: readonly BudgetLine[];
  /** Effective per-user requests per minute (the site's, or the team's lower one). */
  readonly requestsPerMinute: number;
}

/** UTC period starts for `now`. */
export function periodStarts(now: Date): { readonly month: string; readonly day: string } {
  const day = now.toISOString().slice(0, 10);
  return { month: `${day.slice(0, 8)}01`, day };
}

/** Scopes from the widest: a stop names the widest budget that is used up. */
const SCOPE_ORDER: Readonly<Record<BudgetLineScope, number>> = {
  site: 0,
  team: 1,
  user: 2,
  eval: 3,
};

/** Percent of the limit spent; a zero budget counts as used up (it allows nothing). */
export const percentUsed = (line: BudgetLine): number =>
  line.limit <= 0 ? 100 : (line.spent / line.limit) * 100;

/**
 * Spend has reached `percent` of the limit, exactly (integer math on the numeric text; a zero
 * budget counts as used up, like {@link percentUsed}). Never the float percentage.
 */
export function thresholdReached(line: BudgetLine, percent: number): boolean {
  if (line.limit <= 0) return true;
  if (line.spentExact !== undefined && line.limitExact !== undefined) {
    return (
      scaledDecimal(line.spentExact) * 100n >=
      scaledDecimal(line.limitExact) * BigInt(Math.round(percent))
    );
  }
  return line.spent * 100 >= line.limit * percent;
}

/** The used-up budget that stops calls and runs (widest scope first), or undefined. */
export function exhaustedLine(lines: readonly BudgetLine[]): BudgetLine | undefined {
  return [...lines]
    .filter(lineUsedUp)
    .sort((a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope])[0];
}

type Row = Record<string, unknown>;
const num = (v: unknown): number | undefined =>
  v === null || v === undefined ? undefined : Number(v);

/** A numeric column as the text the driver returned (a number is formatted without exponent). */
const decimalText = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "bigint") return v.toString();
  return Number(v).toFixed(EXACT_SCALE);
};

/** A row's limits and spend: `monthly_usd`, `daily_usd`, `monthly_tokens`, `daily_tokens`, and
 * `month_usd`, `day_usd`, `month_tokens`, `day_tokens`. */
function linesOf(
  scope: BudgetScope,
  userId: string | undefined,
  r: Row,
  starts: { readonly month: string; readonly day: string },
): BudgetLine[] {
  const out: BudgetLine[] = [];
  for (const unit of ["usd", "tokens"] as const) {
    for (const [period, limitKey, spentKey] of [
      ["month", `monthly_${unit}`, `month_${unit}`],
      ["day", `daily_${unit}`, `day_${unit}`],
    ] as const) {
      const limit = num(r[limitKey]);
      if (limit === undefined) continue;
      out.push({
        scope,
        userId,
        period,
        periodStart: period === "month" ? starts.month : starts.day,
        unit,
        limit,
        spent: num(r[spentKey]) ?? 0,
        limitExact: decimalText(r[limitKey]) ?? String(limit),
        spentExact: decimalText(r[spentKey]) ?? "0",
      });
    }
  }
  return out;
}

/** Spend columns over a daily counter table aliased `s` (`filter` narrows it). */
const spendColumns = (starts: { month: string; day: string }) =>
  sql`COALESCE(sum(s.cost_usd) FILTER (WHERE s.day >= ${starts.month}::date), 0) AS month_usd,
      COALESCE(sum(s.cost_usd) FILTER (WHERE s.day = ${starts.day}::date), 0) AS day_usd,
      COALESCE(sum(s.tokens) FILTER (WHERE s.day >= ${starts.month}::date), 0) AS month_tokens,
      COALESCE(sum(s.tokens) FILTER (WHERE s.day = ${starts.day}::date), 0) AS day_tokens`;

/** The site limits and the site's spend this month and today (any team context). */
async function sitePart(
  tx: KaijuTx,
  starts: { readonly month: string; readonly day: string },
): Promise<{ row: Row; rpm: number }> {
  const res = await tx.execute<Row>(sql`
    SELECT l.monthly_usd, l.daily_usd, l.monthly_tokens, l.daily_tokens,
           l.user_requests_per_minute, sp.*
      FROM site_model_limits l,
           LATERAL (SELECT ${spendColumns(starts)} FROM site_model_spend_daily s
                     WHERE s.day >= ${starts.month}::date) sp
     WHERE l.id = 1`);
  const row = res.rows[0] ?? {};
  return { row, rpm: num(row.user_requests_per_minute) ?? DEFAULT_REQUESTS_PER_MINUTE };
}

/**
 * Every budget line of one team: site, team, and each member budget (with that member's spend).
 * Must run inside the team's transaction (`withTeam`).
 */
export function loadTeamBudgetLines(
  tx: KaijuTx,
  teamId: string,
  now = new Date(),
): Promise<{
  readonly lines: readonly BudgetLine[];
  readonly requestsPerMinute: number;
}> {
  return budgetLines(tx, teamId, undefined, now);
}

/**
 * The lines that apply to one member (site, team and their own), without the team eval cap
 * (which applies to skill evals' calls only): for the run-start gate (KOBE-1154: one statement
 * less than {@link loadMemberBudgetState}). Inside `withTeam`.
 */
export function loadMemberBudgetLines(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  now = new Date(),
): Promise<{
  readonly lines: readonly BudgetLine[];
  readonly requestsPerMinute: number;
}> {
  return budgetLines(tx, teamId, userId, now);
}

async function budgetLines(
  tx: KaijuTx,
  teamId: string,
  member: string | undefined,
  now: Date,
): Promise<{
  readonly lines: readonly BudgetLine[];
  readonly requestsPerMinute: number;
}> {
  const starts = periodStarts(now);
  const site = await sitePart(tx, starts);
  const budgets = await tx.execute<Row>(sql`
    SELECT b.user_id, b.monthly_usd, b.daily_usd, b.monthly_tokens, b.daily_tokens,
           b.member_monthly_usd, b.member_daily_usd, b.member_monthly_tokens, b.member_daily_tokens,
           b.user_requests_per_minute, sp.*
      FROM team_budgets b,
           LATERAL (SELECT ${spendColumns(starts)} FROM model_spend_daily s
                     WHERE s.team_id = b.team_id AND s.day >= ${starts.month}::date
                       AND (b.user_id IS NULL OR s.user_id = b.user_id)) sp
     WHERE b.team_id = ${teamId}::uuid
       ${member === undefined ? sql`` : sql`AND (b.user_id IS NULL OR b.user_id = ${member}::uuid)`}`);
  const lines = linesOf("site", undefined, site.row, starts);
  let rpm = site.rpm;
  const own = new Set<string>();
  let defaults: Row | undefined;
  for (const r of budgets.rows) {
    const userId = (r.user_id as string | null) ?? undefined;
    const teamRpm = num(r.user_requests_per_minute);
    if (userId === undefined && teamRpm !== undefined) rpm = Math.min(rpm, teamRpm);
    if (userId === undefined) defaults = memberDefaults(r);
    else own.add(userId);
    lines.push(...linesOf(userId ? "user" : "team", userId, r, starts));
  }
  if (defaults) {
    // The team's default member budget: every member without a budget of their own (for the
    // whole team, those who spent this period; members with no spend are under any budget). The
    // Workspace's own spend row (KOBE-894) is no member.
    const spenders = await tx.execute<Row>(sql`
      SELECT s.user_id, ${spendColumns(starts)} FROM model_spend_daily s
       WHERE s.team_id = ${teamId}::uuid AND s.day >= ${starts.month}::date
         AND s.user_id <> ${WORKSPACE_SPEND_USER_ID}::uuid
         ${member === undefined ? sql`` : sql`AND s.user_id = ${member}::uuid`}
       GROUP BY s.user_id`);
    const rows =
      spenders.rows.length > 0 || member === undefined ? spenders.rows : [{ user_id: member }];
    for (const r of rows) {
      const userId = String(r.user_id);
      if (own.has(userId)) continue;
      lines.push(...linesOf("user", userId, { ...r, ...defaults }, starts));
    }
  }
  return { lines, requestsPerMinute: rpm };
}

/** The team row's default member budget as a budget row (undefined when it sets none). */
function memberDefaults(r: Row): Row | undefined {
  const d = {
    monthly_usd: r.member_monthly_usd,
    daily_usd: r.member_daily_usd,
    monthly_tokens: r.member_monthly_tokens,
    daily_tokens: r.member_daily_tokens,
  };
  return Object.values(d).some((v) => v !== null && v !== undefined) ? d : undefined;
}

/**
 * The lines that apply to one member: site, team and their own, and the team eval cap for the
 * member's eval calls (inside `withTeam`).
 */
export async function loadMemberBudgetState(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  now = new Date(),
): Promise<MemberBudgetState> {
  const state = await budgetLines(tx, teamId, userId, now);
  return { ...state, evalLines: await loadEvalCapLines(tx, teamId, now) };
}

/**
 * The team eval cap as a budget line (KOBE-327, SK18): monthly, dollars or tokens, judged on the
 * team's eval spend (`model_spend_daily.eval_*`: kinds eval and eval_judge). Empty without a cap.
 * Inside the team's transaction.
 */
export async function loadEvalCapLines(
  tx: KaijuTx,
  teamId: string,
  now = new Date(),
): Promise<BudgetLine[]> {
  const starts = periodStarts(now);
  const res = await tx.execute<Row>(sql`
    SELECT c.eval_cap_usd, c.eval_cap_tokens,
           (SELECT COALESCE(sum(s.eval_cost_usd), 0) FROM model_spend_daily s
             WHERE s.team_id = c.team_id AND s.day >= ${starts.month}::date) AS month_usd,
           (SELECT COALESCE(sum(s.eval_tokens), 0) FROM model_spend_daily s
             WHERE s.team_id = c.team_id AND s.day >= ${starts.month}::date) AS month_tokens
      FROM team_skill_settings c WHERE c.team_id = ${teamId}::uuid`);
  const r = res.rows[0];
  if (!r) return [];
  const out: BudgetLine[] = [];
  for (const unit of ["usd", "tokens"] as const) {
    const limit = num(r[`eval_cap_${unit}`]);
    if (limit === undefined) continue;
    out.push({
      scope: "eval",
      userId: undefined,
      period: "month",
      periodStart: starts.month,
      unit,
      limit,
      spent: num(r[`month_${unit}`]) ?? 0,
      limitExact: decimalText(r[`eval_cap_${unit}`]) ?? String(limit),
      spentExact: decimalText(r[`month_${unit}`]) ?? "0",
    });
  }
  return out;
}

export interface ModelPrice {
  /** Dollars per million input / output tokens (0 for a model priced per audio minute only). */
  readonly input: number;
  readonly output: number;
  /** Dollars per minute of audio (KOBE-1070 transcription models); absent: none. */
  readonly perAudioMinute?: number;
}

/**
 * Catalog prices by gateway model (`<gateway provider>/<model>`; the highest of several aliases),
 * for the model gateway's in-flight budget reservations (KOBE-42 review). A long-prompt tier
 * (KOBE-977) counts when it is higher: a reservation is made before the prompt is known, so it
 * never under-counts. Unpriced models are absent (their calls reserve tokens only).
 */
export async function loadGatewayPrices(
  db: KaijuDb | KaijuTx,
): Promise<ReadonlyMap<string, ModelPrice>> {
  const res = await db.execute<Row>(sql`
    SELECT ${GATEWAY_MODEL_SQL} AS model,
           max(GREATEST(c.input_usd_per_mtok, c.long_input_usd_per_mtok)) AS input,
           max(GREATEST(c.output_usd_per_mtok, c.long_output_usd_per_mtok)) AS output,
           max(c.usd_per_audio_minute) AS per_audio_minute
      FROM model_catalog c JOIN model_providers p ON p.id = c.provider_id
     WHERE (c.input_usd_per_mtok IS NOT NULL AND c.output_usd_per_mtok IS NOT NULL)
        OR c.usd_per_audio_minute IS NOT NULL
     GROUP BY 1`);
  return new Map(
    res.rows.map((r) => [
      String(r.model),
      {
        input: Number(r.input ?? 0),
        output: Number(r.output ?? 0),
        ...(r.per_audio_minute == null ? {} : { perAudioMinute: Number(r.per_audio_minute) }),
      },
    ]),
  );
}
