import { randomUUID } from "node:crypto";
import { withTeam, type KaijuTx } from "@kaiju/db";
import {
  copiedProjectMessage,
  FOLDER_FILES_MAX,
  PROJECT_FILE_MAX_BYTES,
  type CopyProjectRequest,
} from "@kaiju/protocol";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { loadAccess } from "./access.js";
import { sourceCheck } from "./commits.js";
import { copyFrom, copyThenWrite, sumSizes, type Copy } from "./copy-loop.js";
import { loadTree } from "./file-versions.js";
import { createFromFiles, refused, type NewFromFiles } from "./new-from-files.js";
import { fitsMount } from "./paths.js";
import type { PromoteDeps } from "./promote.js";
import { deriveSlug } from "./slug.js";
import { headOf, projectBlobKey, type TreeFile } from "./tree.js";

/**
 * Copy to a new shared folder (KOBE-1205, Shared Folders SF6): the project's committed files, never a
 * member's working copy, as the first version of a new folder the caller owns. The project is only
 * read: no row of it is written or locked, and a version saved meanwhile is either all in the copy
 * or not at all. Repos are refused (decision 28). Three steps as in `promote.ts`.
 */
export type CopyProjectDeps = Omit<PromoteDeps, "sync" | "mounts" | "settle">;

interface Plan {
  readonly files: ReadonlyMap<string, TreeFile>;
  readonly copies: readonly Copy[];
  readonly source: { readonly name: string; readonly seq: number };
}

async function plan(
  tx: KaijuTx,
  deps: { readonly maxFileBytes: number; readonly prefix: string },
  viewer: WorkspaceOwner,
  sourceId: string,
  folderId: string,
  name: string,
): Promise<Plan | NewFromFiles> {
  const access = await loadAccess(tx, viewer, sourceId);
  if (!access) return refused("not_found");
  const { kind } = access.project;
  if (kind !== "project") return refused(kind === "folder" ? "shared_folder" : "repo");
  const head = await headOf(tx, viewer.teamId, sourceId);
  if (head === null) return refused("empty_folder");
  const tree = await loadTree(tx, viewer.teamId, head.id);
  if (tree.size === 0) return refused("empty_folder");
  if (tree.size > FOLDER_FILES_MAX) return refused("too_many_files");
  const slug = deriveSlug(name);
  const maxBytes = Math.min(PROJECT_FILE_MAX_BYTES, deps.maxFileBytes);
  const keys = [...tree.values()].map((f) => f.blobRef);
  const allowed = await sourceCheck(tx, deps.prefix, viewer, keys);
  const files = new Map<string, TreeFile>();
  const copies = new Map<string, Copy>();
  for (const [path, f] of tree) {
    if (!fitsMount(slug, path)) return refused("invalid_path", { path });
    if (f.size > maxBytes) return refused("file_too_large", { path });
    if (!allowed(f.blobRef)) return refused("storage_failed", { path });
    const key = projectBlobKey(deps.prefix, viewer.teamId, folderId, f.sha256);
    if (!copies.has(f.sha256)) {
      copies.set(f.sha256, { sha256: f.sha256, size: f.size, source: f.blobRef, key });
    }
    files.set(path, { ...f, blobRef: key });
  }
  return {
    files,
    copies: [...copies.values()],
    source: { name: access.project.name, seq: head.seq },
  };
}

const isPlan = (p: Plan | NewFromFiles): p is Plan => !("status" in p);

/** Contents stored at the same time, as in `promote.ts`. */
const COPIES_AT_ONCE = 8;

export async function copyToFolder(
  deps: CopyProjectDeps,
  viewer: WorkspaceOwner,
  sourceId: string,
  request: CopyProjectRequest,
): Promise<NewFromFiles> {
  const { blobs, db, limits } = deps;
  if (!blobs) return refused("storage_failed");
  const id = randomUUID();
  const planDeps = { maxFileBytes: limits.maxFileBytes, prefix: blobs.prefix };
  const read = (tx: KaijuTx) => plan(tx, planDeps, viewer, sourceId, id, request.name);
  return copyThenWrite<Plan, NewFromFiles>({
    db,
    teamId: viewer.teamId,
    projectId: id,
    userId: viewer.userId,
    limits,
    log: deps.log,
    failure: "copy to a new shared folder: a copy failed",
    plan: () => withTeam(db, viewer.teamId, read),
    isPlan,
    copiesOf: (p) => p.copies,
    concurrency: COPIES_AT_ONCE,
    store: copyFrom(blobs.objects),
    write: (mimes) =>
      withTeam(db, viewer.teamId, async (tx) => {
        const now = await read(tx);
        if (!isPlan(now)) return now;
        if (now.copies.some((c) => !mimes.has(c.sha256))) return "again";
        return createFromFiles(tx, viewer, {
          id,
          name: request.name,
          kind: "folder",
          from: { from: "project", sourceProjectId: sourceId },
          tree: now.files,
          message: copiedProjectMessage(now.source.name, now.source.seq),
          limits,
          added: { bytes: sumSizes(now.copies), objects: now.copies.length },
        });
      }),
    refuse: {
      quota: (limit) => refused("quota_exceeded", { limit }),
      storage: () => refused("storage_failed"),
      changed: () => refused("changed"),
    },
  });
}
