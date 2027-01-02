import { randomUUID } from "node:crypto";
import { pipeline, type Readable, type TransformCallback } from "node:stream";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { ProjectUpload } from "@kaiju/protocol";
import type { Logger } from "pino";
import { deleteQueuedNow, type BlobStore } from "../retention/blobs.js";
import { UploadMeter } from "../uploads/meter.js";
import { lockTeamStorage } from "../uploads/quota.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { overLimit, type TeamLimits } from "./storage.js";
import { queueProjectBlobs } from "./tree.js";

/**
 * Content uploaded for a direct save (KOBE-1202), before the save that names it: an upload of many
 * files is many requests and one version. An upload is not in the project. It is an object under
 * the project's own tree, `staged/<user>/<upload>.<size>`, queued for the blob deleter before its
 * first byte (`retention_blob_deletions`, due in hours), so one no save uses always goes. Only its
 * uploader's saves can name it, as the key is built from the saver's id.
 *
 * **What counts.** A new upload must fit the Workspace's quota and object budget together with
 * every stored upload, due for deletion or not (its key carries its size), and its member's own
 * limit of unsaved uploads. Two kinds are {@link SETTLED} and don't count: one whose content a save
 * copied, hash checked, into a version, where it counts already; and one that broke off, of which
 * nothing was stored. A save deletes its uploads at once, in the background. A legal hold keeps
 * them, so there the settled ones stay stored without counting twice.
 */

const UUID = "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/** Uploads one member may have stored in a Workspace without having saved them. */
export const MAX_WAITING_UPLOADS = 5_000;

export function stagedKey(
  prefix: string,
  owner: WorkspaceOwner,
  projectId: string,
  upload: { readonly id: string; readonly size: number },
): string {
  const ids = [owner.teamId, projectId, owner.userId, upload.id];
  if (!ids.every((id) => new RegExp(`^${UUID}$`).test(id)) || !Number.isSafeInteger(upload.size)) {
    throw new Error("staged upload: bad key parts");
  }
  return `${prefix}teams/${owner.teamId}/projects/${projectId}/staged/${owner.userId}/${upload.id}.${upload.size}`;
}

/**
 * The queue time of a settled upload: long due, and a time no clock writes. Only the blob deleter
 * reads `enqueued_at` (due or not, and oldest first).
 */
const SETTLED = sql.raw(`timestamptz '1970-01-01 00:00:00+00'`);

/**
 * Stored uploads that count: of the Workspace, and of this member. Runs under the Workspace's
 * storage lock over its whole deletion queue, so a key is taken apart with plain string functions
 * (a pattern match cost 50 times as much). Keys of another shape are not uploads.
 */
async function stagedTotals(
  tx: KaijuTx,
  prefix: string,
  { teamId, userId }: { readonly teamId: string; readonly userId: string | null },
): Promise<{ bytes: number; objects: number; ownBytes: number; ownObjects: number }> {
  const root = `${prefix}teams/${teamId}/projects/`;
  const size = sql`split_part(q.key, '.', -1)`;
  const res = await tx.execute<
    Record<"bytes" | "objects" | "own_bytes" | "own_objects", string>
  >(sql`
    SELECT count(u.size) AS objects, COALESCE(sum(u.size), 0) AS bytes,
           count(u.size) FILTER (WHERE u.own) AS own_objects,
           COALESCE(sum(u.size) FILTER (WHERE u.own), 0) AS own_bytes
      FROM (SELECT q.owner_user_id = ${userId}::uuid AS own,
                   CASE WHEN split_part(substr(q.key, ${root.length + 1}::integer), '/', 2) = 'staged'
                         AND length(${size}) BETWEEN 1 AND 15
                         AND translate(${size}, '0123456789', '') = ''
                        THEN ${size}::bigint END AS size
              FROM retention_blob_deletions q
             WHERE q.team_id = ${teamId} AND q.enqueued_at > ${SETTLED}
               AND starts_with(q.key, ${root})) u`);
  const row = res.rows[0];
  return {
    bytes: Number(row?.bytes ?? 0),
    objects: Number(row?.objects ?? 0),
    ownBytes: Number(row?.own_bytes ?? 0),
    ownObjects: Number(row?.own_objects ?? 0),
  };
}

/** What `GET /v1/team/storage` shows (KOBE-1210): uploads that count against the quota unsaved. */
export async function waitingUploads(
  tx: KaijuTx,
  prefix: string,
  teamId: string,
): Promise<{ readonly bytes: number; readonly objects: number }> {
  const { bytes, objects } = await stagedTotals(tx, prefix, { teamId, userId: null });
  return { bytes, objects };
}

/** These uploads may go (a settled one stays settled): then {@link deleteSoon}, or the deleter. */
export async function releaseStaged(
  tx: KaijuTx,
  teamId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  await tx.execute(sql`
    UPDATE retention_blob_deletions SET enqueued_at = LEAST(enqueued_at, now())
     WHERE team_id = ${teamId} AND key IN ${keys}`);
}

/** These uploads may go and no longer count: see the module header. */
export async function settleStaged(
  tx: KaijuTx,
  teamId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  await tx.execute(sql`
    UPDATE retention_blob_deletions SET enqueued_at = ${SETTLED}
     WHERE team_id = ${teamId} AND key IN ${keys}`);
}

/** Deletions waiting in this process; beyond it they are left to the nightly deleter. */
const MAX_PENDING_DELETES = 100;
let pendingDeletes = 0;
let lastDelete = Promise.resolve();

/**
 * Deletes released uploads in the background, one batch at a time: each holds a connection and the
 * legal-hold lock for as long as the object store takes. What does not get deleted stays queued.
 */
export function deleteSoon(
  db: KaijuDb,
  teamId: string,
  blobs: BlobStore,
  keys: readonly string[],
): void {
  if (keys.length === 0 || pendingDeletes >= MAX_PENDING_DELETES) return;
  pendingDeletes++;
  lastDelete = lastDelete
    .then(() => deleteQueuedNow(db, teamId, blobs, keys))
    .finally(() => {
      pendingDeletes--;
    });
}

/** An {@link UploadMeter} that fails when fewer than `size` bytes came: then nothing is stored. */
class ExactMeter extends UploadMeter {
  constructor(private readonly size: number) {
    super(size);
  }

  override _flush(done: TransformCallback): void {
    done(this.bytes === this.size ? null : new Error("the upload ended early"));
  }
}

export type StageResult =
  | { readonly ok: true; readonly upload: ProjectUpload }
  | { readonly ok: false; readonly error: "quota_exceeded"; readonly limit: "bytes" | "objects" }
  /** The member has too much, or too many files, uploaded and not saved. */
  | { readonly ok: false; readonly error: "uploads_waiting"; readonly maxBytes: number }
  | { readonly ok: false; readonly error: "size_mismatch" | "storage_failed" };

/** Stores `size` bytes (the caller checked access and the file size limit). */
export async function stageUpload(
  deps: {
    readonly db: KaijuDb;
    readonly blobs: BlobStore | undefined;
    readonly limits: TeamLimits;
    readonly maxWaitingBytes: number;
    readonly log: Pick<Logger, "error">;
  },
  owner: WorkspaceOwner,
  projectId: string,
  content: { readonly size: number; readonly body: Readable },
): Promise<StageResult> {
  const { blobs, db } = deps;
  const { size, body } = content;
  const fail = <T extends StageResult>(result: T): T => {
    body.destroy();
    return result;
  };
  if (!blobs) return fail({ ok: false, error: "storage_failed" });
  const id = randomUUID();
  const key = stagedKey(blobs.prefix, owner, projectId, { id, size });
  const over = await withTeam(db, owner.teamId, async (tx) => {
    // Under the team's storage lock: two uploads that fit alone cannot both pass the limit.
    await lockTeamStorage(tx, owner.teamId);
    const waiting = await stagedTotals(tx, blobs.prefix, owner);
    if (
      waiting.ownBytes + size > deps.maxWaitingBytes ||
      waiting.ownObjects >= MAX_WAITING_UPLOADS
    ) {
      return "own" as const;
    }
    const limit = await overLimit(
      tx,
      owner.teamId,
      deps.limits,
      waiting.bytes + size,
      waiting.objects + 1,
    );
    if (limit === undefined) {
      await queueProjectBlobs(tx, owner.teamId, projectId, owner.userId, [key], "reservation");
    }
    return limit;
  });
  if (over === "own") {
    return fail({ ok: false, error: "uploads_waiting", maxBytes: deps.maxWaitingBytes });
  }
  if (over !== undefined) return fail({ ok: false, error: "quota_exceeded", limit: over });
  const meter = new ExactMeter(size);
  try {
    pipeline(body, meter, () => undefined);
    await blobs.objects.putStream(key, meter);
    return { ok: true, upload: { upload_id: id, sha256: meter.digest(), size_bytes: size } };
  } catch (err) {
    if (meter.bytes === size) deps.log.error({ err, teamId: owner.teamId }, "staged upload failed");
  }
  meter.destroy();
  // Without all its bytes the store completed nothing. With them it may have, whatever it answered.
  const whole = meter.bytes === size;
  await withTeam(db, owner.teamId, (tx) =>
    (whole ? releaseStaged : settleStaged)(tx, owner.teamId, [key]),
  );
  deleteSoon(db, owner.teamId, blobs, [key]);
  return fail({ ok: false, error: whole ? "storage_failed" : "size_mismatch" });
}
