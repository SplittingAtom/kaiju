import { withTeam, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { SKILL_MD_PATH } from "./files.js";
import { agentTurnActive } from "./queued-edits.js";
import { bumpRevision, putFile, removeFile, type DraftRecord } from "./records.js";
import {
  ensureBaseline,
  listRevisions,
  readBlob,
  recordRevision,
  type RevisionRow,
} from "./revisions.js";
import {
  isFailure,
  lockedAt,
  renameTo,
  type DraftContext,
  type DraftFailure,
  type DraftOutcome,
} from "./service.js";

/**
 * Undo and restore (KOBE-961, skill builder SB-9): put back the files of a kept revision, as a new
 * member revision (`restored_from` names the one put back), under the caller's `If-Match`. Undo
 * goes back one step from what is shown: the revision before the newest one, or, when the newest
 * one is itself a restore, the revision before the one it put back, so repeated Undos walk back
 * through the history. Refused while an agent turn holds the draft (its result would be
 * overwritten by the queued-edit rule's order); the builder waits for the turn to end.
 */

export type RestoreOutcome = DraftOutcome<{ draft: DraftRecord; restoredFrom: number }>;

/** The revision Undo goes back to, or null. */
export function undoTarget(revisions: readonly RevisionRow[]): RevisionRow | null {
  const [head] = revisions;
  if (!head) return null;
  const shown = head.restoredFrom ?? head.rev;
  return revisions.find((r) => r.rev < shown) ?? null;
}

/** The change an Undo to `target` takes back: the oldest kept revision after it. */
function undone(target: RevisionRow, revisions: readonly RevisionRow[]): RevisionRow | undefined {
  return revisions.filter((r) => r.rev > target.rev).at(-1);
}

async function putBack(
  tx: KaijuTx,
  ctx: DraftContext,
  draft: DraftRecord,
  head: RevisionRow,
  target: RevisionRow,
  summary: string,
): Promise<DraftRecord> {
  const written = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  for (const path of head.files.keys())
    if (!target.files.has(path)) {
      await removeFile(tx, ctx.teamId, draft.id, path);
      deleted.push(path);
    }
  for (const [path, sha256] of target.files) {
    if (head.files.get(path) === sha256) continue;
    const blob = await readBlob(tx, ctx.teamId, draft.id, sha256);
    if (!blob) throw new Error(`draft ${draft.id}: revision content ${sha256} is missing`);
    await putFile(tx, ctx.teamId, draft.id, path, blob.bytes, ctx.viewer.userId);
    written.set(path, blob.bytes);
  }
  const name = await renameTo(tx, draft, written.get(SKILL_MD_PATH));
  const next = await bumpRevision(tx, draft, ctx.viewer.userId, name ? { name } : {});
  const author = { kind: "member", userId: ctx.viewer.userId } as const;
  await recordRevision(tx, next, author, summary, { written, deleted }, target.rev);
  return next;
}

type Pick = (revisions: readonly RevisionRow[]) => RevisionRow | DraftFailure;

function restore(
  ctx: DraftContext,
  id: string,
  rev: number,
  pick: Pick,
  summary: (target: RevisionRow, revisions: readonly RevisionRow[]) => string,
  undo: boolean,
): Promise<RestoreOutcome> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await lockedAt(tx, ctx, id, rev);
    if (isFailure(draft)) return { ok: false, ...draft };
    if (await agentTurnActive(tx, draft)) return { ok: false, error: "agent_turn" };
    await ensureBaseline(tx, draft);
    const revisions = await listRevisions(tx, ctx.teamId, id);
    const [head] = revisions;
    const target = pick(revisions);
    if ("error" in target) return { ok: false, ...target };
    if (!head) return { ok: false, error: "nothing_to_undo" };
    const next = await putBack(tx, ctx, draft, head, target, summary(target, revisions));
    await recordAudit(tx, {
      action: "skill.draft.restored",
      teamId: ctx.teamId,
      target: { draftId: id, draftRevision: next.rev, restoredFrom: target.rev, undo },
    });
    return { ok: true, draft: next, restoredFrom: target.rev };
  });
}

/** Undo: back to the revision before the one shown. */
export function undoDraft(ctx: DraftContext, id: string, rev: number): Promise<RestoreOutcome> {
  return restore(
    ctx,
    id,
    rev,
    (revisions) => undoTarget(revisions) ?? { error: "nothing_to_undo" },
    (target, revisions) => `Undid: ${undone(target, revisions)?.summary ?? "a change"}`,
    true,
  );
}

/** Restore: back to revision `to`, while it is kept. */
export function restoreDraft(
  ctx: DraftContext,
  id: string,
  rev: number,
  to: number,
): Promise<RestoreOutcome> {
  return restore(
    ctx,
    id,
    rev,
    (revisions) => revisions.find((r) => r.rev === to) ?? { error: "no_such_revision" },
    (target) => `Restored revision ${target.rev}`,
    false,
  );
}
