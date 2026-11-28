import { LABEL_CLAIM_UID } from "../sandbox/constants.js";
import { isKubeStatus, KubeApiError, type KubeClient } from "../sandbox/kube.js";
import { logger } from "../logger.js";
import { bytes, cpuCores } from "./quantities.js";

/**
 * Sandbox and node CPU/memory from the cluster's metrics API (KOBE-851): `metrics.k8s.io`, served
 * by metrics-server (bundled with k3s). Read with `list` only: pod metrics per team namespace (the
 * manager role, bound per team namespace), node metrics and node capacity cluster-wide (the
 * orchestrator role). Under gVisor the numbers are the pod's whole sandbox (the Sentry and the
 * processes it runs), as `kubectl top` shows them.
 *
 * Every answer is cached for `ttlMs` per namespace (and for the nodes), with one request in flight
 * per key, so many open consoles polling every 20 s cost the metrics API one list per key per TTL.
 * A missing metrics API, a missing grant or a failure is an answer too ("not available"), never an
 * error for the caller.
 */

export const METRICS_API_VERSION = "metrics.k8s.io/v1beta1";
export const METRICS_TTL_MS = 15_000;
/**
 * Each metrics read gives up after this (review L1): the console polls, so a hung metrics API
 * answers "error" quickly instead of holding the request for the client's 10 s timeout.
 */
export const METRICS_CALL_TIMEOUT_MS = 2_000;

export type MetricsUnavailableReason =
  /** The install runs no sandboxes on Kubernetes (no sandbox runtime). */
  | "not_configured"
  /** Chart `sandbox.sessionMetrics.enabled: false`. */
  | "disabled"
  /** The cluster serves no metrics.k8s.io (metrics-server missing or not ready). */
  | "no_metrics_api"
  /** The server's ServiceAccount may not read it (an older chart's RBAC). */
  | "forbidden"
  /** Anything else (timeout, API error). */
  | "error";

export type Unavailable = { readonly available: false; readonly reason: MetricsUnavailableReason };

export interface PodUsage {
  readonly name: string;
  /** The agent-sandbox claim UID (= `sandboxes.sandbox_id`); absent for warm-pool pods. */
  readonly claimUid?: string;
  readonly cpuCores: number;
  readonly memoryBytes: number;
}

export interface NodeUsage {
  readonly name: string;
  readonly cpuCores: number;
  readonly memoryBytes: number;
  /** Allocatable capacity, when the Node could be read. */
  readonly cpuAllocatableCores?: number;
  readonly memoryAllocatableBytes?: number;
}

export type PodMetricsResult =
  { readonly available: true; readonly pods: readonly PodUsage[] } | Unavailable;
export type NodeMetricsResult =
  { readonly available: true; readonly nodes: readonly NodeUsage[] } | Unavailable;

/** A Node's health as its conditions say (KOBE-852, the Site console's system health summary). */
export interface NodeCondition {
  readonly name: string;
  readonly ready: boolean;
  /** The kubelet reports disk pressure (it is evicting pods to free disk). */
  readonly diskPressure: boolean;
  readonly memoryPressure: boolean;
  readonly pidPressure: boolean;
  /** Cordoned (`spec.unschedulable`). */
  readonly unschedulable: boolean;
}

export type NodeStatusResult =
  { readonly available: true; readonly nodes: readonly NodeCondition[] } | Unavailable;

export interface MetricsReader {
  pods(namespace: string): Promise<PodMetricsResult>;
  nodes(): Promise<NodeMetricsResult>;
  /**
   * Every Node's conditions, from the same cached Node list as the capacity in `nodes()`
   * (KOBE-852). Unlike `nodes()` it lists nodes without metrics too (a NotReady node reports none),
   * and it needs no metrics API: only the Node list grant.
   */
  nodeStatus(): Promise<NodeStatusResult>;
}

/** No sandbox runtime: every answer is "not configured". */
export const UNCONFIGURED_METRICS: MetricsReader = {
  pods: () => Promise.resolve({ available: false, reason: "not_configured" }),
  nodes: () => Promise.resolve({ available: false, reason: "not_configured" }),
  nodeStatus: () => Promise.resolve({ available: false, reason: "not_configured" }),
};

/** A client error as a reason; logged once per distinct message at warn (no request bodies). */
export function unavailableReason(err: unknown): MetricsUnavailableReason {
  if (err instanceof KubeApiError) {
    if (err.status === 403 || err.status === 401) return "forbidden";
    // 404: the group is not served; 503: its APIService is registered but not available.
    if (err.status === 404 || err.status === 503) return "no_metrics_api";
    return "error";
  }
  const message = err instanceof Error ? err.message : String(err);
  // @kubernetes/client-node resolves the resource through discovery first: an unserved group is
  // "Unrecognized API version and kind" or a failed resource-metadata fetch.
  if (/Unrecognized API version and kind|Failed to fetch resource metadata/i.test(message)) {
    return /\b403\b|forbidden/i.test(message) ? "forbidden" : "no_metrics_api";
  }
  return "error";
}

type Obj = { metadata?: { name?: string; labels?: Record<string, string> } } & Record<
  string,
  unknown
>;

const sum = (values: readonly (number | undefined)[]): number =>
  values.reduce<number>((a, v) => a + (v ?? 0), 0);

function podUsage(item: Obj): PodUsage | undefined {
  const name = item.metadata?.name;
  if (!name) return undefined;
  const containers = Array.isArray(item.containers)
    ? (item.containers as { usage?: { cpu?: unknown; memory?: unknown } }[])
    : [];
  const claimUid = item.metadata?.labels?.[LABEL_CLAIM_UID];
  return {
    name,
    ...(claimUid ? { claimUid } : {}),
    cpuCores: Math.round(sum(containers.map((c) => cpuCores(c.usage?.cpu))) * 1000) / 1000,
    memoryBytes: sum(containers.map((c) => bytes(c.usage?.memory))),
  };
}

function nodeUsage(item: Obj, capacity: ReadonlyMap<string, Obj>): NodeUsage | undefined {
  const name = item.metadata?.name;
  if (!name) return undefined;
  const usage = (item.usage ?? {}) as { cpu?: unknown; memory?: unknown };
  const allocatable = ((capacity.get(name)?.status as { allocatable?: Record<string, unknown> })
    ?.allocatable ?? {}) as { cpu?: unknown; memory?: unknown };
  const cpuAllocatableCores = cpuCores(allocatable.cpu);
  const memoryAllocatableBytes = bytes(allocatable.memory);
  return {
    name,
    cpuCores: cpuCores(usage.cpu) ?? 0,
    memoryBytes: bytes(usage.memory) ?? 0,
    ...(cpuAllocatableCores === undefined ? {} : { cpuAllocatableCores }),
    ...(memoryAllocatableBytes === undefined ? {} : { memoryAllocatableBytes }),
  };
}

const conditionTrue = (item: Obj, type: string): boolean | undefined => {
  const conditions = (item.status as { conditions?: unknown } | undefined)?.conditions;
  if (!Array.isArray(conditions)) return undefined;
  const c = (conditions as { type?: unknown; status?: unknown }[]).find((x) => x.type === type);
  return c === undefined ? undefined : c.status === "True";
};

/** A Node's conditions; one without a Ready condition counts as not ready. */
export function nodeCondition(item: Obj): NodeCondition | undefined {
  const name = item.metadata?.name;
  if (!name) return undefined;
  return {
    name,
    ready: conditionTrue(item, "Ready") === true,
    diskPressure: conditionTrue(item, "DiskPressure") === true,
    memoryPressure: conditionTrue(item, "MemoryPressure") === true,
    pidPressure: conditionTrue(item, "PIDPressure") === true,
    unschedulable: (item.spec as { unschedulable?: unknown } | undefined)?.unschedulable === true,
  };
}

export interface MetricsReaderOptions {
  readonly kube: KubeClient;
  /** Chart `sandbox.sessionMetrics.enabled`. */
  readonly enabled: boolean;
  readonly ttlMs?: number;
  /** Per-call deadline of every Kubernetes read (default METRICS_CALL_TIMEOUT_MS). */
  readonly callTimeoutMs?: number;
  readonly now?: () => number;
}

class MetricsTimeoutError extends Error {}

function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new MetricsTimeoutError(`${what} timed out after ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export function createMetricsReader(options: MetricsReaderOptions): MetricsReader {
  const { kube, enabled } = options;
  const ttlMs = options.ttlMs ?? METRICS_TTL_MS;
  const callTimeoutMs = options.callTimeoutMs ?? METRICS_CALL_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const list = (apiVersion: string, kind: string, namespace?: string) =>
    withDeadline(
      kube.list(apiVersion, kind, namespace),
      callTimeoutMs,
      `list ${kind} in ${namespace ?? "cluster"}`,
    ) as Promise<Obj[]>;
  /**
   * Review M1: a Workspace that never woke a sandbox has no namespace (and no RoleBinding there
   * yet), so its PodMetrics list is refused. That is "no sessions", not a missing grant.
   */
  const namespaceMissing = async (namespace: string): Promise<boolean> => {
    try {
      const ns = await withDeadline(
        kube.get({ apiVersion: "v1", kind: "Namespace", name: namespace }),
        callTimeoutMs,
        `get Namespace ${namespace}`,
      );
      return ns === undefined;
    } catch {
      return false;
    }
  };
  const cache = new Map<string, { at: number; value: Promise<unknown> }>();
  const logged = new Set<string>();

  const cached = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value as Promise<T>;
    const value = load();
    cache.set(key, { at: now(), value });
    // Bound the map: drop entries older than the TTL whenever a new one is added.
    for (const [k, v] of cache) if (now() - v.at >= ttlMs) cache.delete(k);
    return value;
  };

  const fail = (what: string, err: unknown): Unavailable => {
    const reason = unavailableReason(err);
    const message = err instanceof Error ? err.message : String(err);
    if (!logged.has(`${what}:${reason}`)) {
      logged.add(`${what}:${reason}`);
      logger.warn({ reason, err: message }, `session metrics: ${what} not available`);
    }
    return { available: false, reason };
  };

  /** The Node list, shared by the capacity in `nodes()` and `nodeStatus()` (one read per TTL). */
  const nodeList = () => cached("node-list", () => list("v1", "Node"));

  return {
    pods(namespace) {
      if (!enabled) return Promise.resolve({ available: false, reason: "disabled" });
      return cached(`pods:${namespace}`, async (): Promise<PodMetricsResult> => {
        try {
          const items = await list(METRICS_API_VERSION, "PodMetrics", namespace);
          return {
            available: true,
            pods: items.map(podUsage).filter((p): p is PodUsage => p !== undefined),
          };
        } catch (err) {
          if (isKubeStatus(err, 403) || isKubeStatus(err, 404)) {
            if (await namespaceMissing(namespace)) return { available: true, pods: [] };
          }
          return fail("pod metrics", err);
        }
      });
    },
    nodes() {
      if (!enabled) return Promise.resolve({ available: false, reason: "disabled" });
      return cached("nodes", async (): Promise<NodeMetricsResult> => {
        let items: Obj[];
        try {
          items = await list(METRICS_API_VERSION, "NodeMetrics");
        } catch (err) {
          return fail("node metrics", err);
        }
        // Capacity is optional: without it the summary shows usage without percentages.
        const capacity = new Map<string, Obj>();
        try {
          for (const n of await nodeList()) {
            if (n.metadata?.name) capacity.set(n.metadata.name, n);
          }
        } catch (err) {
          fail("node capacity", err);
        }
        return {
          available: true,
          nodes: items
            .map((i) => nodeUsage(i, capacity))
            .filter((n): n is NodeUsage => n !== undefined)
            .sort((a, b) => a.name.localeCompare(b.name)),
        };
      });
    },
    nodeStatus() {
      return cached("node-status", async (): Promise<NodeStatusResult> => {
        try {
          const nodes = (await nodeList())
            .map(nodeCondition)
            .filter((n): n is NodeCondition => n !== undefined)
            .sort((a, b) => a.name.localeCompare(b.name));
          return { available: true, nodes };
        } catch (err) {
          return fail("node status", err);
        }
      });
    },
  };
}
