import { addCosts, costForDisplay, costToUnits } from "./usage-cost.js";
import { thinkingLevelSchema, WORKSPACE_SPEND_USER_ID, type ThinkingLevel } from "@kaiju/protocol";
import {
  currentModelSql,
  scanTeams,
  sql,
  VISIBLE_TEAM_STATES,
  withTeam,
  type KaijuDb,
  type KaijuTx,
  type UsageKind,
} from "@kaiju/db";

/**
 * Usage dashboards and run details (KOBE-43, spec D30): aggregates of the `run_usage` ledger
 * (written by the model-gateway shim). Team views run inside the team's RLS transaction; the
 * site view visits every team with `scanTeams` (no RLS bypass) and adds them up. Only ids,
 * names and counts leave here: never thread titles or content (site admins cannot read team
 * content, D8; team admins do not see members' threads).
 */
export type Bucket = "hour" | "day";

export interface UsageRange {
  readonly from: Date;
  readonly to: Date;
  readonly bucket: Bucket;
}

export interface UsageTotals {
  readonly calls: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  /** Dollars of the priced calls, for display (a float parsed from `cost_usd_exact`). */
  readonly cost_usd: number;
  /** The same sum as exact numeric text (10 decimals); what budgets and sums must use. */
  readonly cost_usd_exact: string;
  /** Calls whose model had no catalog price (tokens counted, cost unknown). */
  readonly unpriced_calls: number;
  /** Calls whose tokens the gateway estimated (no usage report from the provider). */
  readonly estimated_calls: number;
  /**
   * Reasoning (thinking) tokens within `output_tokens` (KOBE-557), reported or estimated; calls
   * without a split count 0.
   */
  readonly reasoning_tokens: number;
}

/** Totals whose reasoning count may be unknown (a run's: null when no call had a split). */
type SummableTotals = Omit<UsageTotals, "reasoning_tokens"> & {
  readonly reasoning_tokens: number | null;
};

export interface SeriesPoint extends UsageTotals {
  readonly t: string;
}

/**
 * Usage kinds billed to the Workspace alone (KOBE-894): their rows name a member only as the
 * carrier of the gateway key, so the by-user breakdown shows them as one Workspace line (user id
 * {@link WORKSPACE_SPEND_USER_ID}, this name, no e-mail), never under that member (KOBE-906).
 */
export const WORKSPACE_USAGE_KIND = "smart_starters" satisfies UsageKind;
export const WORKSPACE_USAGE_NAME = "Smart Starters (Workspace)";

/** A user line: a member, or (user id {@link WORKSPACE_SPEND_USER_ID}) the Workspace's own spend. */
export interface UserUsage extends UsageTotals {
  readonly user_id: string;
  readonly name: string | null;
  readonly email: string | null;
}

export interface ModelUsage extends UsageTotals {
  readonly model: string;
}

export interface AgentUsage extends UsageTotals {
  /** Null: chats with the site default agent (no agent pinned) or calls outside a run. */
  readonly agent_id: string | null;
  readonly slug: string | null;
  readonly scope: "team" | "personal" | "gallery" | null;
}

/**
 * Who made the calls (KOBE-234, `run_usage.kind`): `run` = a sandbox during a run; `title` and
 * `followups` = the server after a run (KOBE-219/222).
 */
export interface KindUsage extends UsageTotals {
  readonly kind: UsageKind;
}

export interface TeamUsageReport {
  readonly range: { readonly from: string; readonly to: string; readonly bucket: Bucket };
  readonly totals: UsageTotals;
  readonly series: readonly SeriesPoint[];
  readonly by_user: readonly UserUsage[];
  readonly by_model: readonly ModelUsage[];
  readonly by_agent: readonly AgentUsage[];
  readonly by_kind: readonly KindUsage[];
}

export interface TeamUsageSummary extends UsageTotals {
  readonly team_id: string;
  readonly slug: string;
  readonly name: string;
}

export interface SiteUsageReport extends TeamUsageReport {
  readonly by_team: readonly TeamUsageSummary[];
}

/** Longest list returned per breakdown (largest cost first, then tokens). */
export const BREAKDOWN_LIMIT = 50;

const ZERO_COST = "0.0000000000";

const EMPTY: UsageTotals = {
  calls: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd: 0,
  cost_usd_exact: ZERO_COST,
  unpriced_calls: 0,
  estimated_calls: 0,
  reasoning_tokens: 0,
};

/** The aggregate columns every breakdown selects, but reasoning (same names as {@link UsageTotals}). */
const CALL_TOTALS = sql.raw(`count(*)::bigint AS calls,
  COALESCE(sum(u.input_tokens), 0)::bigint AS input_tokens,
  COALESCE(sum(u.output_tokens), 0)::bigint AS output_tokens,
  COALESCE(sum(u.cache_read_tokens), 0)::bigint AS cache_read_tokens,
  COALESCE(sum(u.cache_write_tokens), 0)::bigint AS cache_write_tokens,
  COALESCE(sum(u.cost_usd), 0)::numeric(30,10)::text AS cost_usd,
  count(*) FILTER (WHERE u.cost_usd IS NULL)::bigint AS unpriced_calls,
  count(*) FILTER (WHERE u.usage_source = 'estimated')::bigint AS estimated_calls`);
/** {@link CALL_TOTALS} and the reasoning tokens (calls without a count add 0). */
/**
 * A call's model as it is named now (KOBE-828 ac-2): `run_usage` is append-only, so calls made
 * before the rename keep `kobe-local/<model>`; every report groups them with `kaiju-local/<model>`.
 */
const CURRENT_MODEL = currentModelSql("u.model");
const TOTALS = sql`${CALL_TOTALS}, COALESCE(sum(u.reasoning_tokens), 0)::bigint AS reasoning_tokens`;
const ORDER = sql.raw(
  `ORDER BY COALESCE(sum(u.cost_usd), 0) DESC, sum(u.input_tokens + u.output_tokens) DESC`,
);

type Row = Record<string, unknown>;

function totalsOf(r: Row | undefined): UsageTotals {
  if (!r) return EMPTY;
  return { ...callTotalsOf(r), reasoning_tokens: Number(r.reasoning_tokens ?? 0) };
}

function callTotalsOf(r: Row): Omit<UsageTotals, "reasoning_tokens"> {
  const exact = unitsToCostText(r.cost_usd);
  return {
    calls: Number(r.calls ?? 0),
    input_tokens: Number(r.input_tokens ?? 0),
    output_tokens: Number(r.output_tokens ?? 0),
    cache_read_tokens: Number(r.cache_read_tokens ?? 0),
    cache_write_tokens: Number(r.cache_write_tokens ?? 0),
    cost_usd: costForDisplay(exact),
    cost_usd_exact: exact,
    unpriced_calls: Number(r.unpriced_calls ?? 0),
    estimated_calls: Number(r.estimated_calls ?? 0),
  };
}

export function addTotals(a: UsageTotals, b: SummableTotals): UsageTotals {
  const exact = addCosts(a.cost_usd_exact, b.cost_usd_exact);
  return {
    calls: a.calls + b.calls,
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
    cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens,
    cost_usd: costForDisplay(exact),
    cost_usd_exact: exact,
    unpriced_calls: a.unpriced_calls + b.unpriced_calls,
    estimated_calls: a.estimated_calls + b.estimated_calls,
    reasoning_tokens: a.reasoning_tokens + (b.reasoning_tokens ?? 0),
  };
}

/** The query's numeric text (or nothing) as a normalised exact cost. */
const unitsToCostText = (v: unknown): string =>
  addCosts(ZERO_COST, v == null ? ZERO_COST : String(v));

const compareCost = (a: UsageTotals, b: UsageTotals): number => {
  const d = costToUnits(b.cost_usd_exact) - costToUnits(a.cost_usd_exact);
  return d > 0n ? 1 : d < 0n ? -1 : 0;
};

const iso = (v: unknown) =>
  v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();

/** Every aggregate of one team for the range (inside its withTeam transaction). */
async function teamReport(
  tx: KaijuTx,
  teamId: string,
  range: UsageRange,
  limit: number | null = BREAKDOWN_LIMIT,
): Promise<Omit<TeamUsageReport, "range">> {
  // The site view merges teams first and limits after, so it reads every group.
  const LIMIT = limit === null ? sql`` : sql`LIMIT ${limit}`;
  const where = sql`u.team_id = ${teamId}::uuid AND u.at >= ${range.from.toISOString()}::timestamptz
    AND u.at < ${range.to.toISOString()}::timestamptz`;
  const bucket = sql.raw(`'${range.bucket}'`);
  // One connection per transaction: the queries run one after another.
  const totals = await tx.execute<Row>(sql`SELECT ${TOTALS} FROM run_usage u WHERE ${where}`);
  const series = await tx.execute<Row>(sql`
    SELECT date_trunc(${bucket}, u.at, 'UTC') AS t, ${TOTALS}
      FROM run_usage u WHERE ${where} GROUP BY 1 ORDER BY 1`);
  // Workspace-billed rows group under the Workspace's own id, whoever carried them (KOBE-906).
  const workspaceRow = sql`u.kind = ${WORKSPACE_USAGE_KIND}`;
  const users = await tx.execute<Row>(sql`
    SELECT CASE WHEN ${workspaceRow} THEN ${WORKSPACE_SPEND_USER_ID}::uuid ELSE u.user_id END
             AS user_id,
           max(us.name) AS name, max(us.email) AS email, ${TOTALS}
      FROM run_usage u LEFT JOIN users us ON us.id = u.user_id AND NOT (${workspaceRow})
     WHERE ${where} GROUP BY 1 ${ORDER} ${LIMIT}`);
  const models = await tx.execute<Row>(sql`
    SELECT ${CURRENT_MODEL} AS model, ${TOTALS} FROM run_usage u WHERE ${where}
     GROUP BY 1 ${ORDER} ${LIMIT}`);
  const agents = await tx.execute<Row>(sql`
    SELECT u.agent_id,
           COALESCE(max(ta.slug), max(ia.slug)) AS slug,
           CASE WHEN max(ta.slug) IS NOT NULL THEN 'team' ELSE max(ia.scope::text) END AS scope,
           ${TOTALS}
      FROM run_usage u
      LEFT JOIN team_agents ta ON ta.team_id = u.team_id AND ta.id = u.agent_id
      LEFT JOIN site_agents ia ON ia.id = u.agent_id
     WHERE ${where} GROUP BY u.agent_id ${ORDER} ${LIMIT}`);
  const kinds = await tx.execute<Row>(sql`
    SELECT u.kind, ${TOTALS} FROM run_usage u WHERE ${where} GROUP BY u.kind ${ORDER}`);
  return {
    totals: totalsOf(totals.rows[0]),
    series: series.rows.map((r) => ({ t: iso(r.t), ...totalsOf(r) })),
    by_user: users.rows.map((r) => ({
      user_id: String(r.user_id),
      name:
        String(r.user_id) === WORKSPACE_SPEND_USER_ID
          ? WORKSPACE_USAGE_NAME
          : ((r.name as string | null) ?? null),
      email: (r.email as string | null) ?? null,
      ...totalsOf(r),
    })),
    by_model: models.rows.map((r) => ({ model: String(r.model), ...totalsOf(r) })),
    by_agent: agents.rows.map((r) => ({
      agent_id: (r.agent_id as string | null) ?? null,
      slug: (r.slug as string | null) ?? null,
      scope: (r.scope as AgentUsage["scope"]) ?? null,
      ...totalsOf(r),
    })),
    by_kind: kinds.rows.map((r) => ({ kind: String(r.kind) as UsageKind, ...totalsOf(r) })),
  };
}

const rangeView = (r: UsageRange) => ({
  from: r.from.toISOString(),
  to: r.to.toISOString(),
  bucket: r.bucket,
});

export async function teamUsage(
  db: KaijuDb,
  teamId: string,
  range: UsageRange,
): Promise<TeamUsageReport> {
  const report = await withTeam(db, teamId, (tx) => teamReport(tx, teamId, range));
  return { range: rangeView(range), ...report };
}

function mergeBy<T extends UsageTotals>(
  lists: readonly (readonly T[])[],
  key: (item: T) => string,
  limit = BREAKDOWN_LIMIT,
): T[] {
  const merged = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) {
      const k = key(item);
      const prev = merged.get(k);
      merged.set(k, prev ? { ...prev, ...addTotals(prev, item) } : item);
    }
  }
  return [...merged.values()]
    .sort(
      (a, b) =>
        compareCost(a, b) || b.input_tokens + b.output_tokens - (a.input_tokens + a.output_tokens),
    )
    .slice(0, limit);
}

/**
 * The site's usage: every team's report (one RLS transaction visiting each team), summed.
 * Per-agent rows are summed by agent id; a user in several teams is one row.
 */
export async function siteUsage(db: KaijuDb, range: UsageRange): Promise<SiteUsageReport> {
  const teams = await scanTeams(db, "siteUsage", VISIBLE_TEAM_STATES, async (tx, team) => ({
    team,
    report: await teamReport(tx, team.id, range, null),
  }));
  const totals = teams.reduce((acc, t) => addTotals(acc, t.report.totals), EMPTY);
  return {
    range: rangeView(range),
    totals,
    series: mergeBy(
      teams.map((t) => t.report.series),
      (p) => p.t,
      Number.MAX_SAFE_INTEGER,
    ).sort((a, b) => a.t.localeCompare(b.t)),
    by_user: mergeBy(
      teams.map((t) => t.report.by_user),
      (u) => u.user_id,
    ),
    by_model: mergeBy(
      teams.map((t) => t.report.by_model),
      (m) => m.model,
    ),
    by_agent: mergeBy(
      teams.map((t) => t.report.by_agent),
      (a) => `${a.scope ?? ""}:${a.agent_id ?? ""}`,
    ),
    by_kind: mergeBy(
      teams.map((t) => t.report.by_kind),
      (k) => k.kind,
    ),
    by_team: teams
      .map((t) => ({
        team_id: t.team.id,
        slug: t.team.slug,
        name: t.team.name,
        ...t.report.totals,
      }))
      .filter((t) => t.calls > 0)
      .sort((a, b) => compareCost(a, b) || b.calls - a.calls),
  };
}

export interface RunUsage extends Omit<UsageTotals, "reasoning_tokens"> {
  readonly run_id: string;
  /** The run's prompt entry (`runs.user_entry_id`): the chat shows usage under its answer. */
  readonly user_entry_id: string | null;
  readonly models: readonly string[];
  /** The run's effective thinking level (KOBE-260); null: its model has no thinking control. */
  readonly thinking_level: ThinkingLevel | null;
  /**
   * The run's reasoning tokens (KOBE-557): the sum over its calls that had a count (reported or
   * estimated); null when none had one.
   */
  readonly reasoning_tokens: number | null;
  /** True when any counted call's reasoning was estimated (the chat marks it ≈). */
  readonly reasoning_estimated: boolean;
}

type UsageOf = { readonly runId: string } | { readonly threadId: string };

async function runsUsageIn(tx: KaijuTx, teamId: string, of: UsageOf): Promise<RunUsage[]> {
  const filter =
    "runId" in of ? sql`u.run_id = ${of.runId}::uuid` : sql`u.thread_id = ${of.threadId}::uuid`;
  const res = await tx.execute<Row>(sql`
    SELECT u.run_id, r.user_entry_id, r.thinking_level,
           array_agg(DISTINCT ${CURRENT_MODEL} ORDER BY ${CURRENT_MODEL}) AS models, ${CALL_TOTALS},
           sum(u.reasoning_tokens)::bigint AS reasoning_tokens,
           COALESCE(bool_or(u.reasoning_estimated) FILTER (WHERE u.reasoning_tokens IS NOT NULL), false)
             AS run_reasoning_estimated
      FROM run_usage u
      LEFT JOIN runs r ON r.team_id = u.team_id AND r.id = u.run_id
     WHERE u.team_id = ${teamId}::uuid AND ${filter} AND u.kind IN ('run', 'eval')
     GROUP BY u.run_id, r.user_entry_id, r.thinking_level ORDER BY min(u.at)`);
  return res.rows.map((r) => ({
    run_id: String(r.run_id),
    user_entry_id: typeof r.user_entry_id === "string" ? r.user_entry_id : null,
    models: (r.models as string[] | null) ?? [],
    thinking_level: thinkingLevelSchema.safeParse(r.thinking_level).data ?? null,
    ...callTotalsOf(r),
    reasoning_tokens: r.reasoning_tokens == null ? null : Number(r.reasoning_tokens),
    reasoning_estimated: r.run_reasoning_estimated === true,
  }));
}

/**
 * Per-run usage of one run, or of every run of a thread (runs without calls are omitted): the
 * run's own calls (`kind` run, or eval for a skill eval's run, KOBE-327); the server's title,
 * follow-up and eval judge calls after it are in the
 * dashboards and budgets, not under the answer (KOBE-219).
 */
export async function runsUsage(db: KaijuDb, teamId: string, of: UsageOf): Promise<RunUsage[]> {
  return withTeam(db, teamId, (tx) => runsUsageIn(tx, teamId, of));
}

/**
 * The prompt size of a thread's newest model call (KOBE-211: the chat's context gauge). The
 * ledger's counts are disjoint (`input_tokens` excludes cache reads and writes), so the prompt is
 * input + cache read + cache write.
 */
export interface LatestCall {
  /** The run that made it (the chat compares it with the run it streamed). */
  readonly run_id: string;
  /** When the call started. */
  readonly at: string;
  /** `<gateway provider>/<model>` as the call named it. */
  readonly model: string;
  /** Input tokens not read from or written to a prompt cache. */
  readonly input_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
}

/**
 * The thread's newest `run_usage` row of a message run that read any input (a call refused before
 * the provider read the prompt says nothing about the context's size); null before its first model
 * call. A compaction's summary calls (KOBE-213, `runs.kind`) read the old context, not the one the
 * next turn sends, so they are left out here (their spend still counts in the totals and budgets),
 * and so are the server's own calls after a run (KOBE-219: `kind` other than `run`), which send
 * only a short excerpt.
 */
async function latestCallIn(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<LatestCall | null> {
  const res = await tx.execute<Row>(sql`
    SELECT u.run_id, u.at, ${CURRENT_MODEL} AS model, u.input_tokens, u.cache_read_tokens,
           u.cache_write_tokens
      FROM run_usage u
     WHERE u.team_id = ${teamId}::uuid AND u.thread_id = ${threadId}::uuid AND u.kind IN ('run', 'eval')
       AND u.input_tokens + u.cache_read_tokens + u.cache_write_tokens > 0
       AND NOT EXISTS (SELECT 1 FROM runs r
                        WHERE r.team_id = u.team_id AND r.id = u.run_id AND r.kind IN ('compaction', 'branch_summary'))
     ORDER BY u.at DESC, u.id DESC LIMIT 1`);
  const r = res.rows[0];
  if (!r) return null;
  return {
    // thread_id implies run_id (check run_usage_thread_needs_run).
    run_id: String(r.run_id),
    at: new Date(r.at as string | Date).toISOString(),
    model: String(r.model),
    input_tokens: Number(r.input_tokens),
    cache_read_tokens: Number(r.cache_read_tokens),
    cache_write_tokens: Number(r.cache_write_tokens),
  };
}

export interface ThreadUsage {
  readonly runs: readonly RunUsage[];
  readonly latest_call: LatestCall | null;
}

/** A thread's per-run usage and its newest call, read in one team transaction. */
export async function threadUsage(
  db: KaijuDb,
  teamId: string,
  threadId: string,
): Promise<ThreadUsage> {
  return withTeam(db, teamId, async (tx) => ({
    runs: await runsUsageIn(tx, teamId, { threadId }),
    latest_call: await latestCallIn(tx, teamId, threadId),
  }));
}
