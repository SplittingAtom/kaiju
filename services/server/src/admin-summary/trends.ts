import { sql, type KaijuTx } from "@kaiju/db";

/**
 * Daily series for the console homes' sparklines (KOBE-978, SP-1..SP-3). Each numeric tile gets
 * the last `days` calendar days in the viewer's time zone (today included, so far) with days
 * without activity as 0, and the total of the `days` days before them (the change shown next to
 * the number). One grouped query per source table and team, bounded below by the start of the
 * previous period so the same `(team_id, <time>)` indexes as the tiles' figures bound each scan.
 */

export const TREND_RANGES = [7, 30] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const DEFAULT_TREND_RANGE: TrendRange = 7;
export const DEFAULT_TREND_TIME_ZONE = "UTC";

export interface TrendPoint {
  /** The local calendar day, YYYY-MM-DD. */
  readonly day: string;
  readonly value: number;
}

export interface Trend {
  /** Oldest first; the last point is today (so far). */
  readonly points: readonly TrendPoint[];
  /** The total of the period of the same length just before `points`. */
  readonly previous: number;
}

export interface TrendWindow {
  readonly days: TrendRange;
  readonly timeZone: string;
  /** Every local day of the previous and the current period, oldest first (2 × days). */
  readonly calendar: readonly string[];
}

const TZ_PATTERN = /^[A-Za-z0-9_+\-/]{1,64}$/;

/** The IANA name as the runtime spells it, or null when it is not a time zone. */
export function canonicalTimeZone(raw: string): string | null {
  if (!TZ_PATTERN.test(raw)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: raw }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export interface ResolvedTimeZone {
  /** The zone the series are counted in: the requested one, or UTC when the database lacks it. */
  readonly timeZone: string;
  /** True when the requested zone was replaced by UTC (the tiles say so, KOBE-1009). */
  readonly fellBack: boolean;
}

/**
 * The browser's zone as the series use it. Node's ICU can know a zone Postgres' tz database
 * does not (older or newer tzdata); `AT TIME ZONE` would then fail every tile, so such a zone
 * falls back to UTC and says so. `knows` asks the database.
 */
export async function resolveTrendTimeZone(
  requested: string,
  knows: (timeZone: string) => Promise<boolean>,
): Promise<ResolvedTimeZone> {
  if (requested === DEFAULT_TREND_TIME_ZONE) return { timeZone: requested, fellBack: false };
  try {
    return (await knows(requested))
      ? { timeZone: requested, fellBack: false }
      : { timeZone: DEFAULT_TREND_TIME_ZONE, fellBack: true };
  } catch {
    // A database that cannot answer fails the tiles on their own; do not hide that as UTC.
    return { timeZone: requested, fellBack: false };
  }
}

/** Whether Postgres' tz database has `timeZone` (answers kept: the zone list barely changes). */
const pgZones = new Map<string, boolean>();
export async function pgKnowsTimeZone(
  db: { execute: KaijuTx["execute"] },
  timeZone: string,
): Promise<boolean> {
  const cached = pgZones.get(timeZone);
  if (cached !== undefined) return cached;
  const res = await db.execute<{ ok: boolean }>(
    sql`SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${timeZone}) AS ok`,
  );
  const ok = res.rows[0]?.ok === true;
  pgZones.set(timeZone, ok);
  return ok;
}

/** The local calendar date of `at` in `timeZone`, YYYY-MM-DD. */
export function localDay(at: Date, timeZone: string): string {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

export function trendWindow(now: Date, days: TrendRange, timeZone: string): TrendWindow {
  const today = localDay(now, timeZone);
  const calendar = Array.from({ length: 2 * days }, (_, i) => addDays(today, i - (2 * days - 1)));
  return { days, timeZone, calendar };
}

/** Zero-fills `byDay` over the window and splits it into the current points and previous total. */
export function toTrend(
  t: TrendWindow,
  byDay: ReadonlyMap<string, number>,
  round: (v: number) => number = (v) => v,
): Trend {
  const all = t.calendar.map((day) => ({ day, value: round(byDay.get(day) ?? 0) }));
  const previous = all.slice(0, t.days).reduce((a, p) => a + p.value, 0);
  return { points: all.slice(t.days), previous: round(previous) };
}

/** Adds trends of the same window day by day (the Site's sum over Workspaces). */
export function sumTrends(
  t: TrendWindow,
  trends: readonly Trend[],
  round: (v: number) => number = (v) => v,
): Trend {
  const days = t.calendar.slice(t.days);
  return {
    points: days.map((day, i) => ({
      day,
      value: round(trends.reduce((a, x) => a + (x.points[i]?.value ?? 0), 0)),
    })),
    previous: round(trends.reduce((a, x) => a + x.previous, 0)),
  };
}

type Row = Record<string, unknown>;
const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const roundUsd = (v: number): number => Math.round(v * 1e6) / 1e6;

/** The start of the previous period, as an instant: local midnight of its first day. */
const since = (t: TrendWindow) =>
  sql`((${t.calendar[0]}::date)::timestamp AT TIME ZONE ${t.timeZone})`;
const dayOf = (column: ReturnType<typeof sql.raw>, t: TrendWindow) =>
  sql`to_char((${column} AT TIME ZONE ${t.timeZone})::date, 'YYYY-MM-DD')`;

function series(rows: readonly Row[], key: string): Map<string, number> {
  return new Map(rows.map((r) => [String(r.day), n(r[key])]));
}

// --- Runs (Conversations and runs; Failures) ---------------------------------------------------

export const runTrendQuery = (teamId: string, t: TrendWindow) => sql`
  SELECT ${dayOf(sql.raw("r.created_at"), t)} AS day,
         count(*) AS runs,
         count(*) FILTER (WHERE r.status = 'failed') AS failed
    FROM runs r
   WHERE r.team_id = ${teamId}::uuid AND r.created_at >= ${since(t)} AND r.kind = 'message'
   GROUP BY 1`;

export interface RunTrends {
  readonly runs: Trend;
  readonly failedRuns: Trend;
}

export async function runTrends(tx: KaijuTx, teamId: string, t: TrendWindow): Promise<RunTrends> {
  const res = await tx.execute<Row>(runTrendQuery(teamId, t));
  return {
    runs: toTrend(t, series(res.rows, "runs")),
    failedRuns: toTrend(t, series(res.rows, "failed")),
  };
}

// --- Model usage (Tokens and spend; Model provider errors) -------------------------------------

export const usageTrendQuery = (teamId: string, t: TrendWindow) => sql`
  SELECT ${dayOf(sql.raw("u.at"), t)} AS day,
         COALESCE(sum(u.cost_usd), 0) AS cost,
         count(*) FILTER (WHERE u.status >= 500 OR u.status = 429) AS errors
    FROM run_usage u
   WHERE u.team_id = ${teamId}::uuid AND u.at >= ${since(t)}
   GROUP BY 1`;

export interface UsageTrends {
  readonly costUsd: Trend;
  readonly providerErrors: Trend;
}

export async function usageTrends(
  tx: KaijuTx,
  teamId: string,
  t: TrendWindow,
): Promise<UsageTrends> {
  const res = await tx.execute<Row>(usageTrendQuery(teamId, t));
  return {
    costUsd: toTrend(t, series(res.rows, "cost"), roundUsd),
    providerErrors: toTrend(t, series(res.rows, "errors")),
  };
}

// --- Approvals ----------------------------------------------------------------------------------

export const approvalTrendQuery = (teamId: string, t: TrendWindow) => sql`
  SELECT ${dayOf(sql.raw("a.created_at"), t)} AS day, count(*) AS asked
    FROM approvals a
   WHERE a.team_id = ${teamId}::uuid AND a.created_at >= ${since(t)}
   GROUP BY 1`;

export async function approvalTrend(tx: KaijuTx, teamId: string, t: TrendWindow): Promise<Trend> {
  const res = await tx.execute<Row>(approvalTrendQuery(teamId, t));
  return toTrend(t, series(res.rows, "asked"));
}
