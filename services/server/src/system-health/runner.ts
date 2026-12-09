import { scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import {
  runSystemChecks,
  SLOW_INTERVAL_MS,
  SYSTEM_CHECKS,
  type CheckStatus,
  type ProviderCallCounts,
  type SystemCheckContext,
  type SystemCheckDef,
  type SystemCheckOutcome,
} from "./checks.js";
import { readJobRuns } from "./job-runs.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "./thresholds.js";

/**
 * The System health runner (KOBE-928, spec §5.1): one server replica at a time runs the checks and
 * writes `system_health_latest` (one row per check) and `system_health_transitions` (status
 * changes only); every other replica, the home tile and the page read the table, so the cluster
 * and the database see one set of checks per interval whatever the replica count.
 *
 * Each tick takes the advisory lock (`SYSTEM_HEALTH_LOCK`, try-lock: a replica that does not get it
 * skips the tick) and runs only the checks that are due, measured from their `checked_at` in the
 * table: so a second replica that takes the lock right after the first finds nothing due and runs
 * no check, and a replica that dies hands over at the next tick of any other.
 */

export const SYSTEM_HEALTH_LOCK = "kaiju.system-health";
/** How often each replica looks for due checks (they are due every 60 s or 10 min). */
export const RUNNER_TICK_MS = 30_000;
/** A check this close to its interval counts as due (ticks drift by a few seconds). */
export const DUE_SLACK_MS = 5_000;

/** The sources a check reads that the runner does not build itself (Kubernetes readers). */
export type HealthSources = Omit<
  SystemCheckContext,
  "db" | "now" | "thresholds" | "jobRuns" | "providerCalls"
>;

export interface SystemHealthRunnerOptions {
  readonly db: KaijuDb;
  readonly lock: ReconcileLock;
  readonly log: Pick<Logger, "warn" | "debug">;
  readonly sources?: HealthSources;
  readonly thresholds?: SystemHealthThresholds;
  /**
   * The thresholds for this pass (KOBE-931: Helm's, with the test-only override while it lasts);
   * default: `thresholds`.
   */
  readonly thresholdsNow?: (now: Date) => Promise<SystemHealthThresholds>;
  /** Checks to run in this pass whatever their schedule (KOBE-951: an expired test override's). */
  readonly expiredOverride?: (now: Date) => Promise<readonly string[]>;
  readonly checks?: readonly SystemCheckDef[];
  readonly now?: () => Date;
  /** The last hour's model calls across the Site; default: a `scanTeams()` count of run_usage. */
  readonly providerCalls?: () => Promise<ProviderCallCounts>;
}

export type RunnerTick =
  { readonly ran: false } | { readonly ran: true; readonly checked: readonly string[] };

type LatestRow = {
  readonly check_id: string;
  readonly status: CheckStatus;
  readonly checked_at: Date | string;
  readonly changed_at: Date | string;
};

/** The last hour's model calls and provider errors (5xx, 429) over every Workspace. */
export function siteProviderCalls(db: KaijuDb, now: Date): Promise<ProviderCallCounts> {
  const hour = new Date(now.getTime() - 3_600_000).toISOString();
  return scanTeams(db, "systemHealth", VISIBLE_TEAM_STATES, async (tx, team) => {
    const res = await tx.execute<{ calls: string | number; errors: string | number }>(sql`
      SELECT count(*) AS calls,
             count(*) FILTER (WHERE u.status >= 500 OR u.status = 429) AS errors
        FROM run_usage u
       WHERE u.team_id = ${team.id}::uuid AND u.at >= ${hour}::timestamptz`);
    const r = res.rows[0];
    return { calls: Number(r?.calls ?? 0), errors: Number(r?.errors ?? 0) };
  }).then((rows) =>
    rows.reduce((a, r) => ({ calls: a.calls + r.calls, errors: a.errors + r.errors }), {
      calls: 0,
      errors: 0,
    }),
  );
}

/** Whether `check` is due at `now` given its last `checked_at` (none: due). */
/** On Refresh, a slow check re-runs only when its last result is at least this old (spec §5.3). */
export const REFRESH_SLOW_MIN_MS = 2 * 60_000;

/**
 * What a forced pass runs (KOBE-931): Refresh re-runs every fast check and the slow ones last run
 * `REFRESH_SLOW_MIN_MS` ago or more; `only` re-runs just the named checks (the test override).
 */
export type RefreshScope =
  { readonly kind: "refresh" } | { readonly kind: "only"; readonly ids: readonly string[] };

/** Whether a forced pass runs `check`, given its last `checked_at` (none: it runs). */
export function isForced(
  check: Pick<SystemCheckDef, "id" | "intervalMs">,
  last: Date | null,
  now: Date,
  scope: RefreshScope,
): boolean {
  if (scope.kind === "only") return scope.ids.includes(check.id);
  if (check.intervalMs < SLOW_INTERVAL_MS || last === null) return true;
  return now.getTime() - last.getTime() >= REFRESH_SLOW_MIN_MS;
}

export function isDue(check: Pick<SystemCheckDef, "intervalMs">, last: Date | null, now: Date) {
  return last === null || now.getTime() - last.getTime() >= check.intervalMs - DUE_SLACK_MS;
}

const WARN_EVERY_MS = 10 * 60_000;
/** Serialises the writes of `system_health_latest` across replicas (KOBE-949). */
const WRITE_LOCK = "kaiju.system-health.write";

export class SystemHealthRunner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private current: Promise<unknown> | undefined;
  /** Last warn per check id (spec §6.3: at most once per check per 10 minutes). */
  private readonly warned = new Map<string, number>();

  constructor(private readonly o: SystemHealthRunnerOptions) {}

  private now(): Date {
    return this.o.now?.() ?? new Date();
  }

  /** One tick: under the lock, the due checks run and their results are written. */
  async tick(): Promise<RunnerTick> {
    const res = await this.o.lock.runExclusive(() => this.pass());
    return res.ran ? { ran: true, checked: res.value } : { ran: false };
  }

  /**
   * A forced pass now (KOBE-931: Refresh, the test override), under the same lock: when another
   * replica holds it (a pass is running there) nothing runs here and `ran` is false.
   */
  async refresh(scope: RefreshScope = { kind: "refresh" }): Promise<RunnerTick> {
    const res = await this.o.lock.runExclusive(() => this.pass(scope));
    return res.ran ? { ran: true, checked: res.value } : { ran: false };
  }

  private async pass(scope?: RefreshScope): Promise<string[]> {
    const { db } = this.o;
    const now = this.now();
    const latest = await db.execute<LatestRow>(
      sql`SELECT check_id, status, checked_at, changed_at FROM system_health_latest`,
    );
    const prev = new Map(latest.rows.map((r) => [r.check_id, r]));
    const expired = (await this.o.expiredOverride?.(now)) ?? [];
    const checks = (this.o.checks ?? SYSTEM_CHECKS).filter((c) => {
      if (expired.includes(c.id)) return true;
      const row = prev.get(c.id);
      const last = row ? new Date(row.checked_at) : null;
      return scope === undefined ? isDue(c, last, now) : isForced(c, last, now, scope);
    });
    if (checks.length === 0) return [];
    const ctx: SystemCheckContext = {
      ...this.o.sources,
      db,
      now,
      thresholds: (await this.o.thresholdsNow?.(now)) ?? this.o.thresholds ?? DEFAULT_THRESHOLDS,
      jobRuns: () => readJobRuns(db),
      providerCalls: this.o.providerCalls ?? (() => siteProviderCalls(db, now)),
    };
    const results = await runSystemChecks(ctx, checks, (id, err) => this.warn(id, err, now));
    await this.write(results, now, prev);
    return results.map((r) => r.id);
  }

  private warn(id: string, err: unknown, now: Date): void {
    const t = now.getTime();
    if (t - (this.warned.get(id) ?? -Infinity) < WARN_EVERY_MS) return;
    this.warned.set(id, t);
    this.o.log.warn({ err, check: id }, "system health check could not run");
  }

  private async write(
    results: readonly SystemCheckOutcome[],
    now: Date,
    seen: ReadonlyMap<string, LatestRow>,
  ): Promise<void> {
    const at = now.toISOString();
    await this.o.db.transaction(async (tx) => {
      // One writer at a time (KOBE-949): a row-level FOR UPDATE locks nothing before a check's
      // first row exists, so two replicas (one that lost the pass lock mid-pass) could both read
      // "no row" and both record none -> status. Every statement after this sees the other
      // writer's committed rows.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${WRITE_LOCK}, 0))`);
      for (const r of results) {
        // The row as it stands now (KOBE-930, review of KOBE-928): if another replica wrote in
        // between, the transition is judged against that write, never recorded twice.
        const cur = await tx.execute<Pick<LatestRow, "status" | "changed_at" | "checked_at">>(sql`
          SELECT status, changed_at, checked_at FROM system_health_latest
           WHERE check_id = ${r.id} FOR UPDATE`);
        const before = cur.rows[0];
        // Another replica wrote a newer result after this pass read the table: this one is stale
        // and never overwrites it (a row this pass already saw is replaced as before).
        const was = seen.get(r.id);
        const written = before === undefined ? null : new Date(before.checked_at).getTime();
        const wasAt = was === undefined ? null : new Date(was.checked_at).getTime();
        if (written !== null && written !== wasAt && written >= now.getTime()) continue;
        const changed = before === undefined || before.status !== r.status;
        const changedAt = changed ? at : new Date(before.changed_at).toISOString();
        await tx.execute(sql`
          INSERT INTO system_health_latest
                 (check_id, status, label, value, reason, checked_at, changed_at)
          VALUES (${r.id}, ${r.status}, ${r.label}, ${r.value ?? null},
                  ${r.status === "unknown" || r.status === "not_configured" ? r.label : null}, ${at}::timestamptz,
                  ${changedAt}::timestamptz)
          ON CONFLICT (check_id) DO UPDATE SET status = excluded.status, label = excluded.label,
            value = excluded.value, reason = excluded.reason, checked_at = excluded.checked_at,
            changed_at = excluded.changed_at`);
        if (changed) {
          await tx.execute(sql`
            INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
            VALUES (${r.id}, ${before?.status ?? null}, ${r.status}, ${at}::timestamptz)`);
        }
      }
    });
  }

  start(intervalMs: number = RUNNER_TICK_MS): void {
    const run = () => {
      if (this.current) return;
      this.current = this.tick()
        .catch((err: unknown) => this.o.log.warn({ err }, "system health pass failed"))
        .finally(() => {
          this.current = undefined;
        });
    };
    run();
    this.timer ??= setInterval(run, intervalMs);
    this.timer.unref();
  }

  /** Stops the timer; resolves once a tick in flight has ended (KOBE-709). */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.current;
  }
}

/** Removes transitions older than 30 days (D8); the nightly retention pass calls it. */
export const HEALTH_HISTORY_DAYS = 30;

export async function sweepHealthTransitions(db: KaijuDb, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - HEALTH_HISTORY_DAYS * 86_400_000).toISOString();
  const res = await db.execute(
    sql`DELETE FROM system_health_transitions WHERE at < ${cutoff}::timestamptz`,
  );
  return res.rowCount ?? 0;
}
