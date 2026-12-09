import { sql, type KaijuDb } from "@kaiju/db";
import { isCurrent, readTeamReconcile } from "../admin-attention/reconcile-state.js";
import type { MetricsReader } from "../session-usage/metrics.js";
import { SH2_CHECKS } from "./checks/compute/index.js";
import type { ClusterHealthSources } from "./checks/compute/sources.js";
import { SH3_CHECKS } from "./checks/sh3.js";
import type { DeploymentReader } from "./deployments.js";
import type { JobRunRow } from "./job-runs.js";
import { DEFAULT_THRESHOLDS, percent, type SystemHealthThresholds } from "./thresholds.js";

/**
 * System health checks (KOBE-852, AO-3): the minimal set the Site console home summarises, written
 * as a registry that the System health page (KOBE-637) extends with more checks and detail instead
 * of replacing. Each check answers green / yellow / red with a short text label (never colour
 * alone), or `unknown` when Kaiju cannot see that part of the install (no Kubernetes access, a
 * grant missing). A check for a feature that is not set up (no Prometheus, no SMTP, an external
 * Postgres, ...) answers `not_configured` with a short reason as its label (KOBE-948): it is listed
 * but never counted in the overall or a card's status. A check never throws: a failure is its own
 * answer.
 *
 * Adding a check (KOBE-637): add a `SystemCheckDef` to `SYSTEM_CHECKS` (or pass a longer list to
 * `runSystemChecks`), reading what it needs from `SystemCheckContext`; add a source there when it
 * needs one. The summary's worst status and the web tiles pick it up without other changes.
 *
 * KOBE-928 (SH-1): each check also names its card, how often the runner (`runner.ts`) re-runs it,
 * the console page that fixes it, its guide anchor and the threshold text it applies (read from
 * the thresholds in force, `thresholds.ts`); a result may carry the measured value.
 */

/** The five summary cards of the System health page (decision D2). */
export const CHECK_CARDS = ["compute", "storage", "database", "services", "security"] as const;
export type CheckCard = (typeof CHECK_CARDS)[number];

/** Fast checks re-run every minute, slow ones every 10 minutes (spec §5.3). */
export const FAST_INTERVAL_MS = 60_000;
export const SLOW_INTERVAL_MS = 10 * 60_000;

/** The guide page every check's `docs` anchor points into (written by SH-4, KOBE-931). */
export const SYSTEM_HEALTH_DOCS = "/docs/admin/system-health";

/**
 * Every status, from least to most severe (KOBE-948): `not_configured` (a feature not set up,
 * never counted), `green`, `unknown` (a probe that cannot answer), `yellow`, `red`.
 */
export const CHECK_STATUSES = ["not_configured", "green", "unknown", "yellow", "red"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
/** The statuses a summary (overall or card) can have: `not_configured` is never counted. */
export type SummaryStatus = Exclude<CheckStatus, "not_configured">;

export interface CheckResult {
  readonly id: string;
  readonly status: CheckStatus;
  /** One line a person reads: what was found ("3 of 3 nodes ready"). */
  readonly label: string;
  /** The measured value, short ("12 ms", "8 %"); absent when the check has none. */
  readonly value?: string;
}

/** Recent model calls and their provider errors across the Site (from `run_usage`). */
export interface ProviderCallCounts {
  readonly calls: number;
  readonly errors: number;
}

/** What the checks read. Every source is optional: a missing one makes its checks `unknown`. */
export interface SystemCheckContext {
  readonly db: KaijuDb;
  readonly now: Date;
  /** KOBE-851's metrics reader: its cached Node list gives the node conditions. */
  readonly metrics?: MetricsReader;
  readonly deployments?: DeploymentReader;
  /** SH-2 (KOBE-929): cached cluster reads, Prometheus, the object-store probe. */
  readonly cluster?: ClusterHealthSources;
  /** Model calls of the last hour, rolled up by the caller (the Site summary already scans them). */
  readonly providerCalls?: () => Promise<ProviderCallCounts>;
  /** The thresholds in force (Helm override, D7); the defaults when absent. */
  readonly thresholds?: SystemHealthThresholds;
  /** The background job record (`system_job_runs`, KOBE-928). */
  readonly jobRuns?: () => Promise<readonly JobRunRow[]>;
}

export interface SystemCheckDef {
  readonly id: string;
  /** What the check is about, shown before its label ("Nodes"). */
  readonly title: string;
  readonly card: CheckCard;
  /** How often the runner re-runs it: `FAST_INTERVAL_MS` or `SLOW_INTERVAL_MS`. */
  readonly intervalMs: number;
  /** The console page that fixes what it finds; null when there is none. */
  readonly href: string | null;
  /** Its anchor in the System health guide page. */
  readonly docs: string;
  /** The rule it applies, in words, with the thresholds in force; null when it has no numbers. */
  readonly threshold: (t: SystemHealthThresholds) => string | null;
  readonly run: (ctx: SystemCheckContext) => Promise<Omit<CheckResult, "id">>;
}

/** Longest a single fast check may take before it answers `unknown` (the summary is polled). */
export const CHECK_TIMEOUT_MS = 3_000;
/** Longest a slow check may take (spec §5.1). */
export const SLOW_CHECK_TIMEOUT_MS = 10_000;

const docs = (id: string) => `${SYSTEM_HEALTH_DOCS}#${id.replaceAll("_", "-")}`;
const thresholdsOf = (ctx: SystemCheckContext) => ctx.thresholds ?? DEFAULT_THRESHOLDS;

/** Each status's severity, in `CHECK_STATUSES` order (higher is worse). */
export const STATUS_RANK: Readonly<Record<CheckStatus, number>> = {
  not_configured: 0,
  green: 1,
  unknown: 2,
  yellow: 3,
  red: 4,
};

/** Sort comparator: worst first, `not_configured` last. */
export const compareStatus = (a: CheckStatus, b: CheckStatus): number =>
  STATUS_RANK[b] - STATUS_RANK[a];

/** Whether a check's status counts toward the overall and card status (KOBE-948). */
export const countsTowardStatus = (s: CheckStatus): s is SummaryStatus => s !== "not_configured";

/**
 * The summary's status: the worst of the counted checks (`not_configured` is left out). `unknown`
 * ranks above green (something could not be checked) and below yellow and red (a real finding
 * wins). Nothing counted (no checks, or none set up): unknown.
 */
export function worstStatus(results: readonly { readonly status: CheckStatus }[]): SummaryStatus {
  let worst: SummaryStatus | null = null;
  for (const { status } of results) {
    if (!countsTowardStatus(status)) continue;
    if (worst === null || STATUS_RANK[status] > STATUS_RANK[worst]) worst = status;
  }
  return worst ?? "unknown";
}

/** Each card's status: the worst of its counted checks, by `worstStatus` (KOBE-948). */
export function cardStatuses(
  results: readonly { readonly id: string; readonly status: CheckStatus }[],
  checks: readonly Pick<SystemCheckDef, "id" | "card">[] = SYSTEM_CHECKS,
): Record<CheckCard, SummaryStatus> {
  const cardOf = new Map(checks.map((c) => [c.id, c.card]));
  return Object.fromEntries(
    CHECK_CARDS.map((card) => [
      card,
      worstStatus(results.filter((r) => cardOf.get(r.id) === card)),
    ]),
  ) as Record<CheckCard, SummaryStatus>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const nodesCheck: SystemCheckDef = {
  id: "nodes",
  title: "Nodes",
  card: "compute",
  intervalMs: FAST_INTERVAL_MS,
  href: null,
  docs: docs("nodes"),
  threshold: () => "Problem: a node not ready or low on disk; warning: under pressure or cordoned",
  async run({ metrics }) {
    if (metrics === undefined) return { status: "unknown", label: "Not visible to Kaiju" };
    const res = await metrics.nodeStatus();
    if (!res.available) return { status: "unknown", label: "Not visible to Kaiju" };
    const total = res.nodes.length;
    if (total === 0) return { status: "unknown", label: "No nodes listed" };
    const notReady = res.nodes.filter((n) => !n.ready).length;
    const disk = res.nodes.filter((n) => n.diskPressure).length;
    const pressure = res.nodes.filter((n) => n.memoryPressure || n.pidPressure).length;
    const cordoned = res.nodes.filter((n) => n.unschedulable).length;
    const ready = `${total - notReady} of ${plural(total, "node")} ready`;
    if (notReady > 0 || disk > 0) {
      const parts = [ready, disk > 0 ? `${disk} low on disk` : null].filter(Boolean);
      return { status: "red", label: parts.join(", ") };
    }
    if (pressure > 0) return { status: "yellow", label: `${ready}, ${pressure} under pressure` };
    if (cordoned > 0) return { status: "yellow", label: `${ready}, ${cordoned} cordoned` };
    return { status: "green", label: ready };
  },
};

export const deploymentsCheck: SystemCheckDef = {
  id: "deployments",
  title: "Kaiju services",
  card: "compute",
  intervalMs: FAST_INTERVAL_MS,
  href: null,
  docs: docs("deployments"),
  threshold: () => "Problem: a service with no replica available; warning: below desired",
  async run({ deployments }) {
    if (deployments === undefined) return { status: "unknown", label: "Not visible to Kaiju" };
    const res = await deployments.list();
    if (!res.available) return { status: "unknown", label: "Not visible to Kaiju" };
    if (res.deployments.length === 0) return { status: "unknown", label: "No services listed" };
    const short = res.deployments.filter((d) => d.available < d.desired);
    const down = short.filter((d) => d.available === 0);
    const all = plural(res.deployments.length, "service");
    if (down.length > 0) {
      return { status: "red", label: `${down.map((d) => d.component).join(", ")} not running` };
    }
    if (short.length > 0) {
      return {
        status: "yellow",
        label: `${short.map((d) => d.component).join(", ")} below desired replicas`,
      };
    }
    return { status: "green", label: `All ${all} at desired replicas` };
  },
};

export const postgresCheck: SystemCheckDef = {
  id: "postgres",
  title: "Postgres",
  card: "database",
  intervalMs: FAST_INTERVAL_MS,
  href: null,
  docs: docs("postgres"),
  threshold: (t) => `Problem: not reachable; warning: slower than ${t.postgres.slowMs} ms`,
  async run(ctx) {
    const { db } = ctx;
    const started = performance.now();
    try {
      await db.execute(sql`SELECT 1`);
    } catch {
      return { status: "red", label: "Not reachable" };
    }
    const ms = Math.round(performance.now() - started);
    return ms > thresholdsOf(ctx).postgres.slowMs
      ? { status: "yellow", label: `Reachable, slow (${ms} ms)`, value: `${ms} ms` }
      : { status: "green", label: "Reachable", value: `${ms} ms` };
  },
};

export const teamReconcileCheck: SystemCheckDef = {
  id: "team_reconcile",
  title: "Workspace namespaces",
  card: "services",
  intervalMs: FAST_INTERVAL_MS,
  href: "/admin/site/teams",
  docs: docs("team_reconcile"),
  threshold: () =>
    "Problem: a namespace failed to reconcile; warning: no reconcile since a failure",
  async run({ db, now }) {
    // KOBE-850's record, written by the team reconcile (KOBE-115) only while reconciles fail and
    // deleted once they heal (a healthy install writes nothing to site_settings): no record means
    // no failure reported.
    const state = await readTeamReconcile(db);
    if (state === null) return { status: "green", label: "No reconcile failures" };
    if (!isCurrent(state, now)) {
      return { status: "yellow", label: "Last reconcile failed; no reconcile since" };
    }
    if (state.failed > 0) {
      return {
        status: "red",
        label: `${state.failed} of ${plural(state.namespaces, "namespace")} failed to reconcile`,
      };
    }
    return { status: "green", label: "No reconcile failures" };
  },
};

export const modelProvidersCheck: SystemCheckDef = {
  id: "model_providers",
  title: "Model providers",
  card: "services",
  intervalMs: FAST_INTERVAL_MS,
  href: "/admin/site/models",
  docs: docs("model_providers"),
  threshold: ({ model_providers: m }) =>
    `Problem: ${percent(m.errorShareRed)} of calls failed in the last hour; warning: ` +
    `${percent(m.errorShareYellow)} (at least ${m.minCalls} calls)`,
  async run(ctx) {
    const { db, now, providerCalls } = ctx;
    const t = thresholdsOf(ctx).model_providers;
    const gateway = await db.execute<{
      desired: number;
      synced: number;
      error: string | null;
      attempt: Date | string | null;
    }>(
      sql`SELECT desired_version AS desired, synced_version AS synced, last_error AS error,
                 last_attempt_at AS attempt
            FROM model_gateway_state LIMIT 1`,
    );
    const g = gateway.rows[0];
    // The migration seeds the row; without it Kaiju cannot tell (review L3).
    if (g === undefined) return { status: "unknown", label: "Model gateway state not recorded" };
    const behind = Number(g.synced) < Number(g.desired);
    if (behind && g.error !== null) {
      return { status: "red", label: "The model gateway can't apply provider settings" };
    }
    const attempt = g.attempt === null ? null : new Date(g.attempt).getTime();
    if (behind && (attempt === null || now.getTime() - attempt > t.gatewayBehindMinutes * 60_000)) {
      return { status: "yellow", label: "The model gateway hasn't applied the latest settings" };
    }
    if (providerCalls === undefined) return { status: "unknown", label: "Not checked" };
    const { calls, errors } = await providerCalls();
    if (calls < t.minCalls) {
      return {
        status: "green",
        label: `Gateway in sync; ${plural(calls, "call")} in the last hour`,
      };
    }
    const share = errors / calls;
    const text = `${errors} of ${plural(calls, "call")} failed in the last hour`;
    const value = percent(share);
    if (share >= t.errorShareRed) return { status: "red", label: text, value };
    if (share >= t.errorShareYellow) return { status: "yellow", label: text, value };
    return { status: "green", label: errors === 0 ? "Answering" : `Answering; ${text}`, value };
  },
};

const JOB_ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: "timed out",
  database: "database error",
  kubernetes: "Kubernetes error",
  network: "network error",
  partial: "part of the pass failed",
  other: "failed",
};

/** One job's status by the `system_job_runs` rules (spec §4.4); exported for the tests. */
export function jobStatus(
  row: JobRunRow,
  now: Date,
  t: SystemHealthThresholds["background_jobs"],
): Exclude<CheckStatus, "unknown" | "not_configured"> {
  if (row.failuresInRow >= t.failuresInRowRed) return "red";
  // Never succeeded yet: measured from its first recorded start (a job that just began is fine).
  const since = row.lastSucceededAt ?? row.lastStartedAt ?? row.lastFailedAt;
  if (since === null) return "green";
  const missed = (now.getTime() - since.getTime()) / (row.intervalS * 1000);
  if (missed >= t.missedIntervalsRed) return "red";
  if (missed >= t.missedIntervalsYellow) return "yellow";
  return "green";
}

export const backgroundJobsCheck: SystemCheckDef = {
  id: "background_jobs",
  title: "Background jobs",
  card: "services",
  intervalMs: FAST_INTERVAL_MS,
  href: null,
  docs: docs("background_jobs"),
  threshold: ({ background_jobs: b }) =>
    `Problem: no success in ${b.missedIntervalsRed}× its interval or ${b.failuresInRowRed} ` +
    `failures in a row; warning: no success in ${b.missedIntervalsYellow}× its interval`,
  async run(ctx) {
    if (ctx.jobRuns === undefined) return { status: "unknown", label: "Not checked" };
    const rows = await ctx.jobRuns();
    if (rows.length === 0) return { status: "unknown", label: "No job runs recorded yet" };
    const t = thresholdsOf(ctx).background_jobs;
    const rated = rows.map((row) => ({ row, status: jobStatus(row, ctx.now, t) }));
    const bad = rated.filter((r) => r.status !== "green");
    const value = `${rows.length - bad.length} of ${rows.length} OK`;
    if (bad.length === 0) {
      return { status: "green", label: `All ${plural(rows.length, "job")} on schedule`, value };
    }
    const worst = worstStatus(bad);
    const names = bad
      .filter((r) => r.status === worst)
      .map(({ row }) =>
        row.failuresInRow > 0 && row.lastErrorClass !== null
          ? `${row.job} (${JOB_ERROR_TEXT[row.lastErrorClass] ?? "failed"})`
          : `${row.job} (overdue)`,
      );
    return { status: worst, label: names.join(", "), value };
  },
};

/** The minimal checks of KOBE-852, in display order, then KOBE-928's. SH-2/SH-3 append theirs. */
export const SYSTEM_CHECKS: readonly SystemCheckDef[] = [
  nodesCheck,
  deploymentsCheck,
  postgresCheck,
  teamReconcileCheck,
  modelProvidersCheck,
  backgroundJobsCheck,
  ...SH2_CHECKS,
  ...SH3_CHECKS,
];

export interface SystemCheckOutcome extends CheckResult {
  readonly title: string;
}

/** A check's own time limit: 3 s for fast checks, 10 s for slow ones (spec §5.1). */
export const timeoutFor = (c: Pick<SystemCheckDef, "intervalMs">): number =>
  c.intervalMs >= SLOW_INTERVAL_MS ? SLOW_CHECK_TIMEOUT_MS : CHECK_TIMEOUT_MS;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`check timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Runs the checks in parallel, each bounded by `timeoutMs` (default: its own limit); a check that throws or times out
 * answers `unknown` ("Couldn't check") and is reported to `onError`.
 */
export async function runSystemChecks(
  ctx: SystemCheckContext,
  checks: readonly SystemCheckDef[] = SYSTEM_CHECKS,
  onError: (id: string, err: unknown) => void = () => undefined,
  timeoutMs?: number,
): Promise<SystemCheckOutcome[]> {
  return Promise.all(
    checks.map(async (c): Promise<SystemCheckOutcome> => {
      try {
        const r = await withTimeout(c.run(ctx), timeoutMs ?? timeoutFor(c));
        return { id: c.id, title: c.title, ...r };
      } catch (err) {
        onError(c.id, err);
        return { id: c.id, title: c.title, status: "unknown", label: "Couldn't check" };
      }
    }),
  );
}
