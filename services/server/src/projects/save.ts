import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { isLegalHoldViolation, sql, withTeam, type KaijuTx } from "@kaiju/db";
import {
  projectFilesMax,
  WORKSPACE_FOLDER_PLACEHOLDER,
  type ProjectSaveChange,
  type ProjectSaveConflictItem,
  type ProjectSaveContent,
} from "@kaiju/protocol";
import { fireAndLog } from "../async-util.js";
import { resolveMime } from "../uploads/mime.js";
import { baseName, isInternalPath } from "../workspace-files/paths.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { currentEntry } from "../workspace-sync/store.js";
import { loadAccess, type ProjectRow } from "./access.js";
import { heldContents, sourceCheck, type CommitDeps } from "./commits.js";
import { copyThenWrite, copyVerified, SourceUnusable, sumSizes, type Copy } from "./copy-loop.js";
import { atVersion, currentTree, isCurrent } from "./file-versions.js";
import { mimeForName } from "./import.js";
import { maxFileBytesOf } from "./limits.js";
import { clashInTree, fitsMount } from "./paths.js";
import { projectWriteBlock, ProjectWriteBlocked } from "./repo-state.js";
import { checkLimitsAfterWrite, OverLimit } from "./storage.js";
import {
  commitMessage,
  diffVersions,
  headOf,
  projectBlobKey,
  writeCommit,
  type CommitAuthor,
  type Tree,
  type TreeFile,
} from "./tree.js";
import { releaseStaged, stagedKey } from "./uploads.js";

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
  | "file_too_large"
  | "too_many_files"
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
    };

export type SaveDeps = Pick<CommitDeps, "db" | "blobs" | "limits" | "mounts" | "log">;

/** Contents stored at the same time: a full folder of small files saves in seconds. */
const COPIES_AT_ONCE = 8;

const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");
/** `Copy.source` of the empty content: no object to copy. */
const EMPTY_SOURCE = "";

type PlannedFile = Omit<TreeFile, "mime"> & { readonly mime?: string };

interface Plan {
  readonly kind: ProjectRow["kind"];
  readonly files: ReadonlyMap<string, PlannedFile>;
  /** Paths this save writes. */
  readonly written: readonly string[];
  readonly copies: readonly Copy[];
  /** One file per new content, for its type and for naming it in a refusal. */
  readonly pathOf: ReadonlyMap<string, string>;
  readonly uploads: readonly string[];
}

const refused = (
  error: SaveRefusal,
  extra: Omit<Extract<SaveResult, { status: "refused" }>, "status" | "error"> = {},
): SaveResult => ({ status: "refused", error, ...extra });

const isPlan = (p: Plan | SaveResult): p is Plan => "written" in p;

interface Content {
  readonly sha256: string;
  readonly size: number;
  readonly source: string;
  readonly executable: boolean;
}

/** Where a `put`'s bytes are, or why they can't be used. */
async function contentOf(
  tx: KaijuTx,
  prefix: string,
  req: SaveRequest,
  content: ProjectSaveContent,
): Promise<Content | "source_missing" | "source_changed"> {
  const { owner, projectId } = req;
  if (content.from === "upload") {
    const { upload_id: id, sha256, size_bytes: size } = content;
    const source = stagedKey(prefix, owner, projectId, { id, size });
    return { sha256, size, source, executable: false };
  }
  if (isInternalPath(content.path)) return "source_missing";
  const entry = await currentEntry(tx, owner, content.path);
  if (!entry || entry.deleted || entry.blobKey === null || entry.sha256 === undefined) {
    return "source_missing";
  }
  const { sha256, size, blobKey: source, executable } = entry;
  if (content.sha256 !== undefined && content.sha256 !== sha256) return "source_changed";
  const allowed = await sourceCheck(tx, prefix, owner, [source]);
  return allowed(source) ? { sha256, size, source, executable } : "source_missing";
}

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

/** Where a file that is gone went: a current file that got its content after the old path lost it. */
async function movedTo(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  path: string,
  sha256: string,
): Promise<string | undefined> {
  const res = await tx.execute<{ path: string }>(sql`
    SELECT n.path FROM project_tree_entries n
     WHERE n.team_id = ${teamId} AND n.project_id = ${projectId} AND n.sha256 = ${sha256}
       AND ${isCurrent("n")}
       AND n.from_seq > (
         SELECT max(k.seq) FROM project_tree_entries o
           JOIN project_commits k ON ${atVersion("o", "k")}
          WHERE o.team_id = ${teamId} AND o.project_id = ${projectId}
            AND o.path = ${path} AND o.sha256 = ${sha256})
     ORDER BY n.from_seq, n.path LIMIT 1`);
  return res.rows[0]?.path;
}

type Conflict = Omit<ProjectSaveConflictItem, "current" | "moved_to"> & {
  /** `deleted`: the content the caller had, to find where it went. */
  readonly had?: string;
};

/** A change named twice, or a move onto itself: the caller's mistake, whatever the files are now. */
function contradiction(changes: readonly ProjectSaveChange[]): string | undefined {
  const named = new Set<string>();
  const written = new Set<string>();
  for (const c of changes) {
    if (named.has(c.path) || (c.op === "move" && c.to === c.path)) return c.path;
    named.add(c.path);
    if (c.op === "delete") continue;
    const to = c.op === "move" ? c.to : c.path;
    if (written.has(to)) return to;
    written.add(to);
  }
  return undefined;
}

/**
 * The files after the changes, and every reason they can't be made to the files `now`. A change
 * that already happened (a repeated save) is no conflict: same content there, or gone already.
 */
async function apply(
  now: Tree,
  changes: readonly ProjectSaveChange[],
  content: (c: Extract<ProjectSaveChange, { op: "put" }>) => Content,
  gone: (path: string, had: string) => Promise<boolean>,
): Promise<{ next: Map<string, PlannedFile>; written: string[]; conflicts: Conflict[] }> {
  const next = new Map<string, PlannedFile>(now);
  const conflicts: Conflict[] = [];
  const puts: [string, PlannedFile][] = [];
  const leaving = new Set(
    changes.filter((c) => c.op === "delete" || c.op === "move").map((c) => c.path),
  );
  for (const c of changes) {
    const at = now.get(c.path);
    if (c.op === "new_folder") {
      const inside = [...now.keys()].find((p) => p.startsWith(`${c.path}/`) && !leaving.has(p));
      if (at || inside !== undefined) {
        conflicts.push({ path: c.path, reason: "name_taken" });
        continue;
      }
      const path = `${c.path}/${WORKSPACE_FOLDER_PLACEHOLDER}`;
      puts.push([path, { path, sha256: EMPTY_SHA256, size: 0, blobRef: "", executable: false }]);
    } else if (c.op === "put") {
      const { sha256, size, executable } = content(c);
      if (at?.sha256 === sha256) continue;
      if (c.base_sha256 === null ? at !== undefined : at?.sha256 !== c.base_sha256) {
        if (at) {
          conflicts.push({
            path: c.path,
            reason: c.base_sha256 === null ? "name_taken" : "changed",
          });
        } else conflicts.push({ path: c.path, reason: "deleted", had: c.base_sha256 ?? "" });
        continue;
      }
      const bit = at?.executable ?? executable;
      puts.push([c.path, { path: c.path, sha256, size, blobRef: "", executable: bit }]);
    } else {
      if (!at) {
        const done = c.op === "move" && now.get(c.to)?.sha256 === c.base_sha256;
        // A delete of a file that is gone is done, unless it lives on under another name.
        if (!done && (c.op === "move" || (await gone(c.path, c.base_sha256)))) {
          conflicts.push({ path: c.path, reason: "deleted", had: c.base_sha256 });
        }
        continue;
      }
      if (at.sha256 !== c.base_sha256) {
        conflicts.push({ path: c.path, reason: "changed" });
        continue;
      }
      if (c.op === "move") {
        const there = leaving.has(c.to) ? undefined : now.get(c.to);
        if (there && there.sha256 !== c.replaces_sha256) {
          const reason = c.replaces_sha256 === undefined ? "name_taken" : "changed";
          conflicts.push({ path: c.to, reason });
          continue;
        }
        puts.push([c.to, { ...at, path: c.to }]);
      }
      next.delete(c.path);
    }
  }
  for (const [path, file] of puts) next.set(path, file);
  for (const [path] of puts) {
    const clash = clashInTree(next, path);
    if (clash !== undefined) conflicts.push({ path, reason: "path_clash", clash });
  }
  return { next, written: puts.map(([path]) => path), conflicts };
}

/** Steps 1 and, with `lock`, 3: see the module header. */
async function plan(
  tx: KaijuTx,
  deps: Pick<SaveDeps, "blobs" | "limits">,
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
  const contents = new Map<string, Content>();
  for (const c of changes) {
    if (c.op !== "put") continue;
    const found = await contentOf(tx, prefix, req, c.content);
    if (typeof found === "string") {
      const path = c.content.from === "workspace_file" ? c.content.path : c.path;
      return refused(found, { path });
    }
    if (found.size > maxFileBytesOf(deps.limits)) {
      return refused("file_too_large", { kind, path: c.path });
    }
    contents.set(c.path, found);
  }

  const now = await currentTree(tx, teamId, projectId);
  const content = (c: { path: string }) => contents.get(c.path) as Content;
  const whereTo = (path: string, had: string) => movedTo(tx, teamId, projectId, path, had);
  const { next, written, conflicts } = await apply(
    now,
    changes,
    content,
    async (path, had) => (await whereTo(path, had)) !== undefined,
  );
  for (const path of written) {
    if (!fitsMount(slug, path)) return refused("invalid_path", { path });
  }
  if (conflicts.length > 0) {
    const current = await describe(tx, teamId, projectId, [
      ...new Set(conflicts.map((c) => c.path)),
    ]);
    const items: ProjectSaveConflictItem[] = [];
    for (const { had, ...c } of conflicts) {
      const at = c.reason === "path_clash" ? undefined : current.get(c.path);
      const moved = c.reason === "deleted" && had ? await whereTo(c.path, had) : undefined;
      items.push({
        ...c,
        ...(at === undefined ? {} : { current: at }),
        ...(moved === undefined ? {} : { moved_to: moved }),
      });
    }
    const head = await headOf(tx, teamId, projectId);
    return { status: "conflict", headSeq: head?.seq ?? 0, conflicts: items };
  }
  const over = next.size - projectFilesMax(kind);
  if (over > 0 && next.size > now.size) {
    const added = written.filter((path) => !now.has(path));
    return refused("too_many_files", { kind, path: added[Math.max(0, added.length - over)] ?? "" });
  }
  if (diffVersions(now, next).length === 0) return { status: "unchanged" };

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
    const source = contents.get(path)?.source ?? EMPTY_SOURCE;
    copies.set(sha256, { sha256, size, source, key });
    pathOf.set(sha256, path);
  }
  const uploads = changes.flatMap((c) =>
    c.op === "put" && c.content.from === "upload" ? [content(c).source] : [],
  );
  return { kind, files: next, written, copies: [...copies.values()], pathOf, uploads };
}

/** The version's message when the caller gave none. Names the file of a one-file save. */
function defaultMessage(changes: readonly ProjectSaveChange[]): string {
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
): Promise<SaveResult | "again"> {
  const { owner, projectId } = req;
  const { teamId } = owner;
  return withTeam(deps.db, teamId, async (tx) => {
    const planned = await plan(tx, deps, req, true);
    if (!isPlan(planned)) return planned;
    if (planned.copies.some((c) => !mimes.has(c.sha256))) return "again";
    const tree = new Map<string, TreeFile>();
    for (const [path, f] of planned.files) {
      tree.set(path, { ...f, mime: f.mime ?? mimes.get(f.sha256) ?? "application/octet-stream" });
    }
    try {
      const done = await tx.transaction(async (sp) => {
        const commit = await writeCommit(sp, {
          teamId,
          projectId,
          tree,
          author: req.author ?? { userId: owner.userId, kind: "user" },
          message: commitMessage(req.message ?? defaultMessage(req.changes)),
        });
        // The team quota under its lock, after the history aggregate (P2-44).
        await checkLimitsAfterWrite(sp, teamId, deps.limits, {
          bytes: sumSizes(planned.copies),
          objects: planned.copies.length,
        });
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
      throw err;
    }
  });
}

/** Saves the changes as one version, or changes nothing: see the module header. */
export async function saveDirectly(deps: SaveDeps, req: SaveRequest): Promise<SaveResult> {
  const { teamId, userId } = req.owner;
  const objects = deps.blobs?.objects;
  let unusable: string | undefined;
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
    concurrency: COPIES_AT_ONCE,
    store: objects
      ? async (copy, p) => {
          const path = p.pathOf.get(copy.sha256) ?? "";
          const declared = mimeForName(baseName(path));
          if (copy.source === EMPTY_SOURCE) {
            await objects.put(copy.key, Readable.from([Buffer.alloc(0)]), 0);
            return resolveMime(Buffer.alloc(0), declared);
          }
          try {
            return resolveMime(await copyVerified(objects, copy), declared);
          } catch (err) {
            if (err instanceof SourceUnusable && p.uploads.includes(copy.source)) unusable ??= path;
            throw err;
          }
        }
      : undefined,
    write: (mimes) => write(deps, req, mimes),
    refuse: {
      quota: (limit) => refused("quota_exceeded", { limit }),
      storage: () =>
        unusable === undefined
          ? refused("storage_failed")
          : refused("upload_missing", { path: unusable }),
      changed: () => refused("busy"),
    },
  });
  if (saved.status === "saved") {
    // CM9: members who have it mounted see the new files; never inside the save's transaction.
    fireAndLog(
      deps.log,
      "project mount reconcile",
      deps.mounts?.reconcileProject(teamId, req.projectId),
      { team_id: teamId, project_id: req.projectId },
    );
  }
  return saved;
}
