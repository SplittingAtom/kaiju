import { createHash, randomUUID } from "node:crypto";
import { isUnderLegalHold, lockLegalHolds, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  PROJECT_FILE_MAX_BYTES,
  projectFilesMax,
  promotedFolderMessage,
  SHARED_FOLDER_MESSAGE,
  type FolderPreview,
  type PromoteFolderRequest,
} from "@kaiju/protocol";
import type { Logger } from "pino";
import type { BlobStore } from "../retention/blobs.js";
import { auditDeleted } from "../workspace-files/delete.js";
import { areaOf, isInternalPath } from "../workspace-files/paths.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import {
  countedBytes,
  currentEntry,
  deleteServerFiles,
  listLive,
  lockWorkspace,
} from "../workspace-sync/store.js";
import { sourceCheck } from "./commits.js";
import { copyFrom, copyThenWrite, sumSizes, type Copy } from "./copy-loop.js";
import type { ProjectMounts } from "./mounts.js";
import { createFromFiles, refused, type NewFromFiles, type Refused } from "./new-from-files.js";
import { fitsMount, isConflictCopy } from "./paths.js";
import { deriveSlug } from "./slug.js";
import type { TeamLimits } from "./storage.js";
import { projectBlobKey, type TreeFile } from "./tree.js";

/**
 * Promote a My files folder to a project (KOBE-586, projects-in-conversations PF3-PF4), or share it
 * with the Workspace as a shared folder (KOBE-1205, Shared Folders SF5: `kind: "folder"`). Like a
 * commit (`commits.ts`), in three steps so no transaction is held while bytes move:
 *  1. plan (read): the folder in the caller's own manifest (never `uploads/`, `projects/` or an
 *     internal path; never another member's), every limit (file count, file size, path rules,
 *     conflict copies), the legal hold, and the contents to copy;
 *  2. copy (no transaction): each content from the member's object to the new project's
 *     `blobs/<sha256>`, hash and size verified, its key reserved first in
 *     `retention_blob_deletions` (due in hours), so a failure leaves nothing the deleter won't take;
 *  3. write (legal-hold lock, the member's workspace lock): plan again (the same files, else back
 *     to 2), then the project (caller = owner), its one commit and the folder's Delete as the Files
 *     panel does it (tombstones the sandbox pulls), then the audit rows (`project.created`,
 *     `project.committed`, `workspace.file_deleted`), and last the quota under the team's storage
 *     lock. The bytes that leave My files are taken off, so a move fits in a full team. One
 *     transaction: any failure leaves My files and the projects as they were.
 * An edit the member's sandbox has not pushed by then is not in the new one and is not lost: its push
 * puts the file back into My files (a deletion never beats a modification).
 * The caller then mounts the project for the member (PF3, MT1 creator rule in `mounts.ts`).
 */

export interface PromoteDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  readonly sync: WorkspaceSync | undefined;
  readonly mounts: Pick<ProjectMounts, "reconcileUser">;
  readonly limits: TeamLimits & { readonly maxFileBytes: number };
  readonly log: Pick<Logger, "warn">;
  /** Asks the member's running sandbox to push first, so its latest edits go along. */
  readonly settle?: () => Promise<unknown>;
}

interface Plan {
  /** Path in the project -> the file, `mime` filled after the copy. */
  readonly files: ReadonlyMap<string, Omit<TreeFile, "mime">>;
  readonly copies: readonly Copy[];
  /** The folder's live rows (deleted from My files once the commit exists). */
  readonly live: readonly { readonly path: string; readonly size: number }[];
  /** What the Delete takes off the team's storage. */
  readonly freed: number;
  /** What the plan saw, to tell a changed folder in step 3. */
  readonly fingerprint: string;
}

/** The folder's live files in the caller's own My files; refused past `max`. */
async function filesIn(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  folder: string,
  max: number,
): Promise<Awaited<ReturnType<typeof listLive>> | Refused> {
  if (isInternalPath(folder)) return refused("not_found");
  if (areaOf(folder) !== "workspace") return refused("outside_my_files");
  const exact = await currentEntry(tx, owner, folder);
  if (exact && !exact.deleted) return refused("not_a_folder");
  const live = await listLive(tx, owner, `${folder}/`, max + 1);
  if (live.length === 0) return refused("empty_folder");
  return live.length > max ? refused("too_many_files") : live;
}

/** How many hidden files and folders the preview names. */
const HIDDEN_NAMED = 5;

/**
 * The hidden file or folder `rel` is or is in (`.git/`, `app/.env`), which the member may not know
 * is there. Kaiju's own `.keep` in an empty folder is not one.
 */
export function hiddenPart(rel: string): string | undefined {
  const parts = rel.split("/");
  const at = parts.findIndex((p) => p.startsWith("."));
  if (at === -1) return undefined;
  const last = at === parts.length - 1;
  if (last && parts[at] === ".keep") return undefined;
  return `${parts.slice(0, at + 1).join("/")}${last ? "" : "/"}`;
}

/** What the dialog says before anything moves (KOBE-1205): nothing is written. */
export async function previewFolder(
  db: KaijuDb,
  owner: WorkspaceOwner,
  request: Pick<PromoteFolderRequest, "path" | "kind">,
): Promise<FolderPreview | Refused> {
  const max = projectFilesMax(request.kind ?? "project");
  const live = await withTeam(db, owner.teamId, (tx) => filesIn(tx, owner, request.path, max));
  if ("status" in live) return live;
  return {
    files: live.length,
    files_sha256: filesHash(live.map((e) => e.path)),
    ...hiddenNames(live.map((e) => e.path.slice(request.path.length + 1))),
  };
}

/** Names a set of files of My files, whatever they hold: what a member was told would be shared. */
export const filesHash = (paths: readonly string[]): string =>
  createHash("sha256")
    .update(JSON.stringify([...paths].sort()))
    .digest("hex");

/** The first hidden files and folders of these, and how many there are. */
export function hiddenNames(
  paths: readonly string[],
): Pick<FolderPreview, "hidden" | "hidden_count"> {
  const hidden = new Set(paths.flatMap((path) => hiddenPart(path) ?? []));
  return { hidden: [...hidden].slice(0, HIDDEN_NAMED), hidden_count: hidden.size };
}

/**
 * Step 1 (and again in step 3). Every path must fit once mounted under the slug the name derives
 * (KOBE-780); the write step checks again under the slug the project really gets.
 */
async function plan(
  tx: KaijuTx,
  deps: Pick<PromoteDeps, "limits"> & { readonly prefix: string },
  owner: WorkspaceOwner,
  { path: folder, name, kind, files_sha256: told }: PromoteFolderRequest,
  projectId: string,
): Promise<Plan | NewFromFiles> {
  const slug = deriveSlug(name);
  const live = await filesIn(tx, owner, folder, projectFilesMax(kind ?? "project"));
  if ("status" in live) return live;
  if (filesHash(live.map((e) => e.path)) !== told) return refused("files_changed");
  if (await isUnderLegalHold(tx, owner.teamId, owner.userId)) return refused("legal_hold");
  const maxBytes = Math.min(PROJECT_FILE_MAX_BYTES, deps.limits.maxFileBytes);
  for (const e of live) {
    const rel = e.path.slice(folder.length + 1);
    if (!fitsMount(slug, rel) || isInternalPath(rel)) {
      return refused("invalid_path", { path: rel });
    }
    if (e.size > maxBytes) return refused("file_too_large", { path: rel });
    if (isConflictCopy(rel)) return refused("conflict_file", { path: rel });
  }
  const allowed = await sourceCheck(
    tx,
    deps.prefix,
    owner,
    live.map((e) => e.blobKey ?? ""),
  );
  const files = new Map<string, Omit<TreeFile, "mime">>();
  const copies = new Map<string, Copy>();
  for (const e of live) {
    const rel = e.path.slice(folder.length + 1);
    if (e.sha256 === undefined || e.blobKey === null || !allowed(e.blobKey)) {
      return refused("storage_failed", { path: rel });
    }
    const key = projectBlobKey(deps.prefix, owner.teamId, projectId, e.sha256);
    if (!copies.has(e.sha256)) {
      copies.set(e.sha256, { sha256: e.sha256, size: e.size, source: e.blobKey, key });
    }
    files.set(rel, {
      path: rel,
      sha256: e.sha256,
      size: e.size,
      executable: e.executable,
      blobRef: key,
    });
  }
  return {
    files,
    copies: [...copies.values()],
    live: live.map((e) => ({ path: e.path, size: e.size })),
    freed: live.reduce((n, e) => n + countedBytes(e), 0),
    fingerprint: live.map((e) => `${e.path}\0${e.sha256}\0${e.size}\0${e.executable}`).join("\n"),
  };
}

/** Contents stored at the same time: 1,000 small files in seconds. */
const COPIES_AT_ONCE = 8;

export async function promoteFolder(
  deps: PromoteDeps,
  owner: WorkspaceOwner,
  request: PromoteFolderRequest,
): Promise<NewFromFiles> {
  const { sync, blobs } = deps;
  if (!sync || !blobs) return refused("storage_failed");
  const projectId = randomUUID();
  const planDeps = { limits: deps.limits, prefix: blobs.prefix };
  const read = () =>
    withTeam(deps.db, owner.teamId, (tx) => plan(tx, planDeps, owner, request, projectId));
  let settled = deps.settle === undefined;
  // The first plan, to tell a folder that changed between plan and write (its fingerprint).
  let planned: Plan | undefined;
  const written = await copyThenWrite<Plan, NewFromFiles>({
    db: deps.db,
    teamId: owner.teamId,
    projectId,
    userId: owner.userId,
    limits: deps.limits,
    log: deps.log,
    failure: "promote to project: a copy failed",
    plan: async () => {
      let p = await read();
      if (!settled && !("status" in p)) {
        settled = true;
        await deps.settle?.();
        p = await read();
      }
      if (!("status" in p)) planned = p;
      return p;
    },
    isPlan: (p): p is Plan => !("status" in p),
    copiesOf: (p) => p.copies,
    freedBy: (p) => p.freed,
    concurrency: COPIES_AT_ONCE,
    store: copyFrom(blobs.objects),
    write: (mimes) =>
      planned === undefined
        ? Promise.resolve("again" as const)
        : writeStep(deps, owner, request, projectId, planned, mimes),
    refuse: {
      quota: (limit) => refused("quota_exceeded", { limit }),
      storage: () => refused("storage_failed"),
      changed: () => refused("changed"),
    },
  });
  if (written.status === "created" && request.kind === undefined) {
    // PF3: the creator sees the project under Projects at once (failures only log; the next
    // run start reconciles again).
    await deps.mounts.reconcileUser(owner.teamId, owner.userId);
  }
  return written;
}

async function writeStep(
  deps: PromoteDeps,
  owner: WorkspaceOwner,
  request: PromoteFolderRequest,
  projectId: string,
  planned: Plan,
  mimes: ReadonlyMap<string, string>,
): Promise<NewFromFiles | "again"> {
  const prefix = deps.blobs?.prefix ?? "";
  return withTeam(deps.db, owner.teamId, async (tx) => {
    // The Delete's own locks (legal hold, then the workspace), then the plan again.
    await lockLegalHolds(tx);
    await lockWorkspace(tx, owner);
    const again = await plan(tx, { limits: deps.limits, prefix }, owner, request, projectId);
    if ("status" in again) return again;
    if (again.fingerprint !== planned.fingerprint) return "again";
    if (again.copies.some((c) => !mimes.has(c.sha256))) return "again";
    const tree = new Map<string, TreeFile>();
    for (const [path, f] of again.files) {
      tree.set(path, { ...f, mime: mimes.get(f.sha256) ?? "application/octet-stream" });
    }
    const folder = request.kind === "folder";
    return createFromFiles(tx, owner, {
      id: projectId,
      name: request.name,
      kind: request.kind,
      ...(folder ? { from: { from: "my_files" } } : {}),
      tree,
      message: folder ? SHARED_FOLDER_MESSAGE : promotedFolderMessage(request.path),
      limits: deps.limits,
      added: { bytes: sumSizes(again.copies) - again.freed, objects: again.copies.length },
      // In the same transaction the folder leaves My files.
      removes: {
        write: async (sp) => {
          await deleteServerFiles(
            sp,
            owner,
            again.live.map((f) => f.path),
          );
        },
        audit: (sp) => auditDeleted(sp, owner, again.live),
      },
    });
  });
}
