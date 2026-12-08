import type { KubeClient } from "../../../sandbox/kube.js";
import {
  unavailableReason,
  type MetricsUnavailableReason,
} from "../../../session-usage/metrics.js";

/**
 * The CloudNativePG cluster Kaiju's chart runs (`postgres.mode=cnpg`) and its backups, for the
 * `pg_replication` and `backup_age` checks (KOBE-930). Read-only, through the chart's Role
 * (`systemHealth.cnpg.enabled`: `clusters` get on this cluster only, `backups` list). Each call is
 * bounded; a failure is a reason code, never the error.
 */

export interface CnpgCluster {
  readonly instances: number;
  readonly readyInstances: number;
}

export interface CnpgBackup {
  readonly phase: string;
  /** When it finished (or started, while running); null when the object has neither. */
  readonly at: Date | null;
}

export type CnpgResult<T> =
  | { readonly available: true; readonly value: T }
  | { readonly available: false; readonly reason: MetricsUnavailableReason | "not_found" };

export interface CnpgReader {
  cluster(): Promise<CnpgResult<CnpgCluster>>;
  backups(): Promise<CnpgResult<readonly CnpgBackup[]>>;
}

const API = "postgresql.cnpg.io/v1";
const CALL_TIMEOUT_MS = 2_000;

const int = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : fallback;

const dateOf = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

type Obj = { spec?: Record<string, unknown>; status?: Record<string, unknown> };

export function clusterOf(obj: Obj): CnpgCluster {
  return {
    instances: int(obj.spec?.instances, 1),
    readyInstances: int(obj.status?.readyInstances, 0),
  };
}

/** This cluster's backups, newest first. */
export function backupsOf(items: readonly Obj[], cluster: string): CnpgBackup[] {
  return items
    .filter((b) => (b.spec?.cluster as { name?: unknown } | undefined)?.name === cluster)
    .map((b) => ({
      phase: typeof b.status?.phase === "string" ? b.status.phase : "unknown",
      at: dateOf(b.status?.stoppedAt) ?? dateOf(b.status?.startedAt),
    }))
    .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}

async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("CNPG read timed out")), CALL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createCnpgReader(options: {
  readonly kube: KubeClient;
  readonly namespace: string;
  readonly cluster: string;
}): CnpgReader {
  const { kube, namespace, cluster } = options;
  return {
    async cluster() {
      try {
        const obj = await bounded(
          kube.get({ apiVersion: API, kind: "Cluster", namespace, name: cluster }),
        );
        if (obj === undefined) return { available: false, reason: "not_found" };
        return { available: true, value: clusterOf(obj as Obj) };
      } catch (err) {
        return { available: false, reason: unavailableReason(err) };
      }
    },
    async backups() {
      try {
        const items = await bounded(kube.list(API, "Backup", namespace));
        return { available: true, value: backupsOf(items as Obj[], cluster) };
      } catch (err) {
        return { available: false, reason: unavailableReason(err) };
      }
    },
  };
}
