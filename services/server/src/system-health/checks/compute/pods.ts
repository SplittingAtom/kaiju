import type { KubeObject } from "../../../sandbox/manifests.js";
import { bytes, cpuCores } from "../../../session-usage/quantities.js";

/** Plain readers of the pod and node fields the SH-2 checks use (KOBE-929). */

type ContainerSpec = { image?: unknown; resources?: { requests?: Record<string, unknown> } };
type ContainerStatus = {
  name?: unknown;
  image?: unknown;
  restartCount?: unknown;
  state?: { waiting?: { reason?: unknown } };
  lastState?: { terminated?: { finishedAt?: unknown } };
};

const spec = (o: KubeObject) => (o.spec ?? {}) as Record<string, unknown>;
const status = (o: KubeObject) => (o.status ?? {}) as Record<string, unknown>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export const podPhase = (p: KubeObject): string => String(status(p).phase ?? "Unknown");
export const podNode = (p: KubeObject): string | undefined => {
  const n = spec(p).nodeName;
  return typeof n === "string" && n !== "" ? n : undefined;
};
export const podComponent = (p: KubeObject): string =>
  p.metadata.labels?.["app.kubernetes.io/component"] ?? p.metadata.name;
/** Still holds its requests on a node: scheduled and not finished. */
export const isActive = (p: KubeObject): boolean =>
  podNode(p) !== undefined && podPhase(p) !== "Succeeded" && podPhase(p) !== "Failed";

export const containers = (p: KubeObject): ContainerSpec[] => arr(spec(p).containers);
export const containerStatuses = (p: KubeObject): ContainerStatus[] =>
  arr(status(p).containerStatuses);

/** The pod's requested CPU (cores) and memory (bytes): its containers' requests. */
export function podRequests(p: KubeObject): { cpu: number; memory: number } {
  let cpu = 0;
  let memory = 0;
  for (const c of containers(p)) {
    cpu += cpuCores(c.resources?.requests?.cpu) ?? 0;
    memory += bytes(c.resources?.requests?.memory) ?? 0;
  }
  return { cpu, memory };
}

const time = (v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

export const createdAt = (o: KubeObject): number | null => time(o.metadata.creationTimestamp);
export const lastEndedAt = (c: ContainerStatus): number | null =>
  time(c.lastState?.terminated?.finishedAt);
export const restartCount = (c: ContainerStatus): number =>
  typeof c.restartCount === "number" && c.restartCount >= 0 ? c.restartCount : 0;
export const waitingReason = (c: ContainerStatus): string | undefined => {
  const r = c.state?.waiting?.reason;
  return typeof r === "string" ? r : undefined;
};

export interface NodeInfo {
  readonly name: string;
  readonly ready: boolean;
  readonly unschedulable: boolean;
  readonly cpuAllocatable: number | undefined;
  readonly memoryAllocatable: number | undefined;
  /** Every name the node lists for its images (tags and digests). */
  readonly images: ReadonlySet<string>;
  /** How many images the node lists (the kubelet lists at most 50 by default). */
  readonly imageCount: number;
}

export function nodeInfo(n: KubeObject): NodeInfo {
  const s = status(n);
  const conditions = arr<{ type?: unknown; status?: unknown }>(s.conditions);
  const allocatable = (s.allocatable ?? {}) as Record<string, unknown>;
  const images = arr<{ names?: unknown }>(s.images);
  return {
    name: n.metadata.name,
    ready: conditions.some((c) => c.type === "Ready" && c.status === "True"),
    unschedulable: spec(n).unschedulable === true,
    cpuAllocatable: cpuCores(allocatable.cpu),
    memoryAllocatable: bytes(allocatable.memory),
    images: new Set(
      images.flatMap((i) =>
        arr<unknown>(i.names).filter((x): x is string => typeof x === "string"),
      ),
    ),
    imageCount: images.length,
  };
}

/**
 * An image reference in the form nodes list it: a registry host, `library/` for Docker Hub's
 * official images, and `:latest` when neither a tag nor a digest is given.
 */
export function normaliseImage(ref: string): string {
  let r = ref.trim();
  const first = r.split("/")[0] ?? "";
  const hasRegistry =
    r.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost");
  if (!hasRegistry) r = `docker.io/${r.includes("/") ? r : `library/${r}`}`;
  const last = r.slice(r.lastIndexOf("/") + 1);
  if (!last.includes(":") && !last.includes("@")) r = `${r}:latest`;
  return r;
}

/** The image's tag (or short digest), for display. */
export function imageTag(ref: string): string {
  const r = normaliseImage(ref);
  const at = r.indexOf("@");
  if (at >= 0) return r.slice(at + 1, at + 1 + 19);
  const last = r.slice(r.lastIndexOf("/") + 1);
  return last.slice(last.indexOf(":") + 1);
}

/** Built by Kaiju (`<registry>/kaiju-<name>`, or `kobe-<name>` from before the rename). */
export function isKaijuImage(ref: string): boolean {
  const r = normaliseImage(ref);
  const name = r.slice(r.lastIndexOf("/") + 1);
  return /^(kaiju|kobe)-[a-z0-9-]+[:@]/.test(name);
}
