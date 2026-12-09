import type { IsolationStatus } from "../../../isolation/gate.js";
import { LABEL_TEAM_NAMESPACE } from "../../../sandbox/constants.js";
import type { KubeClient } from "../../../sandbox/kube.js";
import type { KubeObject } from "../../../sandbox/manifests.js";
import { teamOfNamespace } from "../../../sandbox/team-reconcile.js";
import type { SandboxNames } from "../../../sandbox/constants.js";
import { unavailableReason } from "../../../session-usage/metrics.js";
import type { ObjectStoreProbe } from "../storage/object-store.js";
import type { PrometheusClient } from "../storage/prometheus.js";
import { sql } from "@kaiju/db";
import type { SystemCheckContext } from "../../checks.js";
import { mapLimit, plural, someOf, type Result } from "./common.js";

/**
 * What the compute and storage checks read (KOBE-929, SH-2): cached Kubernetes reads, the optional
 * Prometheus, the isolation gate's last state, the object-store probe, and a little memory of
 * what earlier passes saw (how long a condition has lasted, restart counts). Every part is
 * optional: a missing one makes its checks `unknown` with a reason.
 *
 * Kubernetes reads are list-only and stay inside the grants of spec §6.1: Nodes (cluster), pods
 * in the release namespace, and per team namespace pods, events, PVCs and warm pools. Never a
 * cluster-wide pod list (decision D3).
 */
export interface ClusterHealthSources {
  readonly kube?: KubeHealthReader;
  readonly prometheus?: PrometheusClient;
  /** The isolation gate's last known state (the isolation page's check). */
  readonly isolation?: () => IsolationStatus;
  /** Absent: object storage is not configured. */
  readonly objectStore?: ObjectStoreProbe;
  /** The sandbox image sandboxes run (chart `sandbox.image`). */
  readonly sandboxImage?: string;
  /** Longhorn's namespace when `systemHealth.longhorn.enabled`; absent: the check is off. */
  readonly longhornNamespace?: string;
  /** How long a volume's node must stay down before the volume counts as lost (KOBE-739). */
  readonly volumeLossGraceMinutes?: number;
  /** The release namespace (Prometheus scrape targets are looked up there). */
  readonly releaseNamespace?: string;
  readonly memory: HealthMemory;
}

export interface TeamNamespace {
  readonly namespace: string;
  /** The Workspace's slug (site admins see Workspaces already, spec §8). */
  readonly slug: string;
}

export interface KubeHealthReader {
  readonly releaseNamespace: string;
  /** The team namespace prefix in force (Prometheus queries filter by it, KOBE-950). */
  readonly teamNamespacePrefix: string;
  nodes(): Promise<readonly KubeObject[]>;
  /** Kaiju's own pods in the release namespace. */
  releasePods(): Promise<readonly KubeObject[]>;
  teamNamespaces(): Promise<readonly TeamNamespace[]>;
  teamPods(namespace: string): Promise<readonly KubeObject[]>;
  warmPools(namespace: string): Promise<readonly KubeObject[]>;
  pvcs(namespace: string): Promise<readonly KubeObject[]>;
  events(namespace: string): Promise<readonly KubeObject[]>;
  longhornVolumes(namespace: string): Promise<readonly KubeObject[]>;
}

/** Reads are shared by the checks of one pass (they run in parallel) for this long. */
export const KUBE_READ_TTL_MS = 15_000;
/**
 * Each Kubernetes list gives up after this (a fast check has 3 s in all), and its HTTP request is
 * aborted then (KOBE-950), so a slow API server never collects lists left running.
 */
export const KUBE_READ_TIMEOUT_MS = 2_000;
/** Team namespaces read at once. */
export const TEAM_READ_CONCURRENCY = 8;
/** Lists are paged at this many items (KOBE-950: bounded memory per answer). */
export const KUBE_LIST_PAGE_SIZE = 500;
/** A list longer than this is refused rather than read whole (it then answers unknown). */
export const KUBE_LIST_MAX_ITEMS = 5_000;

const COMPONENT = "app.kubernetes.io/component";
const INSTANCE = "app.kubernetes.io/instance";
const NAME = "app.kubernetes.io/name";

/**
 * Kaiju's pods among the release namespace's: those of the same Helm release and app as this
 * server's own pod (found by its name), else (own pod not found) every pod with a component label.
 */
export function kaijuPods(items: readonly KubeObject[], selfName?: string): KubeObject[] {
  const self = selfName ? items.find((p) => p.metadata.name === selfName) : undefined;
  const instance = self?.metadata.labels?.[INSTANCE];
  const app = self?.metadata.labels?.[NAME];
  return items.filter((p) => {
    const labels = p.metadata.labels ?? {};
    if (labels[COMPONENT] === undefined) return false;
    if (instance === undefined) return true;
    return labels[INSTANCE] === instance && (app === undefined || labels[NAME] === app);
  });
}

/**
 * Runs `start` with a signal that aborts after `ms`; rejects then even if the request ignores the
 * signal. The signal's abort is what cancels the HTTP request (KOBE-950).
 */
function withDeadline<T>(start: (signal: AbortSignal) => Promise<T>, ms: number, what: string) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`list ${what} timed out`));
    }, ms);
  });
  return Promise.race([start(controller.signal), deadline]).finally(() => clearTimeout(timer));
}

export function createKubeHealthReader(options: {
  readonly kube: KubeClient;
  readonly releaseNamespace: string;
  readonly names: SandboxNames;
  /** This server's pod name (`HOSTNAME`), to find its own release's pods. */
  readonly selfName?: string;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}): KubeHealthReader {
  const { kube } = options;
  const ttl = options.ttlMs ?? KUBE_READ_TTL_MS;
  const timeoutMs = options.timeoutMs ?? KUBE_READ_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<readonly KubeObject[]> }>();
  const list = (apiVersion: string, kind: string, namespace?: string, selector?: string) => {
    const key = `${apiVersion}/${kind}/${namespace ?? ""}/${selector ?? ""}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = withDeadline(
      (signal) =>
        kube.list(apiVersion, kind, namespace, selector, {
          signal,
          pageSize: KUBE_LIST_PAGE_SIZE,
          maxItems: KUBE_LIST_MAX_ITEMS,
        }),
      timeoutMs,
      kind,
    );
    // A failed read is not kept: the next pass tries again.
    value.catch(() => cache.delete(key));
    cache.set(key, { at: now(), value });
    return value;
  };
  return {
    releaseNamespace: options.releaseNamespace,
    teamNamespacePrefix: options.names.prefix,
    nodes: () => list("v1", "Node"),
    releasePods: async () =>
      kaijuPods(await list("v1", "Pod", options.releaseNamespace), options.selfName),
    teamNamespaces: async () => {
      const items = await list("v1", "Namespace", undefined, `${LABEL_TEAM_NAMESPACE}=true`);
      return items.flatMap((ns) => {
        const team = teamOfNamespace(ns, options.names);
        if (!team || ns.metadata.deletionTimestamp) return [];
        return [{ namespace: ns.metadata.name, slug: team.slug }];
      });
    },
    teamPods: (ns) => list("v1", "Pod", ns),
    warmPools: (ns) => list("extensions.agents.x-k8s.io/v1beta1", "SandboxWarmPool", ns),
    pvcs: (ns) => list("v1", "PersistentVolumeClaim", ns),
    events: (ns) => list("v1", "Event", ns),
    longhornVolumes: (ns) => list("longhorn.io/v1beta2", "Volume", ns),
  };
}

/**
 * The reason a Kubernetes read failed, as a fixed sentence (spec §6.3: never the raw error, which
 * may hold internal addresses).
 */
export function readFailure(err: unknown, what: string): string {
  switch (unavailableReason(err)) {
    case "forbidden":
      return `Kaiju has no permission to list ${what}`;
    case "no_metrics_api":
      return `${capitalise(what)} not available in this cluster`;
    default:
      return `Couldn't list ${what}`;
  }
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type TeamReads<T> =
  | {
      readonly ok: true;
      readonly teams: { readonly team: TeamNamespace; readonly items: readonly T[] }[];
      /** Team namespaces whose read failed (being deleted, refused, timed out). */
      readonly failed: readonly TeamNamespace[];
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Reads every team namespace, at most `TEAM_READ_CONCURRENCY` at once (KOBE-950 ac-1): one failing
 * namespace is counted in `failed` and the rest still answer. Fails as a whole only when the
 * namespace list fails (reason worded with `namespacesWhat`) or every namespace failed.
 */
export async function readTeams<T>(
  kube: KubeHealthReader,
  what: string,
  read: (namespace: string) => Promise<readonly T[]>,
  namespacesWhat = what,
): Promise<TeamReads<T>> {
  let teams: readonly TeamNamespace[];
  try {
    teams = await kube.teamNamespaces();
  } catch (err) {
    return { ok: false, reason: readFailure(err, namespacesWhat) };
  }
  const results = await mapLimit(teams, TEAM_READ_CONCURRENCY, async (team) => {
    try {
      return { team, items: await read(team.namespace) };
    } catch (err) {
      return { team, err };
    }
  });
  const answered = results.flatMap((r) => ("items" in r ? [{ team: r.team, items: r.items }] : []));
  const failed = results.filter((r) => "err" in r);
  if (failed.length > 0 && answered.length === 0) {
    return { ok: false, reason: readFailure(failed[0]?.err, what) };
  }
  return { ok: true, teams: answered, failed: failed.map((r) => r.team) };
}

/** A team namespace unread this long on every pass turns the row Warning (review of #880). */
export const UNREAD_WARN_MS = 10 * 60_000;

/**
 * Says how many Workspaces could not be read (KOBE-950 ac-1): the status stands for the others.
 * When the same namespace has stayed unread for over `UNREAD_WARN_MS` and its Workspace is not
 * being deleted (`teams.state`), an OK row turns Warning and names it; a worse status is kept.
 */
export async function withUnread(
  ctx: SystemCheckContext,
  checkId: string,
  result: Result,
  failed: readonly TeamNamespace[],
): Promise<Result> {
  const memory = ctx.cluster?.memory;
  const now = ctx.now.getTime();
  const prefix = `unread:${checkId}:`;
  const seen = new Set(failed.map((t) => `${prefix}${t.namespace}`));
  const long = failed.filter((t) => {
    const held = memory?.heldFor(`${prefix}${t.namespace}`, true, now) ?? null;
    return held !== null && held >= UNREAD_WARN_MS;
  });
  memory?.keepOnly(prefix, seen);
  if (failed.length === 0) return result;
  const note = `${plural(failed.length, "Workspace")} not read`;
  const stuck = long.length > 0 ? await notDeleting(ctx, long) : [];
  if (stuck.length === 0) return { ...result, label: `${result.label} (${note})` };
  const label = `${result.label} (${note}; ${someOf(stuck.map((t) => t.slug))} for over ${UNREAD_WARN_MS / 60_000} minutes)`;
  return { ...result, label, status: result.status === "green" ? "yellow" : result.status };
}

/** The namespaces whose Workspace is not in deletion; none when that cannot be told. */
async function notDeleting(
  ctx: SystemCheckContext,
  teams: readonly TeamNamespace[],
): Promise<readonly TeamNamespace[]> {
  try {
    // `teams` is a Site table (D6); slugs are unique. Drizzle expands the array to ($1, $2, …).
    const res = await ctx.db.execute<{ slug: string }>(sql`
      SELECT slug FROM teams
       WHERE state = 'deleting' AND slug IN ${teams.map((t) => t.slug)}`);
    const deleting = new Set(res.rows.map((r) => r.slug));
    return teams.filter((t) => !deleting.has(t.slug));
  } catch {
    return []; // can't tell whether it is being deleted: no Warning
  }
}

/** One hour of restart-count samples per container. */
const RESTART_WINDOW_MS = 3_600_000;

/**
 * What earlier passes saw: when a condition began (for "for more than N minutes" rules) and
 * restart-count samples (restarts within the last hour). Lives as long as the runner; a new
 * runner (failover) starts over, so a long-standing condition counts from its first look.
 */
export class HealthMemory {
  private readonly started = new Map<string, number>();
  private readonly samples = new Map<string, { at: number; count: number }[]>();

  /** Milliseconds the condition `key` has held, 0 when it starts now; null when it does not hold. */
  heldFor(key: string, holds: boolean, now: number): number | null {
    if (!holds) {
      this.started.delete(key);
      return null;
    }
    const since = this.started.get(key) ?? now;
    this.started.set(key, since);
    return now - since;
  }

  /**
   * Forgets conditions under `prefix` that were not seen in this pass, except those under one of
   * `unread` (prefixes of what this pass could not read: their clocks keep running, KOBE-950).
   */
  keepOnly(prefix: string, seen: ReadonlySet<string>, unread: readonly string[] = []): void {
    for (const key of this.started.keys()) {
      if (!key.startsWith(prefix) || seen.has(key)) continue;
      if (unread.some((u) => key.startsWith(u))) continue;
      this.started.delete(key);
    }
  }

  /**
   * Restarts of a container within the last hour: its count now minus the oldest sample of the
   * hour. First seen now: 1 when it last ended within the hour (it restarted at least once), else 0.
   */
  restartsInHour(key: string, count: number, lastEndedAt: number | null, now: number): number {
    const kept = (this.samples.get(key) ?? []).filter((s) => now - s.at < RESTART_WINDOW_MS);
    const oldest = kept[0];
    kept.push({ at: now, count });
    this.samples.set(key, kept);
    if (oldest !== undefined) return Math.max(0, count - oldest.count);
    return lastEndedAt !== null && now - lastEndedAt < RESTART_WINDOW_MS && count > 0 ? 1 : 0;
  }

  /** Drops restart samples of containers no longer listed. */
  keepRestarts(seen: ReadonlySet<string>): void {
    for (const key of this.samples.keys()) if (!seen.has(key)) this.samples.delete(key);
  }
}
