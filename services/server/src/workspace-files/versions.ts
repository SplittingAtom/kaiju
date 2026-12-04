import { TextDecoder } from "node:util";
import { sql, type KaijuTx } from "@kaiju/db";
import {
  FILE_EDIT_SUMMARY_MAX,
  FILE_VERSION_MAX_BYTES,
  FILE_VERSIONS_LIST_MAX,
  fileEditProposedPayloadSchema,
  type FileVersion,
  type FileVersionOrigin,
} from "@kaiju/protocol";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { blobState, type StoredEntry } from "../workspace-sync/store.js";

/**
 * Versions of workspace files (KOBE-877, html-iteration HI4/HI6; table KOBE-876). Only reviewed
 * changes are versioned: a member's save, a committed proposal and a restore, each recorded by
 * the save's manifest transaction under the workspace lock (`lockWorkspace`), so the collector
 * (which marks blobs `deleting` under the same lock, gc.ts) can never free content a version is
 * about to name. When the content a reviewed change replaces is not already the newest version
 * (the agent wrote the file directly since), it is recorded first as `before_review`. Text files
 * (UTF-8 without NUL) of at most {@link FILE_VERSION_MAX_BYTES}; anything else keeps no versions.
 */

/** What made the change a save records. */
export type VersionIntent =
  | { readonly origin: "member_save" | "restore" }
  | { readonly origin: "proposal_commit"; readonly proposal: CommittedProposal };

/** A `propose_file_edit` proposal the save commits, as the server recorded it. */
export interface CommittedProposal {
  readonly runId: string;
  readonly toolCallId: string;
  readonly summary: string;
  readonly path: string;
}

interface Content {
  readonly sha256: string;
  readonly blobKey: string;
  readonly size: number;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Text the editor could open: valid UTF-8, no NUL, at most the version limit. */
export function isVersionableText(bytes: Buffer): boolean {
  if (bytes.length > FILE_VERSION_MAX_BYTES || bytes.includes(0)) return false;
  try {
    utf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * The caller's own proposal `proposalId` made in their conversation `threadId` (not deleted), in
 * the active team; undefined otherwise (another member's, another conversation's, expired with
 * its run's events, or a project file's, which commits to the project instead).
 */
export async function findCommittedProposal(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  threadId: string,
  proposalId: string,
): Promise<CommittedProposal | undefined> {
  const res = await tx.execute<{ run_id: string; payload: unknown }>(sql`
    SELECT e.run_id, e.payload FROM threads t
      JOIN runs r ON r.team_id = t.team_id AND r.thread_id = t.id
      JOIN run_events e ON e.team_id = r.team_id AND e.run_id = r.id
     WHERE t.team_id = ${owner.teamId} AND t.id = ${threadId}
       AND t.owner_user_id = ${owner.userId} AND t.deleted_at IS NULL
       AND r.team_id = ${owner.teamId} AND r.thread_id = ${threadId}
       AND e.team_id = ${owner.teamId}
       AND e.type = 'file.edit_proposed' AND e.payload->>'proposal_id' = ${proposalId}
     ORDER BY e.created_at, e.seq
     LIMIT 1`);
  const row = res.rows[0];
  const parsed = fileEditProposedPayloadSchema.safeParse(row?.payload);
  if (!row || !parsed.success || parsed.data.project_id !== undefined) return undefined;
  return {
    runId: row.run_id,
    toolCallId: parsed.data.tool_call_id,
    summary: parsed.data.summary.slice(0, FILE_EDIT_SUMMARY_MAX),
    path: parsed.data.path,
  };
}

async function newest(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  path: string,
): Promise<{ version: number; sha256: string } | undefined> {
  const res = await tx.execute<{ version: number; sha256: string }>(sql`
    SELECT version, sha256 FROM workspace_file_versions
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId} AND path = ${path}
     ORDER BY version DESC LIMIT 1`);
  const row = res.rows[0];
  return row ? { version: Number(row.version), sha256: row.sha256 } : undefined;
}

async function insertVersion(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  path: string,
  version: number,
  content: Content,
  origin: FileVersionOrigin,
  proposal?: CommittedProposal,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO workspace_file_versions
      (team_id, user_id, path, version, sha256, blob_key, size, origin, run_id, tool_call_id, summary)
    VALUES (${owner.teamId}, ${owner.userId}, ${path}, ${version}, ${content.sha256},
            ${content.blobKey}, ${content.size}, ${origin}, ${proposal?.runId ?? null},
            ${proposal?.toolCallId ?? null}, ${proposal?.summary ?? null})`);
}

/**
 * Records the versions of a reviewed change, in the save's transaction and under the workspace
 * lock the caller already holds. `before` is the live row the change replaces (undefined for a
 * new file); `after` the content written, `bytes` its bytes. Answers `deleting` (and records
 * nothing) when either content's blob is being collected or already freed: the save must not go
 * ahead either.
 */
export async function recordFileVersions(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  path: string,
  change: {
    readonly before: StoredEntry | undefined;
    readonly after: Content;
    readonly bytes: Buffer;
    readonly intent: VersionIntent;
  },
): Promise<"recorded" | "not_versioned" | "deleting"> {
  if (!isVersionableText(change.bytes)) return "not_versioned";
  const latest = await newest(tx, owner, path);
  const before = change.before;
  const keepBefore =
    before !== undefined &&
    !before.deleted &&
    before.sha256 !== undefined &&
    before.blobKey !== null &&
    before.size <= FILE_VERSION_MAX_BYTES &&
    latest?.sha256 !== before.sha256;
  // Under the lock: the written content must still be held, neither marked nor already freed by a
  // collection that finished since the save's pre-check (the save records its blob first). The
  // replaced content is the live row's, which collection never frees; refuse it only if marked
  // (a project object has no blob row at all).
  if ((await blobState(tx, owner, change.after.sha256)) !== "held") return "deleting";
  if (keepBefore && (await blobState(tx, owner, before.sha256 ?? "")) === "deleting") {
    return "deleting";
  }
  let next = (latest?.version ?? 0) + 1;
  if (keepBefore && before.sha256 !== undefined && before.blobKey !== null) {
    const content = { sha256: before.sha256, blobKey: before.blobKey, size: before.size };
    await insertVersion(tx, owner, path, next, content, "before_review");
    next += 1;
  }
  const intent = change.intent;
  await insertVersion(
    tx,
    owner,
    path,
    next,
    change.after,
    intent.origin,
    intent.origin === "proposal_commit" ? intent.proposal : undefined,
  );
  return "recorded";
}

type VersionRow = {
  id: string;
  version: number;
  origin: FileVersionOrigin;
  created_at: Date | string;
  sha256: string;
  size: string | number;
  summary: string | null;
  run_id: string | null;
  thread_id: string | null;
};

const iso = (value: Date | string) =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** The caller's versions of `path`, newest first, with each one's size change. */
export async function listFileVersions(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  path: string,
): Promise<FileVersion[]> {
  const res = await tx.execute<VersionRow>(sql`
    SELECT v.id, v.version, v.origin, v.created_at, v.sha256, v.size, v.summary, v.run_id,
           r.thread_id
      FROM workspace_file_versions v
      LEFT JOIN runs r ON r.team_id = v.team_id AND r.id = v.run_id
     WHERE v.team_id = ${owner.teamId} AND v.user_id = ${owner.userId} AND v.path = ${path}
     ORDER BY v.version DESC
     LIMIT ${FILE_VERSIONS_LIST_MAX + 1}`);
  const rows = res.rows.map((r) => ({ ...r, size: Number(r.size) }));
  return rows.slice(0, FILE_VERSIONS_LIST_MAX).map((r, i) => {
    const previous = rows[i + 1];
    return {
      id: r.id,
      version: Number(r.version),
      origin: r.origin,
      created_at: iso(r.created_at),
      sha256: r.sha256,
      size_bytes: r.size,
      size_change: previous === undefined ? null : r.size - previous.size,
      summary: r.summary,
      thread_id: r.thread_id,
      run_id: r.run_id,
    };
  });
}

/** One of the caller's own versions. */
export interface StoredVersion {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
  readonly blobKey: string;
  readonly size: number;
}

export async function findFileVersion(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  id: string,
): Promise<StoredVersion | undefined> {
  const res = await tx.execute<{
    id: string;
    path: string;
    sha256: string;
    blob_key: string;
    size: string | number;
  }>(sql`
    SELECT id, path, sha256, blob_key, size FROM workspace_file_versions
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId} AND id = ${id}`);
  const row = res.rows[0];
  return row
    ? {
        id: row.id,
        path: row.path,
        sha256: row.sha256,
        blobKey: row.blob_key,
        size: Number(row.size),
      }
    : undefined;
}
