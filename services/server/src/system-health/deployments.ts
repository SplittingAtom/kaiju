import type { KubeClient } from "../sandbox/kube.js";
import { unavailableReason, type Unavailable } from "../session-usage/metrics.js";

/**
 * Kaiju's Deployments in the release namespace and their replicas (KOBE-852, the "Kaiju services"
 * system health check). Read-only (`deployments list` in the release namespace, chart
 * `sandbox-rbac.yaml`), cached briefly, bounded per call. Kaiju's own are the ones the chart labels
 * `helm.sh/chart: kaiju-<version>`; anything else in the namespace is not Kaiju's to report.
 */
export interface DeploymentReplicas {
  /** `app.kubernetes.io/component` (server, web, model-gateway…), else the Deployment's name. */
  readonly component: string;
  readonly desired: number;
  readonly available: number;
}

export type DeploymentsResult =
  | { readonly available: true; readonly deployments: readonly DeploymentReplicas[] }
  | Unavailable;

export interface DeploymentReader {
  list(): Promise<DeploymentsResult>;
}

export const DEPLOYMENTS_TTL_MS = 15_000;
const CALL_TIMEOUT_MS = 2_000;

type Obj = {
  metadata?: { name?: string; labels?: Record<string, string> };
  spec?: { replicas?: unknown };
  status?: { availableReplicas?: unknown };
};

const count = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : fallback;

/** The chart's Deployments only, scaled to zero ones left out (nothing to be ready). */
export function kaijuDeployments(items: readonly Obj[]): DeploymentReplicas[] {
  return items
    .filter((d) => d.metadata?.labels?.["helm.sh/chart"]?.startsWith("kaiju-") === true)
    .map((d) => ({
      component: d.metadata?.labels?.["app.kubernetes.io/component"] ?? d.metadata?.name ?? "?",
      // Kubernetes defaults spec.replicas to 1.
      desired: count(d.spec?.replicas, 1),
      available: count(d.status?.availableReplicas, 0),
    }))
    .filter((d) => d.desired > 0)
    .sort((a, b) => a.component.localeCompare(b.component));
}

export function createDeploymentReader(options: {
  readonly kube: KubeClient;
  readonly namespace: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
}): DeploymentReader {
  const ttlMs = options.ttlMs ?? DEPLOYMENTS_TTL_MS;
  const now = options.now ?? Date.now;
  let hit: { at: number; value: Promise<DeploymentsResult> } | undefined;
  const load = async (): Promise<DeploymentsResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const items = await Promise.race([
        options.kube.list("apps/v1", "Deployment", options.namespace),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("list Deployment timed out")), CALL_TIMEOUT_MS);
        }),
      ]);
      return { available: true, deployments: kaijuDeployments(items as Obj[]) };
    } catch (err) {
      return { available: false, reason: unavailableReason(err) };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    list() {
      if (hit === undefined || now() - hit.at >= ttlMs) hit = { at: now(), value: load() };
      return hit.value;
    },
  };
}
