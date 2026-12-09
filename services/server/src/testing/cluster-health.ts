import type { KaijuDb } from "@kaiju/db";
import { KubeApiError } from "../sandbox/kube.js";
import type { KubeObject } from "../sandbox/manifests.js";
import type { SystemCheckContext } from "../system-health/checks.js";
import {
  HealthMemory,
  type ClusterHealthSources,
  type KubeHealthReader,
  type TeamNamespace,
} from "../system-health/checks/compute/sources.js";
import type {
  PromQueryName,
  PromQueryParams,
  PromResult,
  PrometheusClient,
} from "../system-health/checks/storage/prometheus.js";

/**
 * Fake Kubernetes objects and sources for the SH-2 System health checks' unit tests (KOBE-929).
 * Placeholder names only (`node-a`, `ws-a`): this repository is public.
 */

export const NOW = new Date("2026-12-08T12:00:00Z");
export const minutesAgo = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();

export function node(
  name: string,
  over: {
    ready?: boolean;
    unschedulable?: boolean;
    cpu?: string;
    memory?: string;
    images?: string[][];
  } = {},
): KubeObject {
  return {
    apiVersion: "v1",
    kind: "Node",
    metadata: { name },
    spec: over.unschedulable ? { unschedulable: true } : {},
    status: {
      conditions: [{ type: "Ready", status: over.ready === false ? "False" : "True" }],
      allocatable: { cpu: over.cpu ?? "4", memory: over.memory ?? "8Gi" },
      images: (over.images ?? []).map((names) => ({ names, sizeBytes: 1 })),
    },
  };
}

export interface PodOptions {
  namespace?: string;
  component?: string;
  node?: string;
  phase?: string;
  cpu?: string;
  memory?: string;
  image?: string;
  createdMinutesAgo?: number;
  restartCount?: number;
  lastEndedMinutesAgo?: number;
  waiting?: string;
  owner?: string;
  labels?: Record<string, string>;
}

export function pod(name: string, o: PodOptions = {}): KubeObject {
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name,
      uid: `uid-${name}`,
      namespace: o.namespace ?? "kaiju",
      creationTimestamp: minutesAgo(o.createdMinutesAgo ?? 60),
      labels: {
        ...(o.component ? { "app.kubernetes.io/component": o.component } : {}),
        ...o.labels,
      },
      ownerReferences: [
        { apiVersion: "apps/v1", kind: o.owner ?? "ReplicaSet", name: `${name}-rs`, uid: "u" },
      ],
    },
    spec: {
      ...(o.node ? { nodeName: o.node } : {}),
      containers: [
        {
          name: "main",
          image: o.image ?? "registry.example.test/team/kaiju-server:v1",
          resources: { requests: { cpu: o.cpu ?? "100m", memory: o.memory ?? "128Mi" } },
        },
      ],
    },
    status: {
      phase: o.phase ?? "Running",
      containerStatuses: [
        {
          name: "main",
          restartCount: o.restartCount ?? 0,
          state: o.waiting ? { waiting: { reason: o.waiting } } : { running: {} },
          ...(o.lastEndedMinutesAgo !== undefined
            ? { lastState: { terminated: { finishedAt: minutesAgo(o.lastEndedMinutesAgo) } } }
            : {}),
        },
      ],
    },
  };
}

export const kubeError = (status: number) => new KubeApiError(status, `fake ${status}`);

export interface FakeCluster {
  nodes?: KubeObject[] | Error;
  releasePods?: KubeObject[] | Error;
  teams?: TeamNamespace[] | Error;
  /** Per namespace; an Error there fails that namespace only (KOBE-950). */
  teamPods?: PerNamespace;
  warmPools?: PerNamespace | Error;
  pvcs?: PerNamespace | Error;
  events?: PerNamespace | Error;
  longhorn?: KubeObject[] | Error;
}

const answer = async <T>(v: T | Error | undefined, fallback: T): Promise<T> => {
  if (v instanceof Error) throw v;
  return v ?? fallback;
};
type PerNamespace = Record<string, KubeObject[] | Error>;

const byNs = async (v: PerNamespace | Error | undefined, ns: string) => {
  if (v instanceof Error) throw v;
  const items = v?.[ns];
  if (items instanceof Error) throw items;
  return items ?? [];
};

export function fakeReader(c: FakeCluster): KubeHealthReader {
  return {
    releaseNamespace: "kaiju",
    teamNamespacePrefix: "kaiju-team-",
    nodes: () => answer(c.nodes, []),
    releasePods: () => answer(c.releasePods, []),
    teamNamespaces: () => answer(c.teams, []),
    teamPods: (ns) => byNs(c.teamPods, ns),
    warmPools: (ns) => byNs(c.warmPools, ns),
    pvcs: (ns) => byNs(c.pvcs, ns),
    events: (ns) => byNs(c.events, ns),
    longhornVolumes: () => answer(c.longhorn, []),
  };
}

export const fakeProm = (
  answers: Partial<Record<PromQueryName, PromResult>>,
  calls: { name: PromQueryName; params?: PromQueryParams }[] = [],
): PrometheusClient => ({
  query: async (name, params) => {
    calls.push({ name, ...(params ? { params } : {}) });
    return answers[name] ?? { ok: true, samples: [] };
  },
});

export const samples = (...values: [number, Record<string, string>?][]): PromResult => ({
  ok: true,
  samples: values.map(([value, labels]) => ({ value, labels: labels ?? {} })),
});

export function clusterCtx(
  cluster: Partial<ClusterHealthSources> & { fake?: FakeCluster },
  over: Partial<SystemCheckContext> = {},
): SystemCheckContext {
  const { fake, ...rest } = cluster;
  return {
    db: { execute: async () => ({ rows: [] }) } as unknown as KaijuDb,
    now: NOW,
    cluster: {
      memory: new HealthMemory(),
      ...(fake ? { kube: fakeReader(fake) } : {}),
      ...rest,
    },
    ...over,
  };
}
