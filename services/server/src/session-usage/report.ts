import type { KaijuDb } from "@kaiju/db";
import { resolveIdleMinutes } from "../sandbox-lifecycle/idle.js";
import type { SandboxSettings } from "../sandbox/config.js";
import { teamNamespaceName } from "../sandbox/manifests.js";
import type {
  MetricsReader,
  MetricsUnavailableReason,
  NodeMetricsResult,
  NodeUsage,
  PodMetricsResult,
  PodUsage,
  Unavailable,
} from "./metrics.js";
import { bytes, cpuCores } from "./quantities.js";
import {
  readSiteSessionCounts,
  readTeamSessions,
  type ActiveRun,
  type AwakeSandbox,
  type SessionRunStatus,
} from "./store.js";

/**
 * The console homes' session reports (KOBE-851): the Workspace's sessions with CPU and memory
 * against the sandbox limit and the Workspace quota, and the Site's per-Workspace totals and
 * node summary. Numbers are cores and bytes; the web app formats them.
 */

export interface SessionUsageSource {
  readonly metrics: MetricsReader;
  /** The sandbox settings (limits, quota, hibernation); absent without a sandbox runtime. */
  readonly settings?: SandboxSettings;
}

export interface Usage {
  readonly cpuCores: number;
  readonly memoryBytes: number;
}

export type MetricsStatus =
  | { readonly available: true }
  | { readonly available: false; readonly reason: MetricsUnavailableReason };

export type SessionState = SessionRunStatus | "idle";

export interface SessionRow {
  readonly member: { readonly id: string; readonly name: string };
  /** Agents of the member's active runs (distinct names, sorted); empty for an idle sandbox. */
  readonly agents: readonly string[];
  readonly state: SessionState;
  readonly sandbox: "awake" | "asleep";
  readonly startedAt: string;
  /** When an idle sandbox hibernates (null while a run is active or hibernation is off). */
  readonly hibernatesAt: string | null;
  /** Null: no metrics, or no pod for this sandbox yet. */
  readonly usage: Usage | null;
}

export interface TeamSessionReport {
  readonly metrics: MetricsStatus;
  readonly sessions: readonly SessionRow[];
  /** One sandbox's CPU and memory limit. */
  readonly sandboxLimit: Usage | null;
  readonly totals: {
    readonly sessions: number;
    readonly awakeSandboxes: number;
    readonly activeRuns: number;
    /** Every sandbox pod in the Workspace's namespace (warm pool included). */
    readonly usage: Usage | null;
    /** The Workspace quota's `limits.cpu` and `limits.memory`. */
    readonly quota: Usage | null;
  };
  readonly refreshedAt: string;
}

const NOT_CONFIGURED: Unavailable = { available: false, reason: "not_configured" };

const STATE_ORDER: Readonly<Record<SessionState, number>> = {
  waiting_approval: 0,
  running: 1,
  queued: 2,
  idle: 3,
};

function limitOf(settings: SandboxSettings | undefined): Usage | null {
  const cpu = cpuCores(settings?.resources.limits.cpu);
  const memory = bytes(settings?.resources.limits.memory);
  return cpu === undefined || memory === undefined ? null : { cpuCores: cpu, memoryBytes: memory };
}

/** The members' quota (`sandbox.teamQuota`), limits first, requests if limits are not set. */
function quotaOf(settings: SandboxSettings | undefined): Usage | null {
  const q = settings?.teamQuota ?? {};
  const cpu = cpuCores(q["limits.cpu"] ?? q["requests.cpu"]);
  const memory = bytes(q["limits.memory"] ?? q["requests.memory"]);
  return cpu === undefined || memory === undefined ? null : { cpuCores: cpu, memoryBytes: memory };
}

const total = (pods: readonly PodUsage[]): Usage => ({
  cpuCores: Math.round(pods.reduce((a, p) => a + p.cpuCores, 0) * 1000) / 1000,
  memoryBytes: pods.reduce((a, p) => a + p.memoryBytes, 0),
});

const status = (
  r: { available: true } | { available: false; reason: MetricsUnavailableReason },
): MetricsStatus => (r.available ? { available: true } : { available: false, reason: r.reason });

function sessionRows(
  sandboxes: readonly AwakeSandbox[],
  runs: readonly ActiveRun[],
  pods: readonly PodUsage[] | null,
  hibernateAfterMs: number | null,
): SessionRow[] {
  const members = new Map<string, string>();
  for (const s of sandboxes) members.set(s.userId, s.memberName);
  for (const r of runs) members.set(r.userId, r.memberName);
  const rows = [...members].map(([userId, name]): SessionRow => {
    const sandbox = sandboxes.find((s) => s.userId === userId);
    const mine = runs.filter((r) => r.userId === userId);
    const state = mine
      .map((r): SessionState => r.status)
      .reduce<SessionState>((a, b) => (STATE_ORDER[b] < STATE_ORDER[a] ? b : a), "idle");
    const started = sandbox
      ? sandbox.awakeSince
      : new Date(Math.min(...mine.map((r) => r.since.getTime())));
    const pod = sandbox?.sandboxId
      ? pods?.find((p) => p.claimUid === sandbox.sandboxId)
      : undefined;
    const hibernatesAt =
      sandbox && state === "idle" && hibernateAfterMs !== null
        ? new Date(sandbox.lastActiveAt.getTime() + hibernateAfterMs).toISOString()
        : null;
    return {
      member: { id: userId, name },
      agents: [...new Set(mine.map((r) => r.agentName))].sort((a, b) => a.localeCompare(b)),
      state,
      sandbox: sandbox ? "awake" : "asleep",
      startedAt: started.toISOString(),
      hibernatesAt,
      usage: pod ? { cpuCores: pod.cpuCores, memoryBytes: pod.memoryBytes } : null,
    };
  });
  return rows.sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.member.name.localeCompare(b.member.name),
  );
}

export async function teamSessionReport(
  db: KaijuDb,
  source: SessionUsageSource,
  team: { readonly id: string; readonly slug: string },
  now: Date = new Date(),
): Promise<TeamSessionReport> {
  const { settings } = source;
  const rows = await readTeamSessions(db, team.id);
  const metrics = settings
    ? await source.metrics.pods(teamNamespaceName(team, settings))
    : ({ available: false, reason: "not_configured" } as const);
  const hibernation = settings?.hibernation;
  const hibernateAfterMs = hibernation?.enabled
    ? resolveIdleMinutes(rows.idleSetting, hibernation.idleMinutes) * 60_000
    : null;
  const pods = metrics.available ? metrics.pods : null;
  const sessions = sessionRows(rows.sandboxes, rows.runs, pods, hibernateAfterMs);
  return {
    metrics: status(metrics),
    sessions,
    sandboxLimit: limitOf(settings),
    totals: {
      sessions: sessions.length,
      awakeSandboxes: rows.sandboxes.length,
      activeRuns: rows.runs.length,
      usage: pods ? total(pods) : null,
      quota: quotaOf(settings),
    },
    refreshedAt: now.toISOString(),
  };
}

export interface WorkspaceTotals {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly awakeSandboxes: number;
  readonly activeRuns: number;
  readonly usage: Usage | null;
  readonly quota: Usage | null;
}

export interface SiteSessionReport {
  readonly metrics: MetricsStatus;
  readonly workspaces: readonly WorkspaceTotals[];
  readonly nodes: {
    readonly metrics: MetricsStatus;
    readonly items: readonly NodeUsage[];
  };
  readonly refreshedAt: string;
}

/** At most this many namespaces are listed at once (each answer is cached per namespace). */
const CONCURRENCY = 8;
/**
 * Review L1: the Site report waits at most this long for Workspace metrics; reads not answered by
 * then count as "error" (the reader keeps each call under METRICS_CALL_TIMEOUT_MS too, and caches
 * the answer, so the next poll is quick).
 */
export const SITE_METRICS_BUDGET_MS = 2_500;

const TIMED_OUT: Unavailable = { available: false, reason: "error" };

/** `fn` over `items`, CONCURRENCY at a time; nothing new starts, and nothing is awaited, after `deadline`. */
async function mapWithin<T>(
  items: readonly T[],
  fn: (t: T) => Promise<PodMetricsResult>,
  budgetMs: number,
): Promise<PodMetricsResult[]> {
  const out: PodMetricsResult[] = items.map(() => TIMED_OUT);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve();
    }, budgetMs);
  });
  let next = 0;
  const worker = async () => {
    while (!expired && next < items.length) {
      const i = next++;
      const result = await Promise.race([fn(items[i] as T), deadline.then(() => TIMED_OUT)]);
      out[i] = result;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  clearTimeout(timer);
  return out;
}

/** Reasons that hold for every namespace at once (the API or the switch, not one Workspace). */
const GLOBAL_REASONS: ReadonlySet<MetricsUnavailableReason> = new Set([
  "not_configured",
  "disabled",
  "no_metrics_api",
]);

/**
 * The Site-wide notice (review M1): only a reason that holds for the whole cluster, or every
 * Workspace failing. One Workspace's failure marks only its own row "Not available".
 */
function siteStatus(results: readonly PodMetricsResult[], configured: boolean): MetricsStatus {
  if (!configured) return { available: false, reason: "not_configured" };
  const failed = results.filter((r): r is Unavailable => !r.available);
  const global = failed.find((r) => GLOBAL_REASONS.has(r.reason));
  if (global) return status(global);
  const first = failed[0];
  if (first && failed.length === results.length) return status(first);
  return { available: true };
}

export async function siteSessionReport(
  db: KaijuDb,
  source: SessionUsageSource,
  now: Date = new Date(),
  budgetMs: number = SITE_METRICS_BUDGET_MS,
): Promise<SiteSessionReport> {
  const { settings } = source;
  const counts = await readSiteSessionCounts(db);
  const quota = quotaOf(settings);
  const [perTeam, nodes] = await Promise.all([
    settings
      ? mapWithin(counts, (t) => source.metrics.pods(teamNamespaceName(t, settings)), budgetMs)
      : Promise.resolve(counts.map((): PodMetricsResult => NOT_CONFIGURED)),
    settings
      ? Promise.race([
          source.metrics.nodes(),
          new Promise<NodeMetricsResult>((resolve) => {
            setTimeout(() => resolve(TIMED_OUT), budgetMs).unref?.();
          }),
        ])
      : Promise.resolve<NodeMetricsResult>(NOT_CONFIGURED),
  ]);
  return {
    metrics: siteStatus(perTeam, settings !== undefined),
    workspaces: counts.map((t, i) => {
      const m = perTeam[i];
      return { ...t, usage: m?.available ? total(m.pods) : null, quota };
    }),
    nodes: { metrics: status(nodes), items: nodes.available ? nodes.nodes : [] },
    refreshedAt: now.toISOString(),
  };
}
