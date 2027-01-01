import { type KaijuTx } from "@kaiju/db";
import { projectMountPath, RUN_FOLDERS_MAX, type RunFolderContext } from "@kaiju/protocol";
import { loadAccess } from "./access.js";
import { foldersOfThread } from "./attached-folders.js";
import { folderMounts } from "./member-folders.js";

/**
 * `run.start.folders` (KOBE-1208, AT5): the conversation's shared folders, for its owner, whose
 * sandbox runs it. `access` is what the owner may do in the folder now; the mount is read-only
 * either way (SV3). Nothing for someone who left the team.
 */
export async function runFolderContext(
  tx: KaijuTx,
  owner: { teamId: string; userId: string },
  threadId: string,
  markedMaxBytes: number,
): Promise<RunFolderContext[]> {
  const attached = await foldersOfThread(tx, owner.teamId, threadId);
  if (attached.length === 0) return [];
  const { left } = await folderMounts(tx, owner.teamId, owner.userId, markedMaxBytes);
  const out: RunFolderContext[] = [];
  for (const { folder } of attached.slice(0, RUN_FOLDERS_MAX)) {
    const access = await loadAccess(tx, owner, folder.id);
    if (!access) continue;
    const unavailable = left.get(folder.id);
    const archived = folder.archivedAt !== null;
    out.push({
      name: folder.name,
      description: folder.description,
      mount: projectMountPath(folder.slug),
      access: access.can.edit && !archived ? "write" : "read",
      ...(archived ? { archived: true as const } : {}),
      ...(unavailable === undefined ? {} : { unavailable }),
    });
  }
  return out;
}
