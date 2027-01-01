import { randomUUID } from "node:crypto";
import { pipeline, type Readable } from "node:stream";
import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { WorkspaceFileError } from "@kaiju/protocol";
import { logger } from "../logger.js";
import { recordAudit } from "../audit/record.js";
import { UploadMeter, UploadTooLargeError } from "../uploads/meter.js";
import {
  StorageFull,
  checkTeamStorage,
  storageLimit,
  storageUsed,
  teamObjectsAllow,
} from "../uploads/quota.js";
import { workspaceBlobKey, workspacePrefix, type WorkspaceOwner } from "../workspace-sync/keys.js";
import { checkoutsHold } from "../workspace-sync/checkouts.js";
import { resolveLimits } from "../workspace-sync/quota.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import {
  WRITE_SPAN,
  lockWaitSpan,
  s3PutSpan,
  writeTxSpan,
  type WriteKind,
} from "../workspace-sync/write-spans.js";
import {
  blobState,
  finishUpload,
  lockWorkspace,
  recordBlob,
  reserveUpload,
  type StoredEntry,
} from "../workspace-sync/store.js";
import { pathIsTaken } from "./browse.js";
import { ancestorsOf, copyPath, numberedPath } from "./paths.js";

export type Failure = {
  readonly ok: false;
  readonly status: 403 | 409 | 413 | 502 | 503 | 507;
  readonly code: WorkspaceFileError["code"];
  readonly message: string;
  /** Which limit a `quota_exceeded` hit (GV2): the object budget names itself. */
  readonly limit?: "bytes" | "objects";
};
export type UploadResult = { readonly ok: true; readonly entry: StoredEntry } | Failure;

export const fail = (
  status: Failure["status"],
  code: Failure["code"],
  message: string,
): Failure => ({
  ok: false,
  status,
  code,
  message,
});
export const TAKEN = fail(409, "already_exists", "A file or folder with that name already exists.");
export const QUOTA = fail(507, "quota_exceeded", "Your workspace has no room for this file.");
/** The checkout ended while the write was on its way (KOBE-579): the folder is read-only again. */
export const READ_ONLY = fail(
  403,
  "read_only",
  "Project files and thread uploads are read-only here.",
);
/** GV2 (KOBE-579): the team's object budget is used up. */
export const OBJECTS: Failure = {
  ...fail(
    507,
    "quota_exceeded",
    "Your workspace holds as many stored objects as its budget allows.",
  ),
  limit: "objects",
};

/** The upload being received: its bytes arrive as a stream, size and hash are known at the end. */
export interface IncomingFile {
  readonly body: Readable;
  /** Most bytes accepted; the stream is cut off past it (mid-stream, never fully received). */
  readonly limitBytes: number;
  /** The team's storage quota default (KOBE-143), used when the team has no limit of its own. */
  readonly teamQuotaDefaultBytes: number;
  /**
   * A rail drop into uploads/ (KOBE-199): a clash never fails, the file takes the first free
   * `name (n).ext`, chosen under the workspace lock; the audit event records `area: "drop"`.
   */
  readonly drop?: boolean;
  /**
   * Edit as file (KOBE-485): the bytes are this artifact version's, copied by the server. A clash
   * never fails nor overwrites: the file takes the first free `name-2.ext`, `name-3.ext` …, chosen
   * under the workspace lock; the audit event records `area: "artifact"` with the ids.
   */
  readonly artifact?: { readonly artifactId: string; readonly version: number };
}

/** Copies tried after a drop's name clash before giving up (already_exists). */
const MAX_COPIES = 100;

type CopyName = (path: string, n: number) => string;

/** How a clash is named: a drop's `name (n).ext`, an artifact copy's `name-n.ext` (from 2). */
function copyNaming(incoming: IncomingFile): { name: CopyName; first: number } | undefined {
  if (incoming.artifact) return { name: numberedPath, first: 2 };
  if (incoming.drop === true) return { name: copyPath, first: 1 };
  return undefined;
}

/** The path to write: `path`, or the first free copy of it; undefined when none is. */
async function freePath(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  path: string,
  ancestors: readonly string[],
  copy: { name: CopyName; first: number } | undefined,
): Promise<string | undefined> {
  if (!(await pathIsTaken(tx, owner, path, ancestors))) return path;
  if (!copy) return undefined;
  for (let n = copy.first; n < copy.first + MAX_COPIES; n += 1) {
    const candidate = copy.name(path, n);
    if (!(await pathIsTaken(tx, owner, candidate, ancestors))) return candidate;
  }
  return undefined;
}

/** The write kind its spans carry (KOBE-529). */
function writeKind(incoming: IncomingFile): WriteKind {
  if (incoming.artifact) return "artifact";
  return incoming.drop === true ? "drop" : "upload";
}

/** A failure's code word, `ok` for a success: a write span's outcome. */
export const resultOutcome = (result: { ok: true } | { ok: false; code: string }): string =>
  result.ok ? "ok" : result.code;

/** The audit target of an upload: ids and counts only, never a name, path or content. */
function uploadAudit(owner: WorkspaceOwner, size: number, incoming: IncomingFile) {
  if (incoming.artifact) {
    return { userId: owner.userId, bytes: size, area: "artifact" as const, ...incoming.artifact };
  }
  return { userId: owner.userId, bytes: size, ...(incoming.drop ? { area: "drop" as const } : {}) };
}

/**
 * A browser upload into the user's own workspace (KOBE-148, streaming since KOBE-184). Same
 * S3-first pattern as the sandbox's blob PUT (KOBE-27) and the uploads pipeline (KOBE-143):
 *  1. read-only checks (the path is free, the team has room at all);
 *  2. the body streams through KOBE-143's `UploadMeter` (size limit, SHA-256) into a staging
 *     object with `putStream`: bounded memory, whatever the file's size;
 *  3. reserve the workspace's room for the now-known size, server-side copy staging to the
 *     content-addressed key (skipped when the workspace already holds that content), record the blob;
 *  4. in one team transaction: workspace quota, `putServerFile` (origin `server`), its audit event,
 *     then the team's storage quota under KOBE-143's per-team lock (last: KOBE-1219); over it, all
 *     of it rolls back.
 * The staging object is always deleted. The sandbox pulls the file before its next run; an edit
 * based on an older revision becomes a conflict copy on its side. Never overwrites.
 */
export async function uploadToWorkspace(
  db: KaijuDb,
  sync: WorkspaceSync,
  owner: WorkspaceOwner,
  path: string,
  incoming: IncomingFile,
): Promise<UploadResult> {
  const ancestors = ancestorsOf(path);
  const copy = copyNaming(incoming) !== undefined;
  const kind = writeKind(incoming);
  const pre = await writeTxSpan(
    WRITE_SPAN.reserveTx,
    kind,
    () =>
      withTeam(db, owner.teamId, async (tx) => {
        if (!copy && (await pathIsTaken(tx, owner, path, ancestors))) return "taken" as const;
        const limit = await storageLimit(tx, owner.teamId, incoming.teamQuotaDefaultBytes);
        const used = await storageUsed(tx, owner.teamId);
        return used >= limit ? ("full" as const) : ("ok" as const);
      }),
    String,
  );
  if (pre !== "ok") {
    incoming.body.destroy(); // refused before reading: never leave the body to the socket
    return pre === "taken" ? TAKEN : QUOTA;
  }

  const staging = `${workspacePrefix(sync.prefix, owner)}incoming/${randomUUID()}`;
  const meter = new UploadMeter(incoming.limitBytes);
  try {
    pipeline(incoming.body, meter, () => undefined);
    await s3PutSpan(kind, "stream", () => sync.objects.putStream(staging, meter));
  } catch (err) {
    meter.destroy();
    incoming.body.destroy();
    await discard(sync, staging, kind);
    if (err instanceof UploadTooLargeError || meter.bytes > incoming.limitBytes) {
      return fail(
        413,
        "file_too_large",
        `Files over ${incoming.limitBytes} bytes are not accepted.`,
      );
    }
    logger.error({ err, teamId: owner.teamId }, "workspace upload failed");
    return fail(502, "sandbox_unavailable", "Object storage is unavailable; try again.");
  }
  try {
    return await commitUpload(db, sync, owner, path, ancestors, staging, meter, incoming);
  } finally {
    await discard(sync, staging, kind);
  }
}

/** A write rolled back by {@link StorageFull} is answered; any other error goes on. */
export const quotaAnswer = (err: unknown): Failure => {
  if (err instanceof StorageFull) return QUOTA;
  throw err;
};

async function discard(sync: WorkspaceSync, key: string, kind: WriteKind): Promise<void> {
  try {
    await s3PutSpan(kind, "delete", () => sync.objects.delete([key]));
  } catch (err) {
    logger.warn({ err }, "workspace upload: could not delete the staging object");
  }
}

async function commitUpload(
  db: KaijuDb,
  sync: WorkspaceSync,
  owner: WorkspaceOwner,
  path: string,
  ancestors: readonly string[],
  staging: string,
  meter: UploadMeter,
  incoming: IncomingFile,
): Promise<UploadResult> {
  const { limits } = sync;
  const size = meter.bytes;
  const sha256 = meter.digest();
  if (size > limits.maxFileBytes) {
    return fail(413, "file_too_large", `Files over ${limits.maxFileBytes} bytes are not accepted.`);
  }
  const blobKey = workspaceBlobKey(sync.prefix, owner, sha256);
  const kind = writeKind(incoming);
  const reserved = await writeTxSpan(
    WRITE_SPAN.reserveTx,
    kind,
    () =>
      withTeam(db, owner.teamId, async (tx) => {
        const copies = copyNaming(incoming) !== undefined;
        if (!copies && (await pathIsTaken(tx, owner, path, ancestors))) return "taken" as const;
        const held = await blobState(tx, owner, sha256);
        if (held !== "absent") return held;
        if (!(await teamObjectsAllow(tx, owner.teamId, sync.teamMaxObjects))) {
          return "over_objects" as const;
        }
        const ok = await reserveUpload(tx, owner, size, resolveLimits(limits));
        return ok ? ("reserved" as const) : ("over_quota" as const);
      }),
    String,
  );
  if (reserved === "taken") return TAKEN;
  if (reserved === "over_objects") return OBJECTS;
  if (reserved === "over_quota") return QUOTA;
  if (reserved === "deleting") {
    return fail(503, "sandbox_unavailable", "That content is being cleaned up; try again shortly.");
  }
  if (reserved === "reserved") {
    const stored = await storeBlob(db, sync, owner, { sha256, blobKey, size, kind }, () =>
      s3PutSpan(kind, "copy", () => sync.objects.copy(staging, blobKey)),
    );
    if (stored) return stored;
  }

  const manifest = () =>
    withTeam(db, owner.teamId, async (tx): Promise<UploadResult> => {
      const state = await lockWaitSpan(kind, "workspace", () => lockWorkspace(tx, owner));
      // Under the workspace lock: the clash check (and a drop's free name) is atomic with the write.
      const target = await freePath(tx, owner, path, ancestors, copyNaming(incoming));
      if (target === undefined) return TAKEN;
      if (!(await checkoutsHold(tx, owner, [target]))) return READ_ONLY;
      const decision = await sync.memberQuota(tx, {
        owner,
        fileBytes: size,
        liveFiles: state.liveFiles + 1,
        liveBytes: state.liveBytes + size,
      });
      if (!decision.ok) return QUOTA;
      const entry = await sync.putServerFile(
        tx,
        owner,
        { path: target, sha256, size, blobKey },
        "user",
      );
      await recordAudit(tx, {
        action: "workspace.file_uploaded",
        teamId: owner.teamId,
        target: uploadAudit(owner, size, incoming),
      });
      // The team's storage quota (KOBE-143): checked under its lock, held to the commit, so uploads
      // racing across the team's members cannot jointly pass the limit.
      await lockWaitSpan(kind, "team_storage", () =>
        checkTeamStorage(tx, owner.teamId, incoming.teamQuotaDefaultBytes),
      );
      return { ok: true, entry };
    }).catch(quotaAnswer);
  return writeTxSpan(WRITE_SPAN.manifestTx, kind, manifest, resultOutcome);
}

/**
 * Writes the content to its key (`write`: the upload's staging copy, a save's put) and records the
 * blob; always ends the reservation `reserveUpload` made for it.
 */
export async function storeBlob(
  db: KaijuDb,
  sync: WorkspaceSync,
  owner: WorkspaceOwner,
  blob: {
    readonly sha256: string;
    readonly blobKey: string;
    readonly size: number;
    readonly kind: WriteKind;
  },
  write: () => Promise<void>,
): Promise<Failure | undefined> {
  const { sha256, size } = blob;
  let added = false;
  let finished = false;
  try {
    await write();
    const recorded = await writeTxSpan(
      WRITE_SPAN.blobTx,
      blob.kind,
      () =>
        withTeam(db, owner.teamId, async (tx) => {
          const outcome = await recordBlob(tx, owner, sha256, size);
          await finishUpload(tx, owner, size, outcome === "added");
          return outcome;
        }),
      String,
    );
    finished = true;
    added = recorded === "added";
    if (recorded === "deleting") {
      return fail(503, "sandbox_unavailable", "That content is being cleaned up; try again.");
    }
    return undefined;
  } catch (err) {
    logger.error({ err, teamId: owner.teamId }, "workspace upload failed");
    return fail(502, "sandbox_unavailable", "Object storage is unavailable; try again.");
  } finally {
    if (!finished) {
      // A failed upload still ends its reservation (a crash leaves it to collection).
      await withTeam(db, owner.teamId, (tx) => finishUpload(tx, owner, size, added)).catch(
        (err: unknown) => logger.error({ err }, "could not end an upload reservation"),
      );
    }
  }
}
