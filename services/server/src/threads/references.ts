import type { KaijuTx } from "@kaiju/db";
import { loadAccess, memberProjectIds } from "../projects/access.js";

/**
 * Project seams of the thread API (KOBE-57, D23), implemented by `projects/`. Each runs inside the
 * caller's `withTeam` transaction.
 *
 * - `viewerProjectIds`: the active team's projects (every workspace member reads every project,
 *   RV1); threads shared to those projects are readable.
 * - `canCreateInProject`: the viewer may use the project (member, or team admin) and it is not
 *   archived. Non-members get the same answer as for a missing project, and so does a shared
 *   folder (`converse` is never allowed there, KOBE-1201, SF2): create, move and fork all ask here.
 *
 * Agent pins (D19) are no longer a seam: `agents/versions.ts` (KOBE-46) resolves them.
 */

export function viewerProjectIds(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<readonly string[]> {
  return memberProjectIds(tx, teamId, userId);
}

export async function canCreateInProject(
  tx: KaijuTx,
  viewer: { teamId: string; userId: string },
  projectId: string,
): Promise<boolean> {
  const access = await loadAccess(tx, viewer, projectId);
  return access !== undefined && access.project.archivedAt === null && access.can.converse;
}
