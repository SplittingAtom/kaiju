import { hostname } from "node:os";
import type { IsolationStatus } from "../../../isolation/gate.js";
import type { KubeClient } from "../../../sandbox/kube.js";
import { namesOf } from "../../../sandbox/constants.js";
import type { SandboxSettings } from "../../../sandbox/config.js";
import type { S3Settings } from "../../../workspace-sync/s3.js";
import { createObjectStoreProbe } from "../storage/object-store.js";
import { createPrometheusClient } from "../storage/prometheus.js";
import { createKubeHealthReader, HealthMemory, type ClusterHealthSources } from "./sources.js";

/**
 * Builds SH-2's sources for the System health runner (KOBE-929): called once per server process
 * (`startup/process-jobs.ts`), so the cached reads and the memory last as long as the runner.
 */
export function createClusterHealthSources(options: {
  readonly kube?: KubeClient;
  readonly sandbox?: SandboxSettings;
  readonly isolation?: () => IsolationStatus;
  readonly prometheusUrl?: string | undefined;
  readonly prometheusToken?: string | undefined;
  readonly longhornNamespace?: string | undefined;
  readonly s3?: S3Settings | undefined;
  /** This pod's name (default: the host name, which Kubernetes sets to the pod name). */
  readonly selfName?: string;
}): ClusterHealthSources {
  const selfName = options.selfName ?? hostname();
  const s = options.sandbox;
  return {
    ...(options.kube && s
      ? {
          kube: createKubeHealthReader({
            kube: options.kube,
            releaseNamespace: s.releaseNamespace,
            names: namesOf(s),
            selfName,
          }),
          sandboxImage: s.image,
          volumeLossGraceMinutes: s.volumeLoss.graceMinutes,
          releaseNamespace: s.releaseNamespace,
        }
      : {}),
    prometheus: createPrometheusClient({
      url: options.prometheusUrl,
      ...(options.prometheusToken ? { token: options.prometheusToken } : {}),
    }),
    ...(options.isolation ? { isolation: options.isolation } : {}),
    ...(options.longhornNamespace ? { longhornNamespace: options.longhornNamespace } : {}),
    ...(options.s3
      ? { objectStore: createObjectStoreProbe({ settings: options.s3, serverId: selfName }) }
      : {}),
    memory: new HealthMemory(),
  };
}
