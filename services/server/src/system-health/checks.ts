import { sql, type KaijuDb } from "@kaiju/db";
import { isCurrent, readTeamReconcile } from "../admin-attention/reconcile-state.js";
import type { MetricsReader } from "../session-usage/metrics.js";
import type { DeploymentReader } from "./deployments.js";

/**
 * System health checks (KOBE-852, AO-3): the minimal set the Site console home summarises, written
 * as a registry that the System health page (KOBE-637) extends with more checks and detail instead
 * of replacing. Each check answers green / yellow / red with a short text label (never colour
 * alone), or `unknown` when Kaiju cannot see that part of the install (no Kubernetes access, a
 * grant missing). A check never throws: a failure is its own answer.
 *
 * Adding a check (KOBE-637): add a `SystemCheckDef` to `SYSTEM_CHECKS` (or pass a longer list to
 * `runSystemChecks`), reading what it needs from `SystemCheckContext`; add a source there when it
 * needs one. The summary's worst status and the web tiles pick it up without other changes.
 */

export type CheckStatus = "green" | "yellow" | "red" | "unknown";

export interface CheckResult {
  readonly id: string;
  readonly status: CheckStatus;
  /** One line a person reads: what was found ("3 of 3 nodes ready"). */
  readonly label: string;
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
  /** Model calls of the last hour, rolled up by the caller (the Site summary already scans them). */
  readonly providerCalls?: () => Promise<ProviderCallCounts>;
}

export interface SystemCheckDef {
  readonly id: string;
  /** What the check is about, shown before its label ("Nodes"). */
  readonly title: string;
  readonly run: (ctx: SystemCheckContext) => Promise<Omit<CheckResult, "id">>;
}

/** Longest a single check may take before it answers `unknown` (the summary is polled). */
export const CHECK_TIMEOUT_MS = 3_000;

const STATUS_RANK: Readonly<Record<CheckStatus, number>> = {
  green: 0,
  unknown: 1,
  yellow: 2,
  red: 3,
};

/**
 * The summary's status: the worst of the checks. `unknown` ranks above green (something could not
 * be checked) and below yellow and red (a real finding wins). No checks: unknown.
 */
export function worstStatus(results: readonly { readonly status: CheckStatus }[]): CheckStatus {
  let worst: CheckStatus | null = null;
  for (const r of results) {
    if (worst === null || STATUS_RANK[r.status] > STATUS_RANK[worst]) worst = r.status;
  }
  return worst ?? "unknown";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const nodesCheck: SystemCheckDef = {
  id: "nodes",
  title: "Nodes",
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

/** A Postgres round trip slower than this is yellow. */
export const SLOW_DB_MS = 1_000;

export const postgresCheck: SystemCheckDef = {
  id: "postgres",
  title: "Postgres",
  async run({ db }) {
    const started = performance.now();
    try {
      await db.execute(sql`SELECT 1`);
    } catch {
      return { status: "red", label: "Not reachable" };
    }
    const ms = Math.round(performance.now() - started);
    return ms > SLOW_DB_MS
      ? { status: "yellow", label: `Reachable, slow (${ms} ms)` }
      : { status: "green", label: "Reachable" };
  },
};

export const teamReconcileCheck: SystemCheckDef = {
  id: "team_reconcile",
  title: "Workspace namespaces",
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

/** Share of the last hour's model calls that failed at the provider: yellow, then red. */
export const PROVIDER_ERROR_YELLOW = 0.1;
export const PROVIDER_ERROR_RED = 0.5;
/** Fewer calls than this say nothing about the providers. */
export const PROVIDER_MIN_CALLS = 5;

/** Provider settings not applied after this long, with no error recorded, are yellow. */
export const GATEWAY_BEHIND_MS = 10 * 60_000;

export const modelProvidersCheck: SystemCheckDef = {
  id: "model_providers",
  title: "Model providers",
  async run({ db, now, providerCalls }) {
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
    if (behind && (attempt === null || now.getTime() - attempt > GATEWAY_BEHIND_MS)) {
      return { status: "yellow", label: "The model gateway hasn't applied the latest settings" };
    }
    if (providerCalls === undefined) return { status: "unknown", label: "Not checked" };
    const { calls, errors } = await providerCalls();
    if (calls < PROVIDER_MIN_CALLS) {
      return {
        status: "green",
        label: `Gateway in sync; ${plural(calls, "call")} in the last hour`,
      };
    }
    const share = errors / calls;
    const text = `${errors} of ${plural(calls, "call")} failed in the last hour`;
    if (share >= PROVIDER_ERROR_RED) return { status: "red", label: text };
    if (share >= PROVIDER_ERROR_YELLOW) return { status: "yellow", label: text };
    return { status: "green", label: errors === 0 ? "Answering" : `Answering; ${text}` };
  },
};

/** The minimal checks of KOBE-852, in display order. KOBE-637 appends its own. */
export const SYSTEM_CHECKS: readonly SystemCheckDef[] = [
  nodesCheck,
  deploymentsCheck,
  postgresCheck,
  teamReconcileCheck,
  modelProvidersCheck,
];

export interface SystemCheckOutcome extends CheckResult {
  readonly title: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`check timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Runs the checks in parallel, each bounded by `timeoutMs`; a check that throws or times out
 * answers `unknown` ("Couldn't check") and is reported to `onError`.
 */
export async function runSystemChecks(
  ctx: SystemCheckContext,
  checks: readonly SystemCheckDef[] = SYSTEM_CHECKS,
  onError: (id: string, err: unknown) => void = () => undefined,
  timeoutMs: number = CHECK_TIMEOUT_MS,
): Promise<SystemCheckOutcome[]> {
  return Promise.all(
    checks.map(async (c): Promise<SystemCheckOutcome> => {
      try {
        const r = await withTimeout(c.run(ctx), timeoutMs);
        return { id: c.id, title: c.title, ...r };
      } catch (err) {
        onError(c.id, err);
        return { id: c.id, title: c.title, status: "unknown", label: "Couldn't check" };
      }
    }),
  );
}
