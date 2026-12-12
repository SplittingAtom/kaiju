import { sql, type KaijuTx } from "@kaiju/db";
import type { ContextStarterArtifact, ContextStarterToolCall } from "@kaiju/protocol";
import { mentionAllowed } from "../runs/mentions.js";
import type { ObjectStore } from "../workspace-sync/object-store.js";
import { categoryOf, isTextSample, lastSegment, type ArtifactMeta } from "./artifact-meta.js";
import { SAMPLE_TEXT_BYTES, type Sample } from "./prompt.js";

/**
 * The member's attachments, resolved with the member's own access (KOBE-1001, spec smart-starters
 * 7.3 "Sampling and access", privacy rule 1): an upload is one of the member's own (not rejected
 * by the scan), an `@file` a live file of their own synced workspace (mention rules first), a
 * connector object one of a connector the member can use now. Anything else is "unknown": not
 * theirs, gone, or not usable, one answer for all.
 */

export type Resolved =
  | {
      readonly kind: "file";
      readonly meta: Extract<ArtifactMeta, { kind: "file" }>;
      /** The content's SHA-256 (the cache key's version). */
      readonly sha256: string;
      /** The object key to sample, when the file is text worth sampling. */
      readonly blobKey: string | null;
    }
  | {
      readonly kind: "object";
      readonly meta: Extract<ArtifactMeta, { kind: "table" | "view" | "item" }>;
      readonly connectorId: string;
      readonly ref: string;
      readonly objectKind: "table" | "view" | "item";
      readonly describe?: ContextStarterToolCall | undefined;
      readonly sample?: ContextStarterToolCall | undefined;
    };

type UploadRow = {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  blob_ref: string;
  scan_status: string;
};

type WorkspaceRow = { path: string; sha256: string | null; blob_key: string | null; size: number };

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Resolves every artifact in order, or undefined when any is unknown. `connectors` holds the
 * connectors the member can use now (id → name).
 */
export async function resolveArtifacts(
  tx: KaijuTx,
  viewer: { readonly teamId: string; readonly userId: string },
  artifacts: readonly ContextStarterArtifact[],
  connectors: ReadonlyMap<string, { readonly name: string }>,
  /** Uploads are scanned on this site: an unscanned upload (`none`) is metadata only. */
  scanning = false,
): Promise<Resolved[] | undefined> {
  const { teamId, userId } = viewer;
  const fileIds = artifacts.flatMap((a) => (a.kind === "upload" ? [a.fileId] : []));
  const paths = artifacts.flatMap((a) => (a.kind === "workspace_file" ? [a.path] : []));
  if (!paths.every(mentionAllowed)) return undefined;
  const uploads = new Map<string, UploadRow>();
  if (fileIds.length > 0) {
    const res = await tx.execute<UploadRow>(sql`
      SELECT id, name, mime_type, size_bytes, sha256, blob_ref, scan_status FROM files
       WHERE team_id = ${teamId} AND user_id = ${userId} AND kind = 'upload'
         AND scan_status <> 'rejected' AND id IN ${[...new Set(fileIds)]}`);
    for (const r of res.rows) uploads.set(r.id, r);
  }
  const files = new Map<string, WorkspaceRow>();
  if (paths.length > 0) {
    const res = await tx.execute<WorkspaceRow>(sql`
      SELECT path, sha256, blob_key, size FROM workspace_files
       WHERE team_id = ${teamId} AND user_id = ${userId} AND NOT deleted
         AND path IN ${[...new Set(paths)]}`);
    for (const r of res.rows) files.set(r.path, r);
  }
  const out: Resolved[] = [];
  for (const a of artifacts) {
    if (a.kind === "upload") {
      const row = uploads.get(a.fileId);
      if (!row) return undefined;
      out.push({
        kind: "file",
        meta: {
          kind: "file",
          name: row.name,
          category: categoryOf(row.name),
          sizeBytes: Number(row.size_bytes),
          mimeType: row.mime_type,
        },
        sha256: row.sha256,
        // Only content the scan passed (or a site that does not scan) is ever sampled.
        blobKey:
          isTextSample(row.name, row.mime_type) &&
          (row.scan_status === "clean" || (row.scan_status === "none" && !scanning))
            ? row.blob_ref
            : null,
      });
    } else if (a.kind === "workspace_file") {
      const row = files.get(a.path);
      if (!row || row.sha256 === null) return undefined;
      const name = baseName(a.path);
      out.push({
        kind: "file",
        meta: {
          kind: "file",
          name,
          category: categoryOf(name),
          sizeBytes: Number(row.size),
          mimeType: "",
        },
        sha256: row.sha256,
        blobKey: isTextSample(name, "") ? row.blob_key : null,
      });
    } else {
      const connector = connectors.get(a.connectorId);
      if (!connector) return undefined;
      out.push({
        kind: "object",
        meta: {
          kind: a.objectKind,
          name: a.name ?? lastSegment(a.ref),
          connectorName: connector.name,
        },
        connectorId: a.connectorId,
        ref: a.ref,
        objectKind: a.objectKind,
        describe: a.describe,
        sample: a.sample,
      });
    }
  }
  return out;
}

/**
 * The first 2 KB of a text file (CS-2), cut at a UTF-8 character boundary; undefined when the
 * object is missing or unreadable (the chip then rests on metadata).
 */
export async function readTextSample(
  objects: Pick<ObjectStore, "get">,
  key: string,
  signal?: AbortSignal,
): Promise<Sample | undefined> {
  const object = await objects.get(key, signal ? { signal } : {}).catch(() => null);
  if (!object) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of object.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      chunks.push(buf);
      size += buf.length;
      if (size >= SAMPLE_TEXT_BYTES) break;
    }
  } catch {
    return undefined;
  } finally {
    object.body.destroy();
  }
  const bytes = Buffer.concat(chunks).subarray(0, SAMPLE_TEXT_BYTES);
  // A UTF-8 safe cut: TextDecoder in non-fatal mode turns a cut character into U+FFFD; drop it.
  const text = new TextDecoder("utf-8").decode(bytes).replace(/�$/u, "");
  return text.trim() === "" ? undefined : { kind: "text", text };
}
