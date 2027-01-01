import path from "node:path";
import { hashFile, lstatIfExists, scanWorkspace } from "../fs.js";
import { locked, serial, warn, type SyncState } from "./state.js";

/**
 * KOBE-1201: whether the member's checkout of `projectId` holds nothing the server does not have,
 * asked right after a push. A push alone does not say so: it leaves out files the server refused,
 * files it cannot read, files changing meanwhile, and files whose upload failed. Every file is
 * hashed, so an edit that kept size and time counts too. False on any doubt or error.
 *
 * A project this agent does not know as checked out is read-only here: nobody can have edited it,
 * so there is nothing to lose. Links and special files are never synced, and ending a checkout
 * never overwrites them.
 */
export async function checkoutSynced(s: SyncState, projectId: string): Promise<boolean> {
  try {
    return await serial(s, async () => {
      const slug = s.checkoutSlugs.get(projectId);
      if (slug === undefined || locked(s, `projects/${slug}/x`)) return true;
      return folderSynced(s, `projects/${slug}`);
    });
  } catch (error) {
    warn(s, "could not check a project checkout for unsynced changes", error);
    return false;
  }
}

async function folderSynced(s: SyncState, folder: string): Promise<boolean> {
  const live = new Set(
    [...s.known].filter(([p, k]) => !k.deleted && p.startsWith(`${folder}/`)).map(([p]) => p),
  );
  if ((await lstatIfExists(path.join(s.o.root, folder))) === undefined) return live.size === 0;
  const scan = await scanWorkspace(s.o.root, {
    skipDirs: s.o.skipDirs,
    maxFiles: s.o.maxFiles,
    from: folder,
  });
  if (scan.truncated || scan.incomplete.length > 0) return false;
  for (const [file, local] of scan.files) {
    const k = s.known.get(file);
    if (k === undefined || k.deleted || k.sha256 === undefined) return false;
    if (local.size !== k.size || local.executable !== k.executable) return false;
    if ((await hashFile(s.o.root, file))?.sha256 !== k.sha256) return false;
    live.delete(file);
  }
  return live.size === 0; // what is left was deleted here and not yet on the server
}
