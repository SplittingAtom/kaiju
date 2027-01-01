import type { SkillImportOrigin } from "@kaiju/protocol";
import { withTeam, type KaijuDb, type KaijuTx, isUniqueViolation } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { parseSkillMd } from "../skill-md.js";
import { DRAFT_LIMITS, SKILL_MD_PATH, draftPathProblem, skeletonSkillMd } from "./files.js";
import {
  bumpRevision,
  changedBy,
  countOwnDrafts,
  deleteDraft,
  fileInfos,
  insertDraft,
  markAgentSave,
  putFile,
  removeFile,
  renameAllowed,
  visibleDraft,
  type DraftRecord,
  type DraftViewer,
} from "./records.js";
import {
  agentTurnActive,
  queueEdit,
  releaseEndedTurn,
  type ReplacedHeldEdit,
} from "./queued-edits.js";
import {
  ensureBaseline,
  notifyDraftChanged,
  recordRevision,
  sha256Hex,
  type RevisionAuthor,
} from "./revisions.js";
import type { SkillDraftStart } from "@kaiju/db";

/**
 * Draft operations (KOBE-320, SK11). Each change runs in one team transaction holding the draft's
 * row lock, checks the caller's revision (`If-Match`) against the draft's and refuses a stale one
 * with who changed it last, then writes and moves the draft to its next revision. Every content
 * change is recorded as a revision (KOBE-961, SB-9); while an agent turn holds the draft, a
 * member's file change is held and applied after the turn instead (SB-10, `queued-edits.ts`).
 */

export interface DraftContext {
  readonly db: KaijuDb;
  readonly teamId: string;
  readonly viewer: DraftViewer;
}

export type DraftFailure =
  | { readonly error: "not_found" }
  | { readonly error: "forbidden"; readonly message: string }
  | {
      readonly error: "stale_revision";
      readonly rev: number;
      readonly changedBy: { readonly id: string; readonly name: string };
    }
  | { readonly error: "invalid_path"; readonly message: string }
  /** Another draft its conversation saves into already has the name (KOBE-442). */
  | { readonly error: "name_taken"; readonly message: string }
  /** An agent turn holds the draft: a restore waits until it ends (KOBE-961, SB-10). */
  | { readonly error: "agent_turn" }
  /** No kept revision to go back to, or no such revision (KOBE-961). */
  | { readonly error: "nothing_to_undo" | "no_such_revision" }
  | { readonly error: "too_many_files" | "draft_limit" }
  | { readonly error: "draft_too_large" | "file_too_large"; readonly message: string };

export type DraftOutcome<T> = ({ readonly ok: true } & T) | ({ readonly ok: false } & DraftFailure);

const fail = (failure: DraftFailure): { ok: false } & DraftFailure => ({ ok: false, ...failure });

/**
 * Locks a draft the viewer may edit, first applying the edits a finished agent turn held (SB-10);
 * the failure otherwise.
 */
export async function lockedDraft(
  tx: KaijuTx,
  ctx: DraftContext,
  id: string,
): Promise<DraftRecord | null> {
  const draft = await visibleDraft(tx, ctx.teamId, id, ctx.viewer, true);
  return draft ? releaseEndedTurn(tx, draft, renameTo) : null;
}

/** {@link lockedDraft} and the caller's revision check; the failure otherwise. */
export async function lockedAt(
  tx: KaijuTx,
  ctx: DraftContext,
  id: string,
  rev: number,
): Promise<DraftRecord | DraftFailure> {
  const draft = await lockedDraft(tx, ctx, id);
  if (!draft) return { error: "not_found" };
  if (draft.rev !== rev)
    return {
      error: "stale_revision",
      rev: draft.rev,
      changedBy: await changedBy(tx, draft.updatedBy),
    };
  return draft;
}

export const isFailure = (value: DraftRecord | DraftFailure): value is DraftFailure =>
  "error" in value;

/** How a draft starts (KOBE-322, SK10): its provenance and first files. */
export interface DraftStartInput {
  readonly name: string;
  readonly startedFrom: SkillDraftStart;
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** A fork's parent: from the version actually copied, never from the request. */
  readonly parentRef?: Record<string, unknown>;
  /** A start from a conversation: a thread of this team. */
  readonly fromThreadId?: string;
  /** A governed import (KOBE-344): where the files came from, as the server fetched them. */
  readonly origin?: SkillImportOrigin;
  /** Made by the agent's `save_skill_draft` (KOBE-442), recorded in the audit event. */
  readonly via?: "tool";
  /** The tool call that made it, for the audit event (KOBE-442 review L3). */
  readonly toolCall?: ToolCallRef;
  /** More records written in the draft's own transaction (KOBE-1020: the copy's audit event). */
  readonly alsoRecord?: (tx: KaijuTx, draft: DraftRecord) => Promise<void>;
}

/** The first revision's summary, by how the draft started. */
const START_SUMMARIES: Readonly<Record<SkillDraftStart, string>> = {
  blank: "Created the draft",
  template: "Created the draft from a template",
  thread: "Started the draft from the conversation",
  fork: "Copied the draft from a saved skill",
  upload: "Created the draft from an upload",
  git: "Imported the draft from a git repository",
  backup: "Brought the draft back from a backup",
};

/** The agent's call behind a save (audit only). */
export interface ToolCallRef {
  readonly runId: string;
  readonly toolCallId: string;
}

/** Why the files can't start a draft (the draft's own limits and path rules), or null. */
export function startFilesProblem(files: ReadonlyMap<string, Uint8Array>): DraftFailure | null {
  if (files.size > DRAFT_LIMITS.maxFiles) return { error: "too_many_files" };
  let total = 0;
  const paths = [...files.keys()];
  for (const [path, bytes] of files) {
    const problem = draftPathProblem(path, paths);
    if (problem) return { error: "invalid_path", message: `${path}: ${problem}.` };
    if (path === SKILL_MD_PATH && bytes.length > DRAFT_LIMITS.maxSkillMdBytes)
      return {
        error: "file_too_large",
        message: `SKILL.md may be at most ${DRAFT_LIMITS.maxSkillMdBytes} bytes.`,
      };
    total += bytes.length;
  }
  if (total > DRAFT_LIMITS.maxDraftBytes)
    return {
      error: "draft_too_large",
      message: `A draft may hold at most ${DRAFT_LIMITS.maxDraftBytes} bytes in all.`,
    };
  return null;
}

const PARENT_KINDS = ["team", "personal", "catalog"] as const;

/** The parent's identity for the audit log: kind, skill and number (never an owner's id). */
function auditParent(ref: Readonly<Record<string, unknown>>) {
  const kind = PARENT_KINDS.find((k) => k === ref.kind);
  if (!kind || typeof ref.skillId !== "string" || typeof ref.semver !== "string") return {};
  return { parent: { kind, skillId: ref.skillId, semver: ref.semver } };
}

/** A new draft, private to its author, under the per-author cap (every start goes here). */
export async function createDraft(
  ctx: DraftContext,
  start: DraftStartInput,
): Promise<DraftOutcome<{ draft: DraftRecord }>> {
  const problem = startFilesProblem(start.files);
  if (problem) return fail(problem);
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    if (
      (await countOwnDrafts(tx, ctx.teamId, ctx.viewer.userId)) >= DRAFT_LIMITS.maxDraftsPerAuthor
    )
      return fail({ error: "draft_limit" });
    const draft = await insertDraft(
      tx,
      {
        teamId: ctx.teamId,
        ownerUserId: ctx.viewer.userId,
        name: start.name,
        startedFrom: start.startedFrom,
        parentRef: start.parentRef ?? null,
        fromThreadId: start.fromThreadId ?? null,
        origin: start.origin ? { ...start.origin } : null,
      },
      start.files,
    );
    const author: RevisionAuthor = start.toolCall
      ? { kind: "agent", userId: ctx.viewer.userId, runId: start.toolCall.runId }
      : { kind: "member", userId: ctx.viewer.userId };
    await recordRevision(tx, draft, author, START_SUMMARIES[draft.startedFrom], null);
    // The agent's save holds the draft for the rest of its turn (SB-10).
    if (start.toolCall)
      await markAgentSave(tx, ctx.teamId, draft.id, manifestOf(start.files), start.toolCall.runId);
    await recordAudit(tx, {
      action: "skill.draft.created",
      teamId: ctx.teamId,
      target: {
        draftId: draft.id,
        name: draft.name,
        startedFrom: draft.startedFrom,
        // What was copied (review N3): the fork's parent version, or the conversation.
        ...(draft.parentRef ? auditParent(draft.parentRef) : {}),
        ...(draft.fromThreadId ? { fromThreadId: draft.fromThreadId } : {}),
        ...(start.origin
          ? {
              origin: {
                kind: start.origin.kind,
                url: start.origin.url,
                ...(start.origin.commit ? { commit: start.origin.commit } : {}),
                ...(start.origin.path ? { path: start.origin.path } : {}),
                fetchedSha256: start.origin.fetchedSha256,
              },
            }
          : {}),
        ...(start.via ? { via: start.via } : {}),
        ...(start.toolCall ?? {}),
      },
    });
    await start.alsoRecord?.(tx, draft);
    return { ok: true, draft };
  });
}

/** A blank draft: a SKILL.md skeleton under `name`, private to its author. */
export function createBlankDraft(
  ctx: DraftContext,
  name: string,
): Promise<DraftOutcome<{ draft: DraftRecord }>> {
  const files = new Map([[SKILL_MD_PATH, new TextEncoder().encode(skeletonSkillMd(name))]]);
  return createDraft(ctx, { name, startedFrom: "blank", files });
}

/** Path → SHA-256 of each file. */
export const manifestOf = (files: ReadonlyMap<string, Uint8Array>): Map<string, string> =>
  new Map([...files].map(([path, bytes]) => [path, sha256Hex(bytes)]));

/**
 * The draft and its file list, if the viewer may see it. A finished agent turn's held edits are
 * applied first (SB-10), so the reader never sees them missing after the turn.
 */
export async function readDraft(ctx: DraftContext, id: string) {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const seen = await visibleDraft(tx, ctx.teamId, id, ctx.viewer);
    const draft = seen?.agentRunId ? await lockedDraft(tx, ctx, id) : seen;
    if (!draft) return null;
    const agentTurn = await agentTurnActive(tx, draft);
    return { draft, files: await fileInfos(tx, ctx.teamId, id), agentTurn };
  });
}

/**
 * How many bytes a write of `path` may send, judged before the body is read (review S3): the
 * draft must be one the viewer may edit, and the body at most the draft's room (5 MiB less its
 * other files) and SKILL.md's cap. The write itself checks again under the draft's lock.
 */
export async function writeRoom(
  ctx: DraftContext,
  id: string,
  path: string,
): Promise<DraftOutcome<{ room: number; skillMd: boolean }>> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await visibleDraft(tx, ctx.teamId, id, ctx.viewer);
    if (!draft) return fail({ error: "not_found" });
    const existing = (await fileInfos(tx, ctx.teamId, id)).find((f) => f.path === path);
    const room = DRAFT_LIMITS.maxDraftBytes - draft.sizeBytes + (existing?.size ?? 0);
    const skillMd = path === SKILL_MD_PATH;
    return {
      ok: true,
      room: skillMd ? Math.min(room, DRAFT_LIMITS.maxSkillMdBytes) : room,
      skillMd,
    };
  });
}

/** A member's file change: written or deleted at once, or held while an agent turn lasts. */
export type FileOutcome = DraftOutcome<{
  draft: DraftRecord;
  queued: boolean;
  /** A held edit of the same path this one replaced (KOBE-961 review L4). */
  replaced?: ReplacedHeldEdit | null;
}>;

/**
 * Writes one file at `rev`; a SKILL.md whose frontmatter parses renames the draft. While an agent
 * turn holds the draft the write is held instead (`queued`, no revision check: it is applied on
 * top when the turn ends, SB-10).
 */
export async function writeDraftFile(
  ctx: DraftContext,
  id: string,
  rev: number,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> {
  try {
    return await memberChange(ctx, id, rev, path, bytes);
  } catch (err) {
    if (!isSyncNameClash(err)) throw err;
    return fail({
      error: "name_taken",
      message: "Another draft saved from the same conversation has that name. Choose another.",
    });
  }
}

/** The unique save target per (author, conversation, name) refused a rename (KOBE-442 H1). */
export function isSyncNameClash(err: unknown): boolean {
  return isUniqueViolation(err, "skill_drafts_thread_sync_uq");
}

/** Deletes one file at `rev`, or holds the delete while an agent turn lasts (as a write). */
export function deleteDraftFile(
  ctx: DraftContext,
  id: string,
  rev: number,
  path: string,
): Promise<FileOutcome> {
  return memberChange(ctx, id, rev, path, null);
}

function memberChange(
  ctx: DraftContext,
  id: string,
  rev: number,
  path: string,
  bytes: Uint8Array | null,
): Promise<FileOutcome> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const locked = await lockedDraft(tx, ctx, id);
    if (!locked) return fail({ error: "not_found" });
    if (await agentTurnActive(tx, locked)) {
      const held = await queueEdit(tx, locked, path, bytes, ctx.viewer.userId);
      if ("error" in held) return fail(held);
      return { ok: true, draft: locked, queued: true, replaced: held.replaced };
    }
    if (locked.rev !== rev)
      return fail({
        error: "stale_revision",
        rev: locked.rev,
        changedBy: await changedBy(tx, locked.updatedBy),
      });
    const draft = locked;
    await ensureBaseline(tx, draft);
    const done =
      bytes === null
        ? await deleteNow(tx, ctx, draft, path)
        : await writeNow(tx, ctx, draft, path, bytes);
    return isFailure(done) ? fail(done) : { ok: true, draft: done, queued: false };
  });
}

async function writeNow(
  tx: KaijuTx,
  ctx: DraftContext,
  draft: DraftRecord,
  path: string,
  bytes: Uint8Array,
): Promise<DraftRecord | DraftFailure> {
  const files = await fileInfos(tx, ctx.teamId, draft.id);
  const problem = draftPathProblem(
    path,
    files.map((f) => f.path),
  );
  if (problem) return { error: "invalid_path", message: `${path}: ${problem}.` };
  const existing = files.find((f) => f.path === path);
  if (!existing && files.length >= DRAFT_LIMITS.maxFiles) return { error: "too_many_files" };
  if (path === SKILL_MD_PATH && bytes.length > DRAFT_LIMITS.maxSkillMdBytes)
    return {
      error: "file_too_large",
      message: `SKILL.md may be at most ${DRAFT_LIMITS.maxSkillMdBytes} bytes.`,
    };
  if (draft.sizeBytes - (existing?.size ?? 0) + bytes.length > DRAFT_LIMITS.maxDraftBytes)
    return {
      error: "draft_too_large",
      message: `A draft may hold at most ${DRAFT_LIMITS.maxDraftBytes} bytes in all.`,
    };
  await putFile(tx, ctx.teamId, draft.id, path, bytes, ctx.viewer.userId);
  const name = path === SKILL_MD_PATH ? nameOf(bytes) : undefined;
  const next = await bumpRevision(tx, draft, ctx.viewer.userId, name ? { name } : {});
  const change = { written: new Map([[path, bytes]]), deleted: [] };
  const summary = `${existing ? "Edited" : "Added"} ${path}`;
  await recordRevision(tx, next, { kind: "member", userId: ctx.viewer.userId }, summary, change);
  return next;
}

async function deleteNow(
  tx: KaijuTx,
  ctx: DraftContext,
  draft: DraftRecord,
  path: string,
): Promise<DraftRecord | DraftFailure> {
  if (!(await removeFile(tx, ctx.teamId, draft.id, path))) return { error: "not_found" };
  const next = await bumpRevision(tx, draft, ctx.viewer.userId);
  const change = { written: new Map<string, Uint8Array>(), deleted: [path] };
  await recordRevision(
    tx,
    next,
    { kind: "member", userId: ctx.viewer.userId },
    `Deleted ${path}`,
    change,
  );
  return next;
}

/** The frontmatter `name` of a SKILL.md, when it parses (the draft keeps its name otherwise). */
export function nameOf(bytes: Uint8Array): string | undefined {
  const parsed = parseSkillMd(bytes);
  return typeof parsed === "string" ? undefined : parsed.name;
}

/** The name a change of SKILL.md gives the draft, unless it would clash (KOBE-442 H1). */
export async function renameTo(
  tx: KaijuTx,
  draft: DraftRecord,
  skillMd: Uint8Array | undefined,
): Promise<string | undefined> {
  const name = skillMd ? nameOf(skillMd) : undefined;
  return name && (await renameAllowed(tx, draft, name)) ? name : undefined;
}

/** Shares the draft with the team's Builders and Team admins, or stops sharing: author only. */
export async function setDraftShared(
  ctx: DraftContext,
  id: string,
  rev: number,
  shared: boolean,
): Promise<DraftOutcome<{ draft: DraftRecord }>> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await lockedAt(tx, ctx, id, rev);
    if (isFailure(draft)) return fail(draft);
    if (draft.ownerUserId !== ctx.viewer.userId)
      return fail({ error: "forbidden", message: "Only the draft's author can change sharing." });
    if (draft.shared === shared) return { ok: true, draft };
    const next = await bumpRevision(tx, draft, ctx.viewer.userId, { shared });
    // Co-editors' open editors learn they lost (or gained) the draft (KOBE-961).
    await notifyDraftChanged(tx, id);
    await recordAudit(tx, {
      action: "skill.draft.shared",
      teamId: ctx.teamId,
      target: { draftId: id, shared },
    });
    return { ok: true, draft: next };
  });
}

/** Deletes the draft and its files: author only. Its saved versions stay. */
export async function removeDraft(
  ctx: DraftContext,
  id: string,
): Promise<DraftOutcome<Record<never, never>>> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await visibleDraft(tx, ctx.teamId, id, ctx.viewer, true);
    if (!draft) return fail({ error: "not_found" });
    if (draft.ownerUserId !== ctx.viewer.userId)
      return fail({ error: "forbidden", message: "Only the draft's author can delete it." });
    await deleteDraft(tx, ctx.teamId, id);
    await notifyDraftChanged(tx, id);
    await recordAudit(tx, {
      action: "skill.draft.deleted",
      teamId: ctx.teamId,
      target: { draftId: id },
    });
    return { ok: true };
  });
}
