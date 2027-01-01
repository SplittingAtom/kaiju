import { randomUUID } from "node:crypto";
import { pipeline, type Readable } from "node:stream";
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
 * first byte (`retention_blob_deletions`, due in hours), so one no save uses always goes. A save
 * deletes the ones it used at once. Every upload still stored counts, used, expired or kept by a
 * legal hold too: a new one must fit the Workspace's quota and object budget together with all of
 * them, whose sizes their keys carry. Only its uploader's saves can name it, as the
 * key is built from the saver's id.
 */

const UUID = "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const STAGED = `/projects/${UUID}/staged/${UUID}/${UUID}\\.[0-9]+$`;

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

/** Uploads of the Workspace still stored, due for deletion or not: how many and how large. */
export async function stagedTotals(
  tx: KaijuTx,
  teamId: string,
): Promise<{ readonly bytes: number; readonly objects: number }> {
  const res = await tx.execute<{ bytes: string; objects: string }>(sql`
    SELECT count(*) AS objects,
           COALESCE(sum(substring(key from '\\.([0-9]+)$')::bigint), 0) AS bytes
      FROM retention_blob_deletions
     WHERE team_id = ${teamId} AND key LIKE '%/staged/%' AND key ~ ${STAGED}`);
  return { bytes: Number(res.rows[0]?.bytes ?? 0), objects: Number(res.rows[0]?.objects ?? 0) };
}

/** The uploads a save used (or whose bytes never arrived) may go: `deleteQueuedNow`, or the deleter. */
export async function releaseStaged(
  tx: KaijuTx,
  teamId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  await tx.execute(sql`
    UPDATE retention_blob_deletions SET enqueued_at = now()
     WHERE team_id = ${teamId} AND key IN ${keys}`);
}

export type StageResult =
  | { readonly ok: true; readonly upload: ProjectUpload }
  | { readonly ok: false; readonly error: "quota_exceeded"; readonly limit: "bytes" | "objects" }
  | { readonly ok: false; readonly error: "size_mismatch" | "storage_failed" };

/** Stores `size` bytes (the caller checked access and the file size limit). */
export async function stageUpload(
  deps: {
    readonly db: KaijuDb;
    readonly blobs: BlobStore | undefined;
    readonly limits: TeamLimits;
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
    const waiting = await stagedTotals(tx, owner.teamId);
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
  if (over !== undefined) return fail({ ok: false, error: "quota_exceeded", limit: over });
  const meter = new UploadMeter(size);
  try {
    pipeline(body, meter, () => undefined);
    await blobs.objects.putStream(key, meter);
    if (meter.bytes === size) {
      return { ok: true, upload: { upload_id: id, sha256: meter.digest(), size_bytes: size } };
    }
  } catch (err) {
    if (meter.bytes <= size) deps.log.error({ err, teamId: owner.teamId }, "staged upload failed");
  }
  meter.destroy();
  await withTeam(db, owner.teamId, (tx) => releaseStaged(tx, owner.teamId, [key]));
  await deleteQueuedNow(db, owner.teamId, blobs, [key]);
  const error = meter.bytes === size ? "storage_failed" : "size_mismatch";
  return fail({ ok: false, error });
}
