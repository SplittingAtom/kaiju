import { sql, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import {
  LABEL_TEAM_ID,
  LABEL_TEAM_NAMESPACE,
  type TeamNamespacePrefix,
} from "../sandbox/constants.js";
import { isKubeStatus, type KubeClient } from "../sandbox/kube.js";
import { teamNamespaceName, type KubeObject } from "../sandbox/manifests.js";
import { checkNamespaceDeleteAdmission } from "../sandbox/namespace-delete-check.js";
import type { DeletionProgress, KubernetesProgress } from "./progress.js";
import { StepError } from "./progress.js";

/**
 * The Kubernetes step of a Workspace deletion (KOBE-795, spec delete-workspace §5.9, D12): the
 * Workspace's namespace `<prefix><slug>` goes, and with it everything in it (claims, sandboxes,
 * pods, the Scratchspace PVCs, whose StorageClass deletes their volumes).
 *
 * - The namespace is deleted only when its labels say it is a team namespace of this very team
 *   (`team-id` equal to the team being deleted), read just before the call; the delete carries
 *   the UID and resourceVersion it read as preconditions, so a namespace changed or replaced in
 *   between is never deleted (409: read again next tick). Before the first delete of a process,
 *   a dry-run delete outside the prefix must be refused by the chart's admission policy.
 * - Foreground propagation; the job polls (every tick) until the namespace is gone.
 * - Terminating for more than 30 minutes: the remaining resources and finalizers (from the
 *   namespace's status conditions and finalizer lists, names only) go into `deletion_progress`,
 *   once, with an alert (log, gauge, Site admin email); polling goes on. Finalizers are never
 *   removed here: an operator fixes the cause (docs/install.md).
 * - No namespace (a Workspace nobody used), or one labelled for another team: nothing to do.
 * Log lines carry the team id only (the namespace name contains the slug).
 */
export const NAMESPACE_STUCK_MS = 30 * 60_000;

/** Namespace controller conditions that name what is left (`True` while it is). */
const REMAINING_CONDITIONS = new Set([
  "NamespaceContentRemaining",
  "NamespaceFinalizersRemaining",
  "NamespaceDeletionContentFailure",
  "NamespaceDeletionDiscoveryFailure",
  "NamespaceDeletionGroupVersionParsingFailure",
]);

export interface NamespaceTeardownDeps {
  readonly kube: Pick<KubeClient, "get" | "delete" | "list">;
  readonly prefix: TeamNamespacePrefix;
  /** The release namespace: the admission self-check's dry-run delete target. */
  readonly releaseNamespace: string;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
}

export interface TeardownResult {
  readonly done: boolean;
  /** The step's record (unchanged when nothing new happened); null when there was nothing. */
  readonly record: KubernetesProgress | null;
  /** This call found the namespace stuck for the first time: alert. */
  readonly stuckNow: boolean;
}

interface Condition {
  readonly type?: unknown;
  readonly status?: unknown;
  readonly message?: unknown;
}

/** What keeps a Terminating namespace: its controller's conditions and the finalizers. */
export function remainingOf(ns: KubeObject): Pick<KubernetesProgress, "remaining" | "finalizers"> {
  const status = (ns.status ?? {}) as { conditions?: readonly Condition[] };
  const remaining = (status.conditions ?? [])
    .filter((c) => typeof c.type === "string" && REMAINING_CONDITIONS.has(c.type))
    .filter((c) => c.status === "True" && typeof c.message === "string")
    // The controller's messages can name the namespace, which carries the slug (review L1).
    .map((c) =>
      `${String(c.type)}: ${String(c.message).split(ns.metadata.name).join("<namespace>")}`.slice(
        0,
        500,
      ),
    )
    .slice(0, 20);
  const spec = (ns.spec ?? {}) as { finalizers?: readonly unknown[] };
  const finalizers = [...(ns.metadata.finalizers ?? []), ...(spec.finalizers ?? [])]
    .filter((f): f is string => typeof f === "string")
    .map((f) => f.slice(0, 253))
    .slice(0, 20);
  return { remaining, finalizers };
}

const isOurs = (ns: KubeObject, teamId: string): boolean =>
  ns.metadata.labels?.[LABEL_TEAM_NAMESPACE] === "true" &&
  ns.metadata.labels[LABEL_TEAM_ID] === teamId;

/**
 * One poll of the step for `team` at `now` (the job's clock); `prev` is the step's record so far.
 * `checkAdmission` runs before a real delete (the caller caches its result).
 */
export async function teardownNamespace(
  d: NamespaceTeardownDeps & {
    readonly checkAdmission: () => Promise<void>;
    /** The job's legal-hold lock and check around the delete (review H1). */
    readonly underHoldLock: <T>(fn: () => Promise<T>) => Promise<T>;
  },
  team: { readonly id: string; readonly slug: string },
  prev: KubernetesProgress | null,
  now: Date,
): Promise<TeardownResult> {
  const namespace = teamNamespaceName(team, { teamNamespacePrefix: d.prefix });
  const ns = await d.kube.get({ apiVersion: "v1", kind: "Namespace", name: namespace });
  if (!ns) {
    if (prev?.deleteRequestedAt)
      d.log.info({ team_id: team.id }, "workspace deletion: namespace gone");
    return { done: true, record: prev, stuckNow: false };
  }
  if (!isOurs(ns, team.id)) {
    // Not this Workspace's namespace (the provider never used it either): never deleted.
    d.log.warn(
      { team_id: team.id },
      "workspace deletion: a namespace of that name is not labelled for this team; left alone",
    );
    return { done: true, record: prev, stuckNow: false };
  }
  const base: KubernetesProgress =
    prev?.namespace === namespace
      ? prev
      : { namespace, deleteRequestedAt: null, stuckAt: null, remaining: [], finalizers: [] };
  if (ns.metadata.deletionTimestamp) {
    const requestedAt = base.deleteRequestedAt ?? now.toISOString();
    const waited = now.getTime() - Date.parse(requestedAt);
    if (waited < NAMESPACE_STUCK_MS) {
      return { done: false, record: { ...base, deleteRequestedAt: requestedAt }, stuckNow: false };
    }
    const record = {
      ...base,
      deleteRequestedAt: requestedAt,
      stuckAt: base.stuckAt ?? now.toISOString(),
      ...remainingOf(ns),
    };
    return { done: false, record, stuckNow: base.stuckAt === null };
  }
  await d.checkAdmission();
  const uid = ns.metadata.uid;
  const resourceVersion = ns.metadata.resourceVersion;
  if (!uid || !resourceVersion) throw new StepError("the namespace has no uid to delete by");
  try {
    // Under the legal-hold lock: a hold approved since the step started halts it here.
    await d.underHoldLock(() =>
      d.kube.delete(
        { apiVersion: "v1", kind: "Namespace", name: namespace },
        { preconditions: { uid, resourceVersion }, propagationPolicy: "Foreground" },
      ),
    );
  } catch (err) {
    // Changed or replaced since it was read: read it again on the next tick.
    if (isKubeStatus(err, 409)) return { done: false, record: base, stuckNow: false };
    throw err;
  }
  d.log.info({ team_id: team.id }, "workspace deletion: namespace delete requested");
  return {
    done: false,
    record: { ...base, deleteRequestedAt: base.deleteRequestedAt ?? now.toISOString() },
    stuckNow: false,
  };
}

/** What the job hands a later step (deletion-job.ts `LaterStepContext`). */
export interface KubernetesStepContext {
  readonly progress: DeletionProgress;
  update(
    change: (p: DeletionProgress) => DeletionProgress | undefined,
  ): Promise<DeletionProgress | undefined>;
  alertNamespaceStuck(record: KubernetesProgress): Promise<void>;
  underHoldLock<T>(fn: () => Promise<T>): Promise<T>;
  now(): Date;
}

/**
 * The job's `kubernetes` step handler. Without a Kubernetes client (sandboxes not configured: no
 * team namespace can exist) the step is a no-op.
 */
export function kubernetesStep(
  db: KaijuDb,
  d: NamespaceTeardownDeps | undefined,
  log: Pick<Logger, "info" | "warn" | "error">,
): (teamId: string, ctx: KubernetesStepContext) => Promise<{ readonly done: boolean }> {
  let admission: Promise<void> | undefined;
  const checkAdmission = (): Promise<void> => {
    if (!d) return Promise.resolve();
    admission ??= checkNamespaceDeleteAdmission(d.kube, d.prefix, d.releaseNamespace).then(
      (outcome) => {
        if (outcome === "not_permitted") {
          throw new StepError(
            "the server may not delete namespaces (the chart grants no delete on namespaces); upgrade the chart",
          );
        }
      },
    );
    // A failed check is tried again on the next tick.
    admission.catch(() => {
      admission = undefined;
    });
    return admission;
  };
  return async (teamId, ctx) => {
    if (!d) {
      log.info(
        { team_id: teamId },
        "workspace deletion: no Kubernetes client; no namespace to delete",
      );
      return { done: true };
    }
    const res = await db.execute<{ slug: string }>(
      sql`SELECT slug FROM teams WHERE id = ${teamId}`,
    );
    const slug = res.rows[0]?.slug;
    if (slug === undefined) throw new StepError("the workspace row is missing");
    const prev = ctx.progress.kubernetes;
    const result = await teardownNamespace(
      { ...d, checkAdmission, underHoldLock: (fn) => ctx.underHoldLock(fn) },
      { id: teamId, slug },
      prev,
      ctx.now(),
    );
    if (JSON.stringify(result.record) !== JSON.stringify(prev)) {
      const written = await ctx.update((p) =>
        // Another leader recorded the stuck state first: it alerted.
        result.stuckNow && p.kubernetes?.stuckAt ? undefined : { ...p, kubernetes: result.record },
      );
      if (written && result.stuckNow && result.record) {
        log.error(
          // No namespace name in logs (it carries the slug, spec §5.16); `GET …/deletion` has it.
          {
            team_id: teamId,
            conditions: result.record.remaining.map((r) => r.split(":")[0]),
            finalizers: result.record.finalizers,
          },
          "workspace deletion: namespace stuck terminating for more than 30 minutes",
        );
        await ctx.alertNamespaceStuck(result.record);
      }
    }
    return { done: result.done };
  };
}
