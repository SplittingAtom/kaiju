import { isActiveRunStatus, type RunStatus } from "@kaiju/protocol";
import {
  and,
  asc,
  eq,
  skillDraftQueuedEdits,
  skillDrafts,
  sql,
  users,
  type KaijuTx,
} from "@kaiju/db";
import { logger } from "../../logger.js";
import { DRAFT_LIMITS, SKILL_MD_PATH, draftPathProblem } from "./files.js";
import {
  bumpRevision,
  fileInfos,
  putFile,
  removeFile,
  type DraftFileInfo,
  type DraftRecord,
} from "./records.js";
import {
  notifyDraftChanged,
  putBlob,
  readBlob,
  recordRevision,
  sweepBlobs,
  type FileChange,
} from "./revisions.js";

/**
 * Builder edits during an agent turn (KOBE-961, skill builder SB-10). While the run that last had
 * its agent change the draft (`skill_drafts.agent_run_id`) is active, a member's file write or
 * delete is saved but held in `skill_draft_queued_edits` (one per path: a later edit replaces it);
 * when the turn ends the held edits are applied on top, one member revision per author, and the
 * hold is released. The end is noticed by the run transition listener, and again by the next read
 * or write of the draft (a replica that died mid-turn, a lost listener). All functions run in the
 * caller's `withTeam` transaction holding the draft's row lock.
 */

/** Whether an agent turn holds the draft now. A purged run holds nothing. */
export async function agentTurnActive(tx: KaijuTx, draft: DraftRecord): Promise<boolean> {
  if (draft.agentRunId === null) return false;
  const res = await tx.execute<{ status: RunStatus }>(sql`
    SELECT status FROM runs WHERE team_id = ${draft.teamId} AND id = ${draft.agentRunId}`);
  const status = res.rows[0]?.status;
  return status !== undefined && isActiveRunStatus(status);
}

export interface QueuedEdit {
  readonly path: string;
  /** Null: the edit deletes the file. */
  readonly sha256: string | null;
  readonly authorUserId: string;
  readonly authorName: string | null;
  readonly queuedAt: Date;
}

export async function queuedEdits(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
): Promise<QueuedEdit[]> {
  return tx
    .select({
      path: skillDraftQueuedEdits.path,
      sha256: skillDraftQueuedEdits.sha256,
      authorUserId: skillDraftQueuedEdits.authorUserId,
      authorName: users.name,
      queuedAt: skillDraftQueuedEdits.queuedAt,
    })
    .from(skillDraftQueuedEdits)
    .leftJoin(users, eq(users.id, skillDraftQueuedEdits.authorUserId))
    .where(
      and(eq(skillDraftQueuedEdits.teamId, teamId), eq(skillDraftQueuedEdits.draftId, draftId)),
    )
    .orderBy(asc(skillDraftQueuedEdits.queuedAt), asc(skillDraftQueuedEdits.path));
}

/** Why the edit can't be held (the draft's limits, judged with the other held edits), or null. */
export type QueueProblem =
  | { readonly error: "invalid_path"; readonly message: string }
  | { readonly error: "not_found" | "too_many_files" }
  | { readonly error: "draft_too_large" | "file_too_large"; readonly message: string };

/** The files the draft would have with its held edits applied: path → size. */
async function filesWithQueue(tx: KaijuTx, draft: DraftRecord): Promise<Map<string, number>> {
  const sizes = new Map((await fileInfos(tx, draft.teamId, draft.id)).map((f) => [f.path, f.size]));
  for (const q of await queuedEdits(tx, draft.teamId, draft.id)) {
    if (q.sha256 === null) {
      sizes.delete(q.path);
      continue;
    }
    const blob = await readBlob(tx, draft.teamId, draft.id, q.sha256);
    sizes.set(q.path, blob?.bytes.length ?? 0);
  }
  return sizes;
}

/** Checks one edit against a file set (path → size) as the direct write would. */
export function editProblem(
  sizes: ReadonlyMap<string, number>,
  path: string,
  bytes: Uint8Array | null,
): QueueProblem | null {
  if (bytes === null) return sizes.has(path) ? null : { error: "not_found" };
  const problem = draftPathProblem(path, [...sizes.keys()]);
  if (problem) return { error: "invalid_path", message: `${path}: ${problem}.` };
  if (!sizes.has(path) && sizes.size >= DRAFT_LIMITS.maxFiles) return { error: "too_many_files" };
  if (path === SKILL_MD_PATH && bytes.length > DRAFT_LIMITS.maxSkillMdBytes)
    return {
      error: "file_too_large",
      message: `SKILL.md may be at most ${DRAFT_LIMITS.maxSkillMdBytes} bytes.`,
    };
  let total = bytes.length;
  for (const [p, size] of sizes) if (p !== path) total += size;
  if (total > DRAFT_LIMITS.maxDraftBytes)
    return {
      error: "draft_too_large",
      message: `A draft may hold at most ${DRAFT_LIMITS.maxDraftBytes} bytes in all.`,
    };
  return null;
}

/** A held edit a later one of the same path replaced (review L4): whose, and when it was held. */
export interface ReplacedHeldEdit {
  readonly authorUserId: string;
  readonly queuedAt: Date;
}

/**
 * Holds a member's write (`bytes`) or delete (null) of `path` until the agent's turn ends. A held
 * edit of the same path is replaced (one per path, SB-10); the answer names it, so the builder can
 * tell the member (above all when it was a co-editor's).
 */
export async function queueEdit(
  tx: KaijuTx,
  draft: DraftRecord,
  path: string,
  bytes: Uint8Array | null,
  authorUserId: string,
): Promise<QueueProblem | { readonly replaced: ReplacedHeldEdit | null }> {
  const problem = editProblem(await filesWithQueue(tx, draft), path, bytes);
  if (problem) return problem;
  const [earlier] = await tx
    .select({
      authorUserId: skillDraftQueuedEdits.authorUserId,
      queuedAt: skillDraftQueuedEdits.queuedAt,
    })
    .from(skillDraftQueuedEdits)
    .where(
      and(
        eq(skillDraftQueuedEdits.teamId, draft.teamId),
        eq(skillDraftQueuedEdits.draftId, draft.id),
        eq(skillDraftQueuedEdits.path, path),
      ),
    );
  const sha256 = bytes === null ? null : await putBlob(tx, draft.teamId, draft.id, bytes);
  await tx
    .insert(skillDraftQueuedEdits)
    .values({ teamId: draft.teamId, draftId: draft.id, path, sha256, authorUserId })
    .onConflictDoUpdate({
      target: [
        skillDraftQueuedEdits.teamId,
        skillDraftQueuedEdits.draftId,
        skillDraftQueuedEdits.path,
      ],
      set: { sha256, authorUserId, queuedAt: sql`now()` },
    });
  await sweepBlobs(tx, draft.teamId, draft.id);
  await notifyDraftChanged(tx, draft.id);
  return { replaced: earlier ?? null };
}

/** The held edits grouped by author, in the order each author first queued one. */
function byAuthor(edits: readonly QueuedEdit[]): QueuedEdit[][] {
  const groups = new Map<string, QueuedEdit[]>();
  for (const e of edits) groups.set(e.authorUserId, [...(groups.get(e.authorUserId) ?? []), e]);
  return [...groups.values()];
}

/** Applies one author's held edits that still fit; what was applied. */
async function applyGroup(
  tx: KaijuTx,
  draft: DraftRecord,
  group: readonly QueuedEdit[],
): Promise<FileChange & { readonly skipped: number }> {
  const sizes = new Map(
    (await fileInfos(tx, draft.teamId, draft.id)).map((f: DraftFileInfo) => [f.path, f.size]),
  );
  const written = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  let skipped = 0;
  for (const edit of group) {
    const blob = edit.sha256 ? await readBlob(tx, draft.teamId, draft.id, edit.sha256) : null;
    const bytes = edit.sha256 ? (blob?.bytes ?? null) : null;
    if ((edit.sha256 && !bytes) || editProblem(sizes, edit.path, bytes)) {
      skipped += 1;
      continue;
    }
    if (bytes) {
      await putFile(tx, draft.teamId, draft.id, edit.path, bytes, edit.authorUserId);
      written.set(edit.path, bytes);
      sizes.set(edit.path, bytes.length);
    } else {
      await removeFile(tx, draft.teamId, draft.id, edit.path);
      deleted.push(edit.path);
      sizes.delete(edit.path);
    }
  }
  return { written, deleted, skipped };
}

const heldSummary = (n: number) =>
  `Applied ${n} edit${n === 1 ? "" : "s"} made during the agent's turn`;

/**
 * Releases the draft once the turn that holds it has ended: its held edits applied on top (one
 * revision per author; an edit that no longer fits the draft's limits is dropped and logged),
 * then the hold cleared. Returns the draft as it is afterwards (unchanged while the turn lasts).
 */
export async function releaseEndedTurn(
  tx: KaijuTx,
  draft: DraftRecord,
  renameTo: (
    tx: KaijuTx,
    draft: DraftRecord,
    skillMd: Uint8Array | undefined,
  ) => Promise<string | undefined>,
): Promise<DraftRecord> {
  if (draft.agentRunId === null || (await agentTurnActive(tx, draft))) return draft;
  let current = draft;
  for (const group of byAuthor(await queuedEdits(tx, draft.teamId, draft.id))) {
    const applied = await applyGroup(tx, current, group);
    if (applied.skipped > 0)
      logger.warn(
        { draftId: draft.id, skipped: applied.skipped },
        "skill drafts: held edits dropped, they no longer fit the draft",
      );
    const n = applied.written.size + applied.deleted.length;
    if (n === 0) continue;
    const name = await renameTo(tx, current, applied.written.get(SKILL_MD_PATH));
    const author = group[0]?.authorUserId ?? draft.updatedBy;
    current = await bumpRevision(tx, current, author, name ? { name } : {});
    await recordRevision(tx, current, { kind: "member", userId: author }, heldSummary(n), applied);
  }
  await tx
    .delete(skillDraftQueuedEdits)
    .where(
      and(
        eq(skillDraftQueuedEdits.teamId, draft.teamId),
        eq(skillDraftQueuedEdits.draftId, draft.id),
      ),
    );
  await tx
    .update(skillDrafts)
    .set({ agentRunId: null })
    .where(and(eq(skillDrafts.teamId, draft.teamId), eq(skillDrafts.id, draft.id)));
  await sweepBlobs(tx, draft.teamId, draft.id);
  await notifyDraftChanged(tx, draft.id);
  return { ...current, agentRunId: null };
}

/** Marks `runId`'s agent turn as holding the draft (its edits from now on wait for its end). */
export async function holdForTurn(tx: KaijuTx, draft: DraftRecord, runId: string): Promise<void> {
  await tx
    .update(skillDrafts)
    .set({ agentRunId: runId })
    .where(and(eq(skillDrafts.teamId, draft.teamId), eq(skillDrafts.id, draft.id)));
}
