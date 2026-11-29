import { LABEL_TEAM_NAMESPACE, type TeamNamespacePrefix } from "./constants.js";
import { KubeApiError, type KubeClient } from "./kube.js";

/**
 * KOBE-795 (spec delete-workspace §5.9, §6): the server may delete namespaces (a Workspace's
 * namespace goes with its deletion), and the chart's admission policy confines that to
 * `<prefix>*`. Before it deletes anything, and in the provider's admission self-check, the server
 * proves the policy is in effect: a server-side dry-run delete of a namespace outside the prefix
 * (the release namespace, which always exists: a delete of a missing one never reaches admission)
 * must be refused by the policy, naming the same prefix. When a namespace under the prefix exists
 * that is not labelled as a team namespace, a dry-run delete of it must be refused by the label
 * rule too (review M3; otherwise that rule is proven by the e2e suite and the chart tests only).
 * A dry run never deletes.
 */

/** The prefix the admission policy's refusal names ("may only manage <prefix>* namespaces"). */
export const ADMISSION_REFUSAL = /may only manage ([a-z0-9-]+)\* namespaces/;

/** The policy's label rule ("may only delete namespaces labelled as team namespaces"). */
export const LABEL_REFUSAL = /may only delete namespaces labelled as team namespaces/;

/** RBAC (not admission) refused the delete: the chart grants no `delete` on namespaces. */
const RBAC_NO_DELETE = /cannot delete resource "namespaces"/;

/**
 * `confined`: the policy refused the dry run and names `prefix`. `not_permitted`: RBAC refused it
 * (a chart without the verb): nothing can be deleted, which is safe but leaves teardown unable.
 */
export type NamespaceDeleteAdmission = "confined" | "not_permitted";

export class NamespaceDeleteAdmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NamespaceDeleteAdmissionError";
  }
}

export async function checkNamespaceDeleteAdmission(
  kube: Pick<KubeClient, "delete" | "list">,
  prefix: TeamNamespacePrefix,
  probeNamespace: string,
): Promise<NamespaceDeleteAdmission> {
  const outcome = await checkPrefixRule(kube, prefix, probeNamespace);
  if (outcome === "confined") await checkLabelRule(kube, prefix);
  return outcome;
}

/** The label rule, against an unlabelled namespace under the prefix when one exists. */
async function checkLabelRule(
  kube: Pick<KubeClient, "delete" | "list">,
  prefix: TeamNamespacePrefix,
): Promise<void> {
  const bare = (await kube.list("v1", "Namespace", undefined, `!${LABEL_TEAM_NAMESPACE}`)).find(
    // One already Terminating would not reach admission the same way (review round 2): skipped.
    (ns) => ns.metadata.name.startsWith(prefix) && !ns.metadata.deletionTimestamp,
  );
  if (!bare) return;
  try {
    await kube.delete(
      { apiVersion: "v1", kind: "Namespace", name: bare.metadata.name },
      { dryRun: true },
    );
  } catch (err) {
    if (err instanceof KubeApiError && LABEL_REFUSAL.test(err.message)) return;
    throw err;
  }
  throw new NamespaceDeleteAdmissionError(
    "Kaiju's sandbox admission policy lets the server delete a namespace under " +
      `${prefix}* that is not labelled as a team namespace; refusing to delete namespaces. ` +
      "Install the chart's ValidatingAdmissionPolicies from the same chart version as the server.",
  );
}

async function checkPrefixRule(
  kube: Pick<KubeClient, "delete">,
  prefix: TeamNamespacePrefix,
  probeNamespace: string,
): Promise<NamespaceDeleteAdmission> {
  try {
    await kube.delete(
      { apiVersion: "v1", kind: "Namespace", name: probeNamespace },
      { dryRun: true },
    );
  } catch (err) {
    if (!(err instanceof KubeApiError)) throw err;
    const pinned = ADMISSION_REFUSAL.exec(err.message)?.[1];
    if (pinned === prefix) return "confined";
    if (pinned !== undefined) {
      throw new NamespaceDeleteAdmissionError(
        `Kaiju's sandbox admission policy confines the server to ${pinned}* namespaces, but the ` +
          `server is configured for ${prefix}*; refusing to delete namespaces. Render the chart ` +
          "and the server from the same sandbox.teamNamespacePrefix.",
      );
    }
    if (err.status === 403 && RBAC_NO_DELETE.test(err.message)) return "not_permitted";
    throw err;
  }
  throw new NamespaceDeleteAdmissionError(
    "Kaiju's sandbox admission policy does not confine namespace deletes (a dry-run delete of " +
      `namespace ${probeNamespace}, outside ${prefix}*, was allowed); refusing to delete ` +
      "namespaces. Install the chart's ValidatingAdmissionPolicies (Kubernetes >= 1.30).",
  );
}
