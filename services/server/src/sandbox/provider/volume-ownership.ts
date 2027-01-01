import { ANNOTATION_TEAM_ID, ANNOTATION_USER_ID } from "../constants.js";
import type { KubeClient } from "../kube.js";
import { claimName, type KubeObject, type TeamRef } from "../manifests.js";
import { SANDBOX, workspacePvcName } from "./kube-objects.js";

/**
 * Whose workspace volume a PVC is (KOBE-1182). A sandbox taken from the warm pool keeps the
 * spare's name, so its volume's name says nothing about the member. A volume is deleted for a
 * member only with one of these proofs:
 *
 * - its mark: the Workspace and member ids, written on it when their sandbox is destroyed, while
 *   its owners still led to their claim (`ownerMark`). A mark always decides, also against a name;
 * - its name, `workspace-u-<user>`, made from the member's own claim name;
 * - its live owners: PVC -> Sandbox -> the member's claim, each by UID (`ownedByClaim`).
 */

const PREFIX = workspacePvcName("");

/** The annotations that record whose volume it is. */
export const ownerMark = (team: TeamRef, userId: string): Record<string, string> => ({
  [ANNOTATION_TEAM_ID]: team.id,
  [ANNOTATION_USER_ID]: userId,
});

/** Proof by mark or name, for a volume whose sandbox may be long gone. */
export function markedOrNamedFor(pvc: KubeObject, team: TeamRef, userId: string): boolean {
  const { name, annotations } = pvc.metadata;
  if (!name.startsWith(PREFIX)) return false;
  const markedTeam = annotations?.[ANNOTATION_TEAM_ID];
  const markedUser = annotations?.[ANNOTATION_USER_ID];
  if (markedTeam !== undefined || markedUser !== undefined) {
    return markedTeam === team.id && markedUser === userId;
  }
  return name === workspacePvcName(claimName(userId));
}

const ownedBy = (object: KubeObject, kind: string, name: string, uid: string): boolean =>
  object.metadata.ownerReferences?.some(
    (o) => o.kind === kind && o.name === name && o.uid === uid,
  ) ?? false;

/** Proof by live owners: the volume's Sandbox is the one the member's claim owns. */
export async function ownedByClaim(
  kube: Pick<KubeClient, "get">,
  pvc: KubeObject,
  claim: KubeObject | undefined,
  sandboxName: string,
  team: TeamRef,
  userId: string,
): Promise<boolean> {
  const namespace = pvc.metadata.namespace;
  const claimUid = claim?.metadata.uid;
  if (!claim || !claimUid || !namespace) return false;
  if (
    claim.metadata.annotations?.[ANNOTATION_TEAM_ID] !== team.id ||
    claim.metadata.annotations[ANNOTATION_USER_ID] !== userId
  ) {
    return false;
  }
  const sandbox = await kube.get(SANDBOX(namespace, sandboxName));
  const sandboxUid = sandbox?.metadata.uid;
  if (!sandbox || !sandboxUid) return false;
  return (
    ownedBy(sandbox, "SandboxClaim", claim.metadata.name, claimUid) &&
    ownedBy(pvc, "Sandbox", sandboxName, sandboxUid)
  );
}
