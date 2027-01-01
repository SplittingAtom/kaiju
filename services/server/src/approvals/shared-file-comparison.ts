import { createHash } from "node:crypto";
import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  DELETE_SHARED_FILES_TOOL,
  deleteSharedFilesApprovalSchema,
  SAVE_SHARED_FILES_TOOL,
  saveSharedFilesApprovalSchema,
  SHARED_FILE_COMPARE_MAX_BYTES,
  type SharedFileComparison,
  type SharedFileSide,
} from "@kaiju/protocol";
import { loadAccess } from "../projects/access.js";
import { sourceCheck } from "../projects/commits.js";
import { fileAt, servable } from "../projects/history.js";
import type { BlobStore } from "../retention/blobs.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { currentEntries } from "../workspace-sync/store.js";
import { parseCanonicalInput } from "./canonical-input.js";
import { loadApproval } from "./store.js";

/**
 * One file of a shared files approval, before and after, for its card (KOBE-1211, AP1). Each side is
 * shown only if its bytes have the hash the approval is signed over, so the member never judges
 * other contents than the ones their approval saves.
 */
interface Deps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
}

interface Content {
  readonly key: string;
  readonly sha256: string;
}
type Side = Content | Exclude<SharedFileSide, { status: "text" }>;

interface Asked {
  readonly place: { readonly id: string };
  readonly base_seq: number;
  readonly path: string;
  readonly base: string | null;
  /** The new content: in My files, or the same content elsewhere (a move); null: none (a delete). */
  readonly after: { readonly from: string; readonly sha256: string } | "before" | null;
}

function askedFile(tool: string, input: unknown, index: number): Asked | undefined {
  if (tool === SAVE_SHARED_FILES_TOOL) {
    const { data } = saveSharedFilesApprovalSchema.safeParse(input);
    const file = data?.files[index];
    if (!data || !file) return undefined;
    const after = { from: file.from, sha256: file.sha256 };
    return { ...data, path: file.path, base: file.base_sha256, after };
  }
  if (tool !== DELETE_SHARED_FILES_TOOL) return undefined;
  const { data } = deleteSharedFilesApprovalSchema.safeParse(input);
  const file = data?.files[index];
  if (!data || !file) return undefined;
  const after = file.move_to === null ? null : "before";
  return { ...data, path: file.path, base: file.base_sha256, after };
}

async function beforeOf(
  tx: KaijuTx,
  blobs: BlobStore,
  owner: WorkspaceOwner,
  asked: Asked,
): Promise<Side> {
  if (asked.base === null) return { status: "none" };
  const { id } = asked.place;
  if (!(await loadAccess(tx, owner, id))) return { status: "unavailable" };
  const file = await fileAt(tx, owner.teamId, id, asked.base_seq, asked.path);
  if (file?.sha256 !== asked.base || !servable(blobs, owner.teamId, id, file.blobRef)) {
    return { status: "unavailable" };
  }
  if (file.size > SHARED_FILE_COMPARE_MAX_BYTES) return { status: "too_large" };
  return { key: file.blobRef, sha256: file.sha256 };
}

async function afterOf(
  tx: KaijuTx,
  blobs: BlobStore,
  owner: WorkspaceOwner,
  from: string,
  sha256: string,
): Promise<Side> {
  const [entry] = await currentEntries(tx, owner, [from]);
  const key = entry?.blobKey ?? null;
  if (!entry || entry.deleted || entry.sha256 !== sha256 || key === null) {
    return { status: "changed" };
  }
  if (!(await sourceCheck(tx, blobs.prefix, owner, [key]))(key)) return { status: "unavailable" };
  if (entry.size > SHARED_FILE_COMPARE_MAX_BYTES) return { status: "too_large" };
  return { key, sha256 };
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

async function read(blobs: BlobStore, side: Side): Promise<SharedFileSide> {
  if ("status" in side) return side;
  const object = await blobs.objects.get(side.key);
  if (!object) return { status: "unavailable" };
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of object.body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > SHARED_FILE_COMPARE_MAX_BYTES) return { status: "too_large" };
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (createHash("sha256").update(bytes).digest("hex") !== side.sha256) {
    return { status: "unavailable" };
  }
  if (bytes.includes(0)) return { status: "binary" };
  try {
    return { status: "text", text: decoder.decode(bytes) };
  } catch {
    return { status: "binary" };
  }
}

/** Undefined: no such file, not a shared files approval, or not the caller's. */
export async function compareSharedFile(
  deps: Deps,
  owner: WorkspaceOwner,
  approvalId: string,
  index: number,
): Promise<SharedFileComparison | undefined> {
  const { blobs } = deps;
  const found = await withTeam(deps.db, owner.teamId, async (tx) => {
    const row = await loadApproval(tx, owner.teamId, approvalId);
    if (row?.userId !== owner.userId) return undefined;
    const asked = askedFile(row.tool, parseCanonicalInput(row), index);
    if (!asked) return undefined;
    if (!blobs) return { asked, before: NO_STORAGE, after: NO_STORAGE };
    const before = await beforeOf(tx, blobs, owner, asked);
    const { after } = asked;
    return {
      asked,
      before,
      after:
        after === null
          ? ({ status: "none" } as const)
          : after === "before"
            ? before
            : await afterOf(tx, blobs, owner, after.from, after.sha256),
    };
  });
  if (!found) return undefined;
  const { asked, before, after } = found;
  if (!blobs) return { path: asked.path, before: NO_STORAGE, after: NO_STORAGE };
  const first = await read(blobs, before);
  return {
    path: asked.path,
    before: first,
    after: after === before ? first : await read(blobs, after),
  };
}

const NO_STORAGE = { status: "unavailable" } as const;
