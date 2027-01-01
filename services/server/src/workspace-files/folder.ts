import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { WORKSPACE_FOLDER_PLACEHOLDER } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import { teamObjectsAllow } from "../uploads/quota.js";
import { checkoutsHold } from "../workspace-sync/checkouts.js";
import { workspaceBlobKey, type WorkspaceOwner } from "../workspace-sync/keys.js";
import { resolveLimits } from "../workspace-sync/quota.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { blobState, lockWorkspace, reserveUpload } from "../workspace-sync/store.js";
import { WRITE_SPAN, lockWaitSpan, s3PutSpan, writeTxSpan } from "../workspace-sync/write-spans.js";
import { pathIsTaken } from "./browse.js";
import { ancestorsOf, joinPath } from "./paths.js";
import {
  fail,
  OBJECTS,
  QUOTA,
  READ_ONLY,
  TAKEN,
  resultOutcome,
  storeBlob,
  type Failure,
} from "./upload.js";

export type FolderResult = { readonly ok: true; readonly path: string } | Failure;

const EMPTY = Buffer.alloc(0);
const EMPTY_SHA256 = createHash("sha256").update(EMPTY).digest("hex");

/** Writes spans as an upload: New folder is a zero-byte browser write. */
const KIND = "upload" as const;

/**
 * New folder (KOBE-1133): an empty folder of the member's own workspace. Folders exist only
 * through their files, so this writes the zero-byte {@link WORKSPACE_FOLDER_PLACEHOLDER} inside it,
 * the same S3-first steps as an upload (upload.ts) for empty content:
 *  1. read-only checks: nothing at the folder's path or in its way; the empty content's blob (held
 *     already, or a zero-byte reservation under the team's object budget);
 *  2. the empty object put to its content-addressed key and recorded (skipped when held);
 *  3. one team transaction: the workspace lock, the checkout still held (KOBE-579), the clash check
 *     again (atomic with the write), the workspace file count, `putServerFile` (origin `server`)
 *     and the `workspace.folder_created` audit event.
 * The caller has checked the path rules and the read-only areas. Never overwrites.
 */
export async function createWorkspaceFolder(
  db: KaijuDb,
  sync: WorkspaceSync,
  owner: WorkspaceOwner,
  folder: string,
): Promise<FolderResult> {
  const blobKey = workspaceBlobKey(sync.prefix, owner, EMPTY_SHA256);
  const ancestors = ancestorsOf(folder);
  const pre = await writeTxSpan(
    WRITE_SPAN.reserveTx,
    KIND,
    () =>
      withTeam(db, owner.teamId, async (tx) => {
        if (await pathIsTaken(tx, owner, folder, ancestors)) return "taken" as const;
        const held = await blobState(tx, owner, EMPTY_SHA256);
        if (held !== "absent") return held;
        if (!(await teamObjectsAllow(tx, owner.teamId, sync.teamMaxObjects))) {
          return "over_objects" as const;
        }
        const ok = await reserveUpload(tx, owner, 0, resolveLimits(sync.limits));
        return ok ? ("reserved" as const) : ("over_quota" as const);
      }),
    String,
  );
  if (pre === "taken") return TAKEN;
  if (pre === "over_objects") return OBJECTS;
  if (pre === "over_quota") return QUOTA;
  if (pre === "deleting") {
    return fail(503, "sandbox_unavailable", "That content is being cleaned up; try again shortly.");
  }
  if (pre === "reserved") {
    const stored = await storeBlob(
      db,
      sync,
      owner,
      { sha256: EMPTY_SHA256, blobKey, size: 0, kind: KIND },
      () => s3PutSpan(KIND, "put", () => sync.objects.put(blobKey, Readable.from([EMPTY]), 0)),
    );
    if (stored) return stored;
  }
  const manifest = () =>
    withTeam(db, owner.teamId, (tx) => writePlaceholder(tx, sync, owner, folder, blobKey));
  return writeTxSpan(WRITE_SPAN.manifestTx, KIND, manifest, resultOutcome);
}

async function writePlaceholder(
  tx: KaijuTx,
  sync: WorkspaceSync,
  owner: WorkspaceOwner,
  folder: string,
  blobKey: string,
): Promise<FolderResult> {
  const placeholder = joinPath(folder, WORKSPACE_FOLDER_PLACEHOLDER);
  const state = await lockWaitSpan(KIND, "workspace", () => lockWorkspace(tx, owner));
  if (!(await checkoutsHold(tx, owner, [placeholder]))) return READ_ONLY;
  // Under the workspace lock: the clash check is atomic with the write.
  if (await pathIsTaken(tx, owner, folder, ancestorsOf(folder))) return TAKEN;
  // Adds no bytes, so the team's storage is not asked (nor locked: the audit row comes after).
  const decision = await sync.memberQuota(tx, {
    owner,
    fileBytes: 0,
    liveFiles: state.liveFiles + 1,
    liveBytes: state.liveBytes,
  });
  if (!decision.ok) return QUOTA;
  await sync.putServerFile(
    tx,
    owner,
    { path: placeholder, sha256: EMPTY_SHA256, size: 0, blobKey },
    "user",
  );
  await recordAudit(tx, {
    action: "workspace.folder_created",
    teamId: owner.teamId,
    target: { userId: owner.userId },
  });
  return { ok: true, path: folder };
}
