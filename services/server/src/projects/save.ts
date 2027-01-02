import { Readable } from "node:stream";
import {
  isLegalHoldViolation,
  isUnderLegalHold,
  lockLegalHolds,
  sql,
  withTeam,
  type KaijuTx,
} from "@kaiju/db";
import {
  projectFilesMax,
  type ProjectSaveChange,
  type ProjectSaveConflictItem,
} from "@kaiju/protocol";
import { resolveMime } from "../uploads/mime.js";
import { auditDeleted } from "../workspace-files/delete.js";
import { baseName, isInternalPath } from "../workspace-files/paths.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import {
  countedBytes,
  currentEntries,
  deleteServerFiles,
  lockWorkspace,
  type StoredEntry,
} from "../workspace-sync/store.js";
import { loadAccess, type ProjectRow } from "./access.js";
import { heldContents, sourceCheck, type CommitDeps } from "./commits.js";
import { copyThenWrite, copyVerified, SourceUnusable, sumSizes, type Copy } from "./copy-loop.js";
import { currentTree, whereabouts } from "./file-versions.js";
import { mimeAs } from "./import.js";
import { checkMarkedFolders, MarkedFoldersFull, markedMaxBytesOf } from "./marked-size.js";
import { maxFileBytesOf } from "./limits.js";
import { fitsMount, isConflictCopy } from "./paths.js";
import { projectWriteBlock, ProjectWriteBlocked } from "./repo-state.js";
import {
  applyChanges,
  contradiction,
  missingFiles,
  type Content,
  type PlannedFile,
} from "./save-changes.js";
import { checkLimitsAfterWrite, OverLimit } from "./storage.js";
import {
  bytesOf,
  commitMessage,
  diffVersions,
  headOf,
  projectBlobKey,
  writeCommit,
  type CommitAuthor,
  type TreeFile,
} from "./tree.js";
import { deleteSoon, releaseStaged, settleStaged, stagedKey } from "./uploads.js";

/**
 * Direct save (KOBE-1202, Shared Folders SV1, SV2): changes to a shared folder, or to a project that
 * saves directly, become its next version at once, all of them or none. Not tied to a route: a
 * member's save and an agent's (KOBE-1211) are the same call. Three steps, as every write that
 * moves bytes (`copy-loop.ts`):
 *  1. plan (read): access (edit), archived, Repo and conversion, the save mode; every change against
 *     the files now; paths, file sizes and the file limit; which contents are new to the project;
 *  2. copy (no transaction): the new contents to their content-addressed keys, hash checked;
 *  3. write (project row lock): plan again from scratch, so a right, mode or file changed since
 *     counts; `writeCommit`; the team's quota and object budget; the used uploads released.
 *
 * Each change is judged by the content of the files it names, never by the project's version: saves
 * of different files pass each other in any order, and the second save of one file is told what is
 * there now.
 */

export interface SaveRequest {
  /** Whose rights decide; also whose uploads and My files the contents come from. */
  readonly owner: WorkspaceOwner;
  readonly projectId: string;
  readonly changes: readonly ProjectSaveChange[];
  readonly message?: string | undefined;
  /** `kind: "agent"` with the thread and run for a run's save; default: the owner, a user. */
  readonly author?: CommitAuthor;
  /**
   * The caller's own condition (KOBE-1211), asked in every planning step, the last time under the
   * project's lock right before the version is written. `written`: what this save puts where. It
   * throws {@link SaveStopped} to save nothing, and must take no locks.
   */
  readonly check?: (tx: KaijuTx, written: readonly PlannedWrite[]) => Promise<void>;
  /**
   * KOBE-1206: a move out of My files. Every file of My files the changes name (each with its
   * `sha256`) is deleted there in the version's own transaction, also when its content was in the
   * project already. Refused under a legal hold.
   */
  readonly removeSources?: true;
  /** Named in the audit log. */
  readonly source?: "my_files";
  /**
   * The caller's last say (KOBE-1212), once the contents are stored and right before the transaction
   * that writes the version; no transaction is open. It throws {@link SaveStopped} to save nothing.
   */
  readonly beforeWrite?: () => Promise<void>;
}

/** Thrown by {@link SaveRequest.check} or `beforeWrite`; passes through {@link saveDirectly}. */
export class SaveStopped extends Error {}

/** One file a save writes. */
export interface PlannedWrite {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly executable: boolean;
}

export interface SavedFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export type SaveRefusal =
  | "not_found"
  | "forbidden"
  | "archived"
  | "repo"
  | "converting"
  /** The project is in review mode: changes go through a checkout. */
  | "checkout_required"
  /** Two changes name the same file, or a move ends where it began. */
  | "invalid_changes"
  | "invalid_path"
  /** The name of a sync conflict copy, as commits refuse. */
  | "conflict_file"
  | "file_too_large"
  | "too_many_files"
  /** The folder is marked for new conversations, and those would pass `limitBytes` together. */
  | "marked_folder_full"
  | "source_missing"
  | "source_changed"
  /** The upload is gone (used, or too old), or is not the content the save says. */
  | "upload_missing"
  | "quota_exceeded"
  | "legal_hold"
  | "storage_failed"
  /** Other saves kept getting in between; nothing is wrong with this one. */
  | "busy";

export type SaveResult =
  | {
      readonly status: "saved";
      readonly seq: number;
      readonly commitId: string;
      readonly files: readonly SavedFile[];
    }
  | { readonly status: "unchanged" }
  | {
      readonly status: "conflict";
      readonly headSeq: number;
      readonly conflicts: readonly ProjectSaveConflictItem[];
    }
  | {
      readonly status: "refused";
      readonly error: SaveRefusal;
      readonly kind?: ProjectRow["kind"];
      /** The file the refusal is about. */
      readonly path?: string;
      readonly limit?: "bytes" | "objects";
      readonly limitBytes?: number;
    };

export type SaveDeps = Pick<CommitDeps, "db" | "blobs" | "limits" | "mounts" | "log">;

/** Contents stored at the same time: a full folder of small files saves in seconds. */
const COPIES_AT_ONCE = 8;

/** `Copy.source` of the empty content: no object to copy. */
const EMPTY_SOURCE = "";

interface Plan {
  readonly kind: ProjectRow["kind"];
  readonly files: ReadonlyMap<string, PlannedFile>;
  /** Paths this save writes. */
  readonly written: readonly string[];
  readonly copies: readonly Copy[];
  /** One file per new content, to name in a refusal. */
  readonly pathOf: ReadonlyMap<string, string>;
  readonly uploads: readonly string[];
  /** What a move takes out of My files. */
  readonly removes: readonly { readonly path: string; readonly size: number }[];
  /** The bytes that leave the team's storage with them. */
  readonly freed: number;
}

const refused = (
  error: SaveRefusal,
  extra: Omit<Extract<SaveResult, { status: "refused" }>, "status" | "error"> = {},
): SaveResult => ({ status: "refused", error, ...extra });

const markedFull = (err: MarkedFoldersFull): SaveResult =>
  refused("marked_folder_full", { limitBytes: err.limitBytes });

const isPlan = (p: Plan | SaveResult): p is Plan => "written" in p;

interface Contents {
  readonly found: Map<string, Content & { readonly source: string }>;
  /** The files of My files they come from. */
  readonly mine: readonly StoredEntry[];
}

/** Where each `put`'s bytes are, by the path it writes, or the first that can't be used. */
async function contentsOf(
  tx: KaijuTx,
  prefix: string,
  req: SaveRequest,
  maxBytes: number,
): Promise<Contents | SaveResult> {
  const { owner, projectId } = req;
  const puts = req.changes.filter((c) => c.op === "put");
  const mine = puts.flatMap(({ content: c }) =>
    c.from === "workspace_file" && !isInternalPath(c.path) ? [c.path] : [],
  );
  const entries = new Map((await currentEntries(tx, owner, mine)).map((e) => [e.path, e]));
  const keys = [...entries.values()].flatMap((e) => e.blobKey ?? []);
  const allowed = await sourceCheck(tx, prefix, owner, keys);
  const found = new Map<string, Content & { readonly source: string }>();
  for (const { path, content } of puts) {
    if (content.from === "upload") {
      const { upload_id: id, sha256, size_bytes: size } = content;
      if (size > maxBytes) return refused("file_too_large", { path });
      const source = stagedKey(prefix, owner, projectId, { id, size });
      found.set(path, { sha256, size, source, executable: false });
      continue;
    }
    const entry = entries.get(content.path);
    const source = entry?.blobKey ?? null;
    if (!entry || entry.deleted || source === null || entry.sha256 === undefined) {
      return refused("source_missing", { path: content.path });
    }
    const { sha256, size, executable } = entry;
    if (content.sha256 !== undefined && content.sha256 !== sha256) {
      return refused("source_changed", { path: content.path });
    }
    if (!allowed(source)) return refused("source_missing", { path: content.path });
    if (size > maxBytes) return refused("file_too_large", { path });
    found.set(path, { sha256, size, source, executable });
  }
  return { found, mine: [...entries.values()] };
}

/** The objects of the uploads a save names. */
const uploadsOf = (prefix: string, { owner, projectId, changes }: SaveRequest): string[] =>
  changes.flatMap((c) =>
    c.op === "put" && c.content.from === "upload"
      ? [
          stagedKey(prefix, owner, projectId, {
            id: c.content.upload_id,
            size: c.content.size_bytes,
          }),
        ]
      : [],
  );

/** What is at these paths now and who put it there (`project_files` is the head tree). */
async function describe(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  paths: readonly string[],
): Promise<Map<string, NonNullable<ProjectSaveConflictItem["current"]>>> {
  if (paths.length === 0) return new Map();
  const res = await tx.execute<{
    id: string;
    path: string;
    sha256: string;
    size_bytes: string | number;
    mime_type: string;
    added_by: string;
    added_at: Date | string;
  }>(sql`
    SELECT id, path, sha256, size_bytes, mime_type, added_by, added_at FROM project_files
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND path IN ${paths}`);
  return new Map(
    res.rows.map((r) => [
      r.path,
      {
        file_id: r.id,
        sha256: r.sha256,
        size_bytes: Number(r.size_bytes),
        mime_type: r.mime_type,
        changed_by: r.added_by,
        changed_at: new Date(r.added_at).toISOString(),
      },
    ]),
  );
}

/** Steps 1 and, with `lock`, 3: see the module header. */
async function plan(
  tx: KaijuTx,
  deps: Pick<SaveDeps, "blobs" | "limits" | "mounts">,
  req: SaveRequest,
  lock: boolean,
): Promise<Plan | SaveResult> {
  const { owner, projectId, changes } = req;
  const { teamId } = owner;
  const access = await loadAccess(tx, owner, projectId, { lock });
  if (!access) return refused("not_found");
  if (!access.can.edit) return refused("forbidden");
  const { slug, kind } = access.project;
  if (access.project.archivedAt !== null) return refused("archived", { kind });
  const block = await projectWriteBlock(tx, teamId, projectId);
  if (block !== null) return refused(block);
  if (access.saveMode !== "direct") return refused("checkout_required");
  const twice = contradiction(changes);
  if (twice !== undefined) return refused("invalid_changes", { path: twice });

  const prefix = deps.blobs?.prefix ?? "";
  const contents = await contentsOf(tx, prefix, req, maxFileBytesOf(deps.limits));
  if ("status" in contents) return contents;
  const { found, mine } = contents;
  const moved = req.removeSources === true ? mine : [];
  if (moved.length > 0 && (await isUnderLegalHold(tx, teamId, owner.userId))) {
    return refused("legal_hold");
  }

  const now = await currentTree(tx, teamId, projectId);
  const went = await whereabouts(tx, teamId, projectId, missingFiles(now, changes));
  const contentOf = (path: string) => found.get(path) as Content;
  const { next, written, conflicts } = applyChanges(now, changes, contentOf, went);
  for (const path of written) {
    if (!fitsMount(slug, path)) return refused("invalid_path", { path });
    if (isConflictCopy(path)) return refused("conflict_file", { path });
  }
  if (conflicts.length > 0) {
    const current = await describe(tx, teamId, projectId, [
      ...new Set(conflicts.map((c) => c.path)),
    ]);
    const head = await headOf(tx, teamId, projectId);
    return {
      status: "conflict",
      headSeq: head?.seq ?? 0,
      conflicts: conflicts.map((c) => {
        const at = c.reason === "path_clash" ? undefined : current.get(c.path);
        return at === undefined ? c : { ...c, current: at };
      }),
    };
  }
  const over = next.size - projectFilesMax(kind);
  if (over > 0 && next.size > now.size) {
    const added = written.filter((path) => !now.has(path));
    return refused("too_many_files", { kind, path: added[Math.max(0, added.length - over)] ?? "" });
  }
  if (diffVersions(now, next).length === 0 && moved.length === 0) {
    return { status: "unchanged" };
  }
  if (!lock) {
    // Before any byte is copied; `writeCommit` decides.
    try {
      await checkMarkedFolders(
        tx,
        {
          teamId,
          projectId,
          before: bytesOf(now),
          after: bytesOf(next),
          maxBytes: markedMaxBytesOf(deps.mounts),
        },
        true,
      );
    } catch (err) {
      if (err instanceof MarkedFoldersFull) return markedFull(err);
      throw err;
    }
  }

  // A moved file keeps its object; everything else written is held already or has to be copied.
  const fresh = written.filter((path) => next.get(path)?.blobRef === "");
  const shaOf = (path: string) => (next.get(path) as PlannedFile).sha256;
  const held = await heldContents(tx, teamId, projectId, [...new Set(fresh.map(shaOf))]);
  const copies = new Map<string, Copy>();
  const pathOf = new Map<string, string>();
  for (const path of fresh) {
    const file = next.get(path) as PlannedFile;
    const { sha256, size } = file;
    // Only the store's own size counts: the one an upload claims is checked by the copy.
    const have = held.get(sha256);
    if (have) {
      next.set(path, { ...file, ...have });
      continue;
    }
    const key = projectBlobKey(prefix, teamId, projectId, sha256);
    const same = copies.get(sha256);
    next.set(path, { ...file, size: same?.size ?? size, blobRef: key });
    if (same) continue;
    const source = found.get(path)?.source ?? EMPTY_SOURCE;
    copies.set(sha256, { sha256, size, source, key });
    pathOf.set(sha256, path);
  }
  const uploads = uploadsOf(prefix, req);
  const planned = {
    kind,
    files: next,
    written,
    copies: [...copies.values()],
    pathOf,
    uploads,
    removes: moved.map((e) => ({ path: e.path, size: e.size })),
    freed: moved.reduce((n, e) => n + countedBytes(e), 0),
  };
  await req.check?.(tx, writesOf(planned));
  return planned;
}

const writesOf = (p: Pick<Plan, "files" | "written">): PlannedWrite[] =>
  p.written.map((path) => {
    const { sha256, size, executable } = p.files.get(path) as PlannedFile;
    return { path, sha256, size, executable };
  });

export type SavePreview =
  | {
      readonly status: "changes";
      /** The version the changes were judged against; 0: none yet. */
      readonly headSeq: number;
      readonly written: readonly PlannedWrite[];
    }
  | Exclude<SaveResult, { status: "saved" }>;

/** What {@link saveDirectly} would do now: step 1 alone, without a lock. Changes nothing. */
export async function previewSave(deps: SaveDeps, req: SaveRequest): Promise<SavePreview> {
  const { teamId } = req.owner;
  return withTeam(deps.db, teamId, async (tx) => {
    const planned = await plan(tx, deps, req, false);
    if (!isPlan(planned)) return planned as Exclude<SaveResult, { status: "saved" }>;
    const head = await headOf(tx, teamId, req.projectId);
    return { status: "changes", headSeq: head?.seq ?? 0, written: writesOf(planned) };
  });
}

/** The version's message when the caller gave none. Names the file of a one-file save. */
export function defaultMessage(changes: readonly ProjectSaveChange[]): string {
  const [first] = changes;
  if (changes.length === 1 && first) {
    if (first.op === "delete") return `Delete ${first.path}`;
    if (first.op === "new_folder") return `New folder ${first.path}`;
    if (first.op === "move") return `Move ${first.path} to ${first.to}`;
    return `${first.base_sha256 === null ? "Add" : "Update"} ${first.path}`;
  }
  const ops = new Set(
    changes.map((c) => (c.op === "put" ? (c.base_sha256 === null ? "Add" : "Update") : c.op)),
  );
  const verbs: Record<string, string> = { move: "Move", delete: "Delete", new_folder: "Add" };
  const only = ops.size === 1 ? [...ops][0] : undefined;
  return `${only === undefined ? "Change" : (verbs[only] ?? only)} ${changes.length} ${only === "new_folder" ? "folders" : "files"}`;
}

async function write(
  deps: SaveDeps,
  req: SaveRequest,
  mimes: ReadonlyMap<string, string>,
  copied: ReadonlySet<string>,
): Promise<SaveResult | "again"> {
  const { owner, projectId } = req;
  const { teamId } = owner;
  return withTeam(deps.db, teamId, async (tx) => {
    if (req.removeSources === true) {
      // My files' own locks come before the project's row (`lockMarkedSizes` has the order).
      await lockLegalHolds(tx);
      await lockWorkspace(tx, owner);
    }
    const planned = await plan(tx, deps, req, true);
    if (!isPlan(planned)) return planned;
    const { removes } = planned;
    const remove = async (sp: KaijuTx) => {
      if (removes.length === 0) return;
      await deleteServerFiles(
        sp,
        owner,
        removes.map((f) => f.path),
      );
    };
    if (planned.written.length === 0 && removes.length > 0) {
      // Everything is in the project already: only the originals go.
      await remove(tx);
      await auditDeleted(tx, owner, removes);
      return { status: "unchanged" };
    }
    if (planned.copies.some((c) => !mimes.has(c.sha256))) return "again";
    const tree = new Map<string, TreeFile>();
    for (const [path, f] of planned.files) {
      tree.set(path, { ...f, mime: f.mime ?? mimes.get(f.sha256) ?? "application/octet-stream" });
    }
    // By each file's own name: the same content may be stored under another one.
    for (const path of planned.written) {
      const file = tree.get(path) as TreeFile;
      tree.set(path, { ...file, mime: mimeAs(baseName(path), file.mime) });
    }
    try {
      const done = await tx.transaction(async (sp) => {
        const commit = await writeCommit(sp, {
          teamId,
          projectId,
          tree,
          author: req.author ?? { userId: owner.userId, kind: "user" },
          message: commitMessage(req.message ?? defaultMessage(req.changes)),
          markedFoldersMaxBytes: markedMaxBytesOf(deps.mounts),
          source: req.source,
          beforeAudit: () => remove(sp),
        });
        if (removes.length > 0) await auditDeleted(sp, owner, removes);
        // The team quota under its lock, after the history aggregate (P2-44).
        await checkLimitsAfterWrite(sp, teamId, deps.limits, {
          bytes: sumSizes(planned.copies) - planned.freed,
          objects: planned.copies.length,
        });
        // Only what was read and hash checked is known to be in the version, and counted there.
        await settleStaged(
          sp,
          teamId,
          planned.uploads.filter((key) => copied.has(key)),
        );
        await releaseStaged(sp, teamId, planned.uploads);
        return commit;
      });
      const files = planned.written.map((path) => {
        const { sha256, size } = tree.get(path) as TreeFile;
        return { path, sha256, size };
      });
      return { status: "saved", seq: done.seq, commitId: done.commitId, files };
    } catch (err) {
      if (isLegalHoldViolation(err)) return refused("legal_hold");
      if (err instanceof OverLimit) return refused("quota_exceeded", { limit: err.limit });
      if (err instanceof ProjectWriteBlocked) return refused(err.block);
      if (err instanceof MarkedFoldersFull) return markedFull(err);
      throw err;
    }
  });
}

/** Saves the changes as one version, or changes nothing: see the module header. */
export async function saveDirectly(deps: SaveDeps, req: SaveRequest): Promise<SaveResult> {
  const { teamId } = req.owner;
  let saved = await attempt(deps, req);
  // The same save may have landed meanwhile (a client that gave up waiting and sent it again) and
  // deleted the uploads this one was copying. Looked at again, it is done, or the uploads are gone.
  if (saved.status === "refused" && saved.error === "upload_missing") {
    saved = await attempt(deps, req);
  }
  if (saved.status === "saved") {
    // CM9: members who have it mounted see the new files; never inside the save's transaction. The
    // saver's own are in line before the answer, as for an upload (KOBE-1203): the tree lists them
    // and a notebook runs from them next. It never throws.
    await deps.mounts?.projectChanged(teamId, req.projectId, req.owner.userId);
  }
  return saved;
}

/**
 * Steps 1 to 3, then the uploads go (they stay queued for the deleter if that fails). After a
 * conflict or refusal they stay: Replace and Save as a copy name them again.
 */
async function attempt(deps: SaveDeps, req: SaveRequest): Promise<SaveResult> {
  const { teamId, userId } = req.owner;
  const { blobs } = deps;
  const objects = blobs?.objects;
  let unusable: string | undefined;
  /** Uploads whose content was copied for this save. */
  const copied = new Set<string>();
  const saved = await copyThenWrite<Plan, SaveResult>({
    db: deps.db,
    teamId,
    projectId: req.projectId,
    userId,
    limits: deps.limits,
    log: deps.log,
    failure: "direct save: a copy failed",
    plan: () => withTeam(deps.db, teamId, (tx) => plan(tx, deps, req, false)),
    isPlan,
    copiesOf: (p) => p.copies,
    freedBy: (p) => p.freed,
    concurrency: COPIES_AT_ONCE,
    store: objects
      ? async (copy, p) => {
          if (copy.source === EMPTY_SOURCE) {
            await objects.put(copy.key, Readable.from([Buffer.alloc(0)]), 0);
            return resolveMime(Buffer.alloc(0), undefined);
          }
          try {
            const head = await copyVerified(objects, copy);
            copied.add(copy.source);
            return resolveMime(head, undefined);
          } catch (err) {
            if (err instanceof SourceUnusable && p.uploads.includes(copy.source)) {
              unusable ??= p.pathOf.get(copy.sha256) ?? "";
            }
            throw err;
          }
        }
      : undefined,
    write: async (mimes) => {
      await req.beforeWrite?.();
      return write(deps, req, mimes, copied);
    },
    refuse: {
      quota: (limit) => refused("quota_exceeded", { limit }),
      storage: () =>
        unusable === undefined
          ? refused("storage_failed")
          : refused("upload_missing", { path: unusable }),
      changed: () => refused("busy"),
    },
  });
  if (blobs && (saved.status === "saved" || saved.status === "unchanged")) {
    const uploads = uploadsOf(blobs.prefix, req);
    if (saved.status === "unchanged" && uploads.length > 0) {
      await withTeam(deps.db, teamId, (tx) => releaseStaged(tx, teamId, uploads));
    }
    deleteSoon(deps.db, teamId, blobs, uploads);
  }
  return saved;
}
