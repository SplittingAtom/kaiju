import type { KubeObject } from "../sandbox/manifests.js";
import { allKaijuPods } from "./checks/compute/nodes.js";
import {
  containers,
  containerStatuses,
  imageTag,
  isActive,
  nodeInfo,
  podComponent,
  podNode,
  podRequests,
  restartCount,
  type NodeInfo,
} from "./checks/compute/pods.js";
import type { SystemCheckContext } from "./checks.js";

/**
 * The Details tables of the System health page (KOBE-931, spec §3): one row per node (ready,
 * pressures, Kaiju's requested share of CPU and memory, root disk use when Prometheus names the
 * node) and one per Kaiju service (ready of desired, restarts, image tag). Read on the replica that
 * serves the page from the same cached sources the checks use (Kubernetes reads cached 15 s), each
 * bounded; a source that cannot be read leaves its table out with a fixed reason. Node names and
 * image tags only: never addresses, URLs or errors (site admins only, spec §8).
 */

export interface NodeRow {
  readonly name: string;
  readonly ready: boolean;
  /** Conditions under pressure and cordoning, as words ("disk", "memory", "cordoned"). */
  readonly pressures: readonly string[];
  /** Kaiju's pods' requested share of the node's allocatable, 0..1; null when not known. */
  readonly cpuShare: number | null;
  readonly memoryShare: number | null;
  /** Root filesystem used, 0..1, from Prometheus; null without it. */
  readonly diskShare: number | null;
}

export interface ServiceRow {
  readonly component: string;
  readonly ready: number;
  readonly desired: number;
  /** Container restarts of the service's pods since they started. */
  readonly restarts: number | null;
  /** Image tags in use (one, unless a rollout is under way). */
  readonly images: readonly string[];
}

export type Table<T> =
  | { readonly available: true; readonly rows: readonly T[] }
  | { readonly available: false; readonly reason: string };

export interface HealthDetails {
  readonly nodes: Table<NodeRow>;
  readonly services: Table<ServiceRow>;
}

export const DETAILS_TIMEOUT_MS = 3_000;
const NOT_VISIBLE = "Not visible to Kaiju";
const NO_ANSWER = "Couldn't read in time";

type Sources = Pick<SystemCheckContext, "metrics" | "deployments" | "cluster">;

function bounded<T>(work: Promise<Table<T>>, ms: number): Promise<Table<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Table<T>>((resolve) => {
    timer = setTimeout(() => resolve({ available: false, reason: NO_ANSWER }), ms);
  });
  return Promise.race([
    work.catch((): Table<T> => ({ available: false, reason: NOT_VISIBLE })),
    late,
  ]).finally(() => clearTimeout(timer));
}

async function nodeTable(s: Sources): Promise<Table<NodeRow>> {
  const status = s.metrics ? await s.metrics.nodeStatus() : undefined;
  if (status === undefined || !status.available) return { available: false, reason: NOT_VISIBLE };
  const kube = s.cluster?.kube;
  let shares = new Map<string, { cpu: number; memory: number }>();
  if (kube !== undefined) {
    const [nodes, pods] = await Promise.all([kube.nodes(), allKaijuPods(kube)]);
    if (pods.ok) shares = requestedByNode(nodes.map(nodeInfo), pods.value.pods);
  }
  const disk = new Map<string, number>();
  const prom = await s.cluster?.prometheus?.query("nodeDisk");
  if (prom?.ok) {
    for (const sample of prom.samples) {
      const node = sample.labels.node ?? sample.labels.nodename;
      if (node !== undefined) disk.set(node, Math.max(disk.get(node) ?? 0, sample.value));
    }
  }
  const rows = status.nodes
    .map((n): NodeRow => {
      const pressures = [
        n.diskPressure ? "disk" : null,
        n.memoryPressure ? "memory" : null,
        n.pidPressure ? "processes" : null,
        n.unschedulable ? "cordoned" : null,
      ].filter((x): x is string => x !== null);
      const share = shares.get(n.name);
      return {
        name: n.name,
        ready: n.ready,
        pressures,
        cpuShare: share?.cpu ?? null,
        memoryShare: share?.memory ?? null,
        diskShare: disk.get(n.name) ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { available: true, rows };
}

/** Each node's CPU and memory shares requested by Kaiju's active pods (decision D3). */
export function requestedByNode(
  nodes: readonly NodeInfo[],
  pods: readonly KubeObject[],
): Map<string, { cpu: number; memory: number }> {
  const sums = new Map<string, { cpu: number; memory: number }>();
  for (const p of pods) {
    const node = podNode(p);
    if (node === undefined || !isActive(p)) continue;
    const r = podRequests(p);
    const s = sums.get(node) ?? { cpu: 0, memory: 0 };
    sums.set(node, { cpu: s.cpu + r.cpu, memory: s.memory + r.memory });
  }
  return new Map(
    nodes.map((n) => {
      const s = sums.get(n.name) ?? { cpu: 0, memory: 0 };
      return [
        n.name,
        {
          cpu: n.cpuAllocatable ? s.cpu / n.cpuAllocatable : 0,
          memory: n.memoryAllocatable ? s.memory / n.memoryAllocatable : 0,
        },
      ] as const;
    }),
  );
}

async function serviceTable(s: Sources): Promise<Table<ServiceRow>> {
  if (s.deployments === undefined) return { available: false, reason: NOT_VISIBLE };
  const res = await s.deployments.list();
  if (!res.available) return { available: false, reason: NOT_VISIBLE };
  let pods: readonly KubeObject[];
  try {
    pods = (await s.cluster?.kube?.releasePods()) ?? [];
  } catch {
    pods = [];
  }
  const known = pods.length > 0;
  const rows = res.deployments.map((d): ServiceRow => {
    const mine = pods.filter((p) => podComponent(p) === d.component);
    const restarts = mine.reduce(
      (a, p) => a + containerStatuses(p).reduce((b, c) => b + restartCount(c), 0),
      0,
    );
    const images = [
      ...new Set(
        mine.flatMap((p) =>
          containers(p).flatMap((c) => (typeof c.image === "string" ? [imageTag(c.image)] : [])),
        ),
      ),
    ].sort();
    return {
      component: d.component,
      ready: d.available,
      desired: d.desired,
      restarts: known ? restarts : null,
      images,
    };
  });
  return { available: true, rows };
}

export async function readHealthDetails(
  s: Sources,
  timeoutMs: number = DETAILS_TIMEOUT_MS,
): Promise<HealthDetails> {
  const [nodes, services] = await Promise.all([
    bounded(nodeTable(s), timeoutMs),
    bounded(serviceTable(s), timeoutMs),
  ]);
  return { nodes, services };
}
