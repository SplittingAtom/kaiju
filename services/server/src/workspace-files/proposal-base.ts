import { createHash } from "node:crypto";
import { sql, type KaijuTx } from "@kaiju/db";
import { readCappedStream } from "../http/read-capped.js";
import { servable } from "../projects/history.js";
import type { BlobStore } from "../retention/blobs.js";
import { workspaceBlobKey, type WorkspaceOwner } from "../workspace-sync/keys.js";
import type { ObjectStore } from "../workspace-sync/object-store.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";

/**
 * Where a `propose_file_edit` proposal's base version is kept, and reading it (KOBE-873/878: the
 * review's Old version and three-way merge; KOBE-879: the text an edit-list proposal applies to).
 */
export interface StoredBase {
  readonly objects: ObjectStore;
  readonly key: string;
  readonly size: number;
}

/** The base a proposal names: its file, the version's SHA-256, and its project for a project file. */
export interface ProposalBaseRef {
  readonly path: string;
  readonly base_sha256: string;
  readonly project_id?: string | undefined;
}

/**
 * A workspace file's base version: a live file of the owner's workspace with that content (the
 * proposal's own path first), else the workspace's own content-addressed copy while it is held.
 */
async function workspaceStored(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  sync: WorkspaceSync,
  path: string,
  sha256: string,
): Promise<StoredBase | undefined> {
  const live = await tx.execute<{ blob_key: string; size: string | number }>(sql`
    SELECT blob_key, size FROM workspace_files
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId}
       AND NOT deleted AND sha256 = ${sha256}
     ORDER BY (path = ${path}) DESC, path
     LIMIT 1`);
  const file = live.rows[0];
  if (file) return { objects: sync.objects, key: file.blob_key, size: Number(file.size) };
  const held = await tx.execute<{ size: string | number }>(sql`
    SELECT size FROM workspace_blobs
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId} AND sha256 = ${sha256}
       AND NOT deleting AND lost_at IS NULL`);
  const blob = held.rows[0];
  return blob
    ? {
        objects: sync.objects,
        key: workspaceBlobKey(sync.prefix, owner, sha256),
        size: Number(blob.size),
      }
    : undefined;
}

/**
 * A project file's base version: the project's own content-addressed object with that SHA-256
 * (any commit of the project), only from the project's key space.
 */
async function projectStored(
  tx: KaijuTx,
  blobs: BlobStore,
  teamId: string,
  projectId: string,
  sha256: string,
): Promise<StoredBase | undefined> {
  const res = await tx.execute<{ blob_ref: string; size_bytes: string | number }>(sql`
    SELECT e.blob_ref, e.size_bytes FROM project_tree_entries e
      JOIN project_commits c ON c.team_id = e.team_id AND c.id = e.commit_id
     WHERE e.team_id = ${teamId} AND c.team_id = ${teamId} AND c.project_id = ${projectId}
       AND e.sha256 = ${sha256}
     ORDER BY e.blob_ref
     LIMIT 1`);
  const row = res.rows[0];
  if (!row || !servable(blobs, teamId, projectId, row.blob_ref)) return undefined;
  return { objects: blobs.objects, key: row.blob_ref, size: Number(row.size_bytes) };
}

/** The proposal's base version, from the project for a project file, else the workspace. */
export async function findStoredBase(
  tx: KaijuTx,
  stores: { readonly blobs: BlobStore | undefined; readonly sync: WorkspaceSync | undefined },
  owner: WorkspaceOwner,
  proposal: ProposalBaseRef,
): Promise<StoredBase | "not_found" | "no_storage"> {
  if (proposal.project_id !== undefined) {
    if (!stores.blobs) return "no_storage";
    const stored = await projectStored(
      tx,
      stores.blobs,
      owner.teamId,
      proposal.project_id,
      proposal.base_sha256,
    );
    return stored ?? "not_found";
  }
  if (!stores.sync) return "no_storage";
  return (
    (await workspaceStored(tx, owner, stores.sync, proposal.path, proposal.base_sha256)) ??
    "not_found"
  );
}

/** The stored bytes, at most `maxBytes`, only when they still hash to `sha256`. */
export async function readStoredBase(
  stored: StoredBase,
  sha256: string,
  maxBytes: number,
): Promise<Buffer | "unavailable" | "too_large"> {
  const object = await stored.objects.get(stored.key);
  if (!object) return "unavailable";
  if (object.size > maxBytes) {
    object.body.destroy();
    return "too_large";
  }
  const bytes = await readCappedStream(object.body, maxBytes);
  if (bytes === undefined) return "too_large";
  // Content-addressed: anything but the recorded version is never used as it.
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) return "unavailable";
  return bytes;
}
