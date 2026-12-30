import { ANNOTATION_CONFIG_GENERATION } from "./constants.js";
import type { SandboxSettings } from "./config.js";
import { KubeApiError, isKubeStatus, type KubeClient, type ObjectRef } from "./kube.js";
import { logger } from "../logger.js";
import type { KubeObject } from "./manifests.js";

/**
 * KOBE-1166: during a rolling upgrade a server or scheduler pod still on the previous config must
 * never put back a team object (a NetworkPolicy, a SandboxTemplate) that a pod on the new config
 * already wrote, e.g. re-allow a just-withdrawn model gateway.
 *
 * The generation is the Helm revision the config was rendered in (`configGeneration.value`, the
 * same for the server and the scheduler of one release). The chart also renders it into a
 * ConfigMap, which Helm applies before it rolls any Deployment; that ConfigMap is the generation
 * in force. Equality with it, not "greater than": a `helm rollback` re-applies an older release's
 * manifests verbatim (an older revision number becomes current again) and a reinstall starts at 1,
 * so only the ConfigMap knows which generation is current. A process whose generation is not the
 * current one writes nothing in the namespace. Every object the team convergence writes (the
 * namespace, RoleBinding, NetworkPolicies, quotas, LimitRange, ServiceAccount, pull Secrets,
 * SandboxTemplates, warm pools) carries the generation that wrote it: one written by another
 * generation sends the writer back to the ConfigMap before it overwrites, and the write is
 * conditional (an apply with the resourceVersion read, a create for an absent object; 409: read
 * again), so a newer pod's write in between is never lost. A missing ConfigMap (a rollback to a
 * chart from before it) counts as not current.
 */

/**
 * The kinds the guard reads before it writes them, and the chart role that must grant `get`
 * (charts/kaiju/tests/config-generation.test.ts): the orchestrator ClusterRole is bound
 * cluster-wide, the manager role per team namespace (by the RoleBinding, written before the rest).
 * `byName`: the grant is limited to the one object (the server's RoleBinding).
 */
export const GUARDED_KINDS: readonly {
  readonly kind: string;
  readonly group: string;
  readonly resource: string;
  readonly role: "orchestrator" | "manager";
  readonly byName?: true;
}[] = [
  { kind: "Namespace", group: "", resource: "namespaces", role: "orchestrator" },
  {
    kind: "RoleBinding",
    group: "rbac.authorization.k8s.io",
    resource: "rolebindings",
    role: "orchestrator",
    byName: true,
  },
  {
    kind: "NetworkPolicy",
    group: "networking.k8s.io",
    resource: "networkpolicies",
    role: "manager",
  },
  { kind: "ResourceQuota", group: "", resource: "resourcequotas", role: "manager" },
  { kind: "LimitRange", group: "", resource: "limitranges", role: "manager" },
  { kind: "ServiceAccount", group: "", resource: "serviceaccounts", role: "manager" },
  {
    kind: "SandboxTemplate",
    group: "extensions.agents.x-k8s.io",
    resource: "sandboxtemplates",
    role: "manager",
  },
  {
    kind: "SandboxWarmPool",
    group: "extensions.agents.x-k8s.io",
    resource: "sandboxwarmpools",
    role: "manager",
  },
];

/**
 * Never read (the server holds no Secret reads in team namespaces, by design): the pull Secret
 * copies are written after a fresh ConfigMap check instead. Their content is the release
 * namespace's Secret, not this config, so a late write cannot change what sandboxes may reach.
 */
export const WRITE_ONLY_KINDS: readonly string[] = ["Secret"];

/** A process on a config that is not the one in force: the namespace is left as it is. */
export class StaleConfigGenerationError extends Error {
  constructor(
    readonly namespace: string,
    readonly generation: number,
    readonly current: number | undefined,
  ) {
    super(
      `team namespace ${namespace} left alone: this process runs config generation ${generation}, ` +
        `the chart's current one is ${current ?? "unknown"} (a rolling upgrade or rollback in progress)`,
    );
    this.name = "StaleConfigGenerationError";
  }
}

/** Conditional writes retried when the object changed between the read and the write. */
export const GUARDED_WRITE_ATTEMPTS = 4;

export interface ConfigGenerationGuard {
  /** Whether the guard is on (the chart gave a generation). */
  readonly enabled: boolean;
  /** Throws StaleConfigGenerationError unless this process's generation is the current one. */
  assertCurrent(namespace: string): Promise<void>;
  /**
   * Writes `object` stamped with this generation, unless the current generation is another one
   * (StaleConfigGenerationError): an existing object by an apply conditional on the
   * resourceVersion read, an absent one by a plain create (409 when someone created it first;
   * both read again). `write` is the apply to use for existing objects (e.g. with RBAC retries).
   */
  apply(object: KubeObject, write?: (object: KubeObject) => Promise<unknown>): Promise<void>;
}

const refOf = (object: KubeObject): ObjectRef => ({
  apiVersion: object.apiVersion,
  kind: object.kind,
  name: object.metadata.name,
  ...(object.metadata.namespace ? { namespace: object.metadata.namespace } : {}),
});

/** The generation in a chart ConfigMap's `generation` key; undefined when absent or malformed. */
export function generationOf(configMap: KubeObject | undefined): number | undefined {
  const data = (configMap as { data?: Record<string, unknown> } | undefined)?.data;
  const raw = data?.generation;
  if (typeof raw !== "string" || !/^[1-9]\d{0,9}$/.test(raw)) return undefined;
  return Number(raw);
}

export function createConfigGenerationGuard(
  kube: KubeClient,
  settings: Pick<SandboxSettings, "configGeneration" | "releaseNamespace">,
): ConfigGenerationGuard {
  const config = settings.configGeneration;
  if (!config) {
    return {
      enabled: false,
      assertCurrent: async () => {},
      apply: async (object, write = (o) => kube.apply(o)) => {
        await write(object);
      },
    };
  }
  const mine = config.value;
  const stamp = String(mine);
  const configMapRef: ObjectRef = {
    apiVersion: "v1",
    kind: "ConfigMap",
    name: config.configMap,
    namespace: settings.releaseNamespace,
  };

  const assertCurrent = async (namespace: string): Promise<void> => {
    const cm = await kube.get(configMapRef);
    if (!cm) {
      // A rollback to a chart from before KOBE-1166 deletes it: whatever runs now, it is not this
      // process's config. Fail closed for writes; sandbox setup still uses what is in place.
      logger.warn(
        {
          namespace,
          generation: mine,
          configMap: `${settings.releaseNamespace}/${config.configMap}`,
        },
        "config generation ConfigMap missing (a rollback to an older chart?): writing nothing into the team namespace",
      );
      throw new StaleConfigGenerationError(namespace, mine, undefined);
    }
    const current = generationOf(cm);
    if (current === undefined) {
      // The chart always renders it: missing or malformed is a broken install, not a rollout.
      throw new Error(
        `ConfigMap ${settings.releaseNamespace}/${config.configMap} has no valid generation; ` +
          `team namespace ${namespace} not converged`,
      );
    }
    if (current !== mine) throw new StaleConfigGenerationError(namespace, mine, current);
  };

  /** The read before a write; a failure names the object and keeps its status (403 retries). */
  const readBeforeWrite = async (
    object: KubeObject,
    namespace: string,
  ): Promise<KubeObject | undefined> => {
    try {
      return await kube.get(refOf(object));
    } catch (err) {
      const what = `${object.kind} ${object.metadata.namespace ? `${namespace}/` : ""}${object.metadata.name}`;
      const message = `config generation guard could not read ${what} before writing it: ${err instanceof Error ? err.message : String(err)}`;
      if (err instanceof KubeApiError) throw new KubeApiError(err.status, message);
      throw new Error(message, { cause: err });
    }
  };

  const apply = async (
    object: KubeObject,
    write: (object: KubeObject) => Promise<unknown> = (o) => kube.apply(o),
  ): Promise<void> => {
    const namespace = object.metadata.namespace ?? object.metadata.name;
    const stampedWith = (rv?: string): KubeObject => ({
      ...object,
      metadata: {
        ...object.metadata,
        annotations: { ...object.metadata.annotations, [ANNOTATION_CONFIG_GENERATION]: stamp },
        // Server-side apply honours resourceVersion as a precondition (409 when it changed).
        ...(rv ? { resourceVersion: rv } : {}),
      },
    });
    if (WRITE_ONLY_KINDS.includes(object.kind)) {
      await assertCurrent(namespace);
      await write(stampedWith());
      return;
    }
    for (let attempt = 0; attempt < GUARDED_WRITE_ATTEMPTS; attempt++) {
      const existing = await readBeforeWrite(object, namespace);
      // Absent, unstamped (an older chart wrote it) or another generation's: ask the ConfigMap.
      if (existing?.metadata.annotations?.[ANNOTATION_CONFIG_GENERATION] !== stamp) {
        await assertCurrent(namespace);
      }
      const stamped = stampedWith(existing?.metadata.resourceVersion);
      try {
        // Absent: create only if still absent, so a newer pod's create in between is never lost.
        if (existing) await write(stamped);
        else await kube.create(stamped);
        return;
      } catch (err) {
        if (isKubeStatus(err, 409)) continue; // changed or created since the read: read again
        throw err;
      }
    }
    throw new Error(
      `${object.kind} ${namespace}/${object.metadata.name} kept changing during the write ` +
        `(${GUARDED_WRITE_ATTEMPTS} attempts)`,
    );
  };

  return { enabled: true, assertCurrent, apply };
}
