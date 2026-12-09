import type { IsolationStatus } from "../../../isolation/gate.js";
import { LABEL_TEAM_NAMESPACE } from "../../../sandbox/constants.js";
import type { KubeClient } from "../../../sandbox/kube.js";
import type { KubeObject } from "../../../sandbox/manifests.js";
import { teamOfNamespace } from "../../../sandbox/team-reconcile.js";
import type { SandboxNames } from "../../../sandbox/constants.js";
import { unavailableReason } from "../../../session-usage/metrics.js";
import type { ObjectStoreProbe } from "../storage/object-store.js";
import type { PrometheusClient } from "../storage/prometheus.js";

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
/** Each Kubernetes list gives up after this (a fast check has 3 s in all). */
export const KUBE_READ_TIMEOUT_MS = 2_000;
/** Team namespaces read at once. */
export const TEAM_READ_CONCURRENCY = 8;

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

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`list ${what} timed out`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export function createKubeHealthReader(options: {
  readonly kube: KubeClient;
  readonly releaseNamespace: string;
  readonly names: SandboxNames;
  /** This server's pod name (`HOSTNAME`), to find its own release's pods. */
  readonly selfName?: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
}): KubeHealthReader {
  const { kube } = options;
  const ttl = options.ttlMs ?? KUBE_READ_TTL_MS;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<readonly KubeObject[]> }>();
  const list = (apiVersion: string, kind: string, namespace?: string, selector?: string) => {
    const key = `${apiVersion}/${kind}/${namespace ?? ""}/${selector ?? ""}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = withTimeout(
      kube.list(apiVersion, kind, namespace, selector),
      KUBE_READ_TIMEOUT_MS,
      kind,
    );
    // A failed read is not kept: the next pass tries again.
    value.catch(() => cache.delete(key));
    cache.set(key, { at: now(), value });
    return value;
  };
  return {
    releaseNamespace: options.releaseNamespace,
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

  /** Forgets conditions under `prefix` that were not seen in this pass. */
  keepOnly(prefix: string, seen: ReadonlySet<string>): void {
    for (const key of this.started.keys()) {
      if (key.startsWith(prefix) && !seen.has(key)) this.started.delete(key);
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
