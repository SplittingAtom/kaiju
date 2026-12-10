import { withTeam, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { DRAFT_LIMITS, SKILL_MD_PATH, draftPathProblem } from "./files.js";
import { mergeAgentSave } from "./merge.js";
import { agentTurnActive } from "./queued-edits.js";
import {
  agentFilesOf,
  bumpRevision,
  fileInfos,
  markAgentSave,
  markSynced,
  putFile,
  removeFile,
  type DraftRecord,
} from "./records.js";
import {
  ensureBaseline,
  headRevision,
  recordRevision,
  recordTurnRevision,
  type RevisionAuthor,
} from "./revisions.js";
import {
  lockedDraft,
  manifestOf,
  renameTo,
  startFilesProblem,
  type DraftContext,
  type DraftFailure,
  type DraftOutcome,
  type ToolCallRef,
} from "./service.js";

/**
 * Save to Workbench into an existing draft (KOBE-322) and the agent's `save_skill_draft`
 * (KOBE-442), on the draft as the one source of truth (KOBE-961, SB-8). The member's own save
 * replaces the files. The agent's save is merged per file against what its previous save pushed
 * (`merge.ts`): a member's edit since stays, so a manual edit or sharing never sends the agent to
 * a second draft any more. Either way the change is one revision (Undo puts back the one before).
 */
export interface ReplaceSource {
  readonly fromThreadId?: string;
  readonly via?: "tool";
  readonly toolCall?: ToolCallRef;
}

export interface ReplaceResult {
  readonly draft: DraftRecord;
  /** Files both the agent and a member changed, where the member's content stayed (agent only). */
  readonly kept: readonly string[];
}

/** What the change writes and deletes, from the merge (agent) or the whole new set (member). */
async function plan(
  tx: KaijuTx,
  draft: DraftRecord,
  files: ReadonlyMap<string, Uint8Array>,
  agent: boolean,
) {
  const theirs = manifestOf(files);
  if (!agent) {
    const current = (await fileInfos(tx, draft.teamId, draft.id)).map((f) => f.path);
    return { take: [...files.keys()], drop: current.filter((p) => !files.has(p)), kept: [] };
  }
  const head = await headRevision(tx, draft.teamId, draft.id);
  const base = await agentFilesOf(tx, draft.teamId, draft.id);
  // A draft the agent saved before this rule: unchanged since that save, its files are the base.
  const known = base ?? (draft.syncedRev === draft.rev && head ? head.files : null);
  return mergeAgentSave(known, head?.files ?? new Map(), theirs);
}

const agentSummary = (changed: number, kept: readonly string[]) =>
  `Saved from the conversation: ${changed} file${changed === 1 ? "" : "s"} changed` +
  (kept.length > 0 ? `; kept your changes to ${kept.join(", ")}` : "");

/**
 * The draft as the change would leave it, checked against the draft's own limits (review M1): a
 * merge keeps member files next to the agent's, so the union can pass 200 files or 5 MiB, or put
 * a file where the other side has a folder of that name. The failure, or null.
 */
async function mergedProblem(
  tx: KaijuTx,
  draft: DraftRecord,
  files: ReadonlyMap<string, Uint8Array>,
  take: readonly string[],
  drop: readonly string[],
): Promise<DraftFailure | null> {
  const sizes = new Map((await fileInfos(tx, draft.teamId, draft.id)).map((f) => [f.path, f.size]));
  for (const path of drop) sizes.delete(path);
  for (const path of take) sizes.set(path, (files.get(path) as Uint8Array).length);
  if (sizes.size > DRAFT_LIMITS.maxFiles) return { error: "too_many_files" };
  const paths = [...sizes.keys()];
  for (const path of paths) {
    const problem = draftPathProblem(path, paths);
    if (problem) return { error: "invalid_path", message: `${path}: ${problem}.` };
  }
  if ((sizes.get(SKILL_MD_PATH) ?? 0) > DRAFT_LIMITS.maxSkillMdBytes)
    return {
      error: "file_too_large",
      message: `SKILL.md may be at most ${DRAFT_LIMITS.maxSkillMdBytes} bytes.`,
    };
  let total = 0;
  for (const size of sizes.values()) total += size;
  if (total > DRAFT_LIMITS.maxDraftBytes)
    return {
      error: "draft_too_large",
      message: `A draft may hold at most ${DRAFT_LIMITS.maxDraftBytes} bytes in all.`,
    };
  return null;
}

async function applyReplace(
  tx: KaijuTx,
  ctx: DraftContext,
  draft: DraftRecord,
  files: ReadonlyMap<string, Uint8Array>,
  source: ReplaceSource,
): Promise<ReplaceResult | DraftFailure> {
  const agent = source.via === "tool";
  await ensureBaseline(tx, draft);
  const { take, drop, kept } = await plan(tx, draft, files, agent);
  const problem = await mergedProblem(tx, draft, files, take, drop);
  if (problem) return problem;
  for (const path of drop) await removeFile(tx, ctx.teamId, draft.id, path);
  const written = new Map<string, Uint8Array>();
  for (const path of take) {
    const bytes = files.get(path) as Uint8Array;
    await putFile(tx, ctx.teamId, draft.id, path, bytes, ctx.viewer.userId);
    written.set(path, bytes);
  }
  const name = await renameTo(tx, draft, written.get(SKILL_MD_PATH));
  const next = await bumpRevision(tx, draft, ctx.viewer.userId, name ? { name } : {});
  const author: RevisionAuthor =
    agent && source.toolCall
      ? { kind: "agent", userId: ctx.viewer.userId, runId: source.toolCall.runId }
      : { kind: "member", userId: ctx.viewer.userId };
  const summary = agent
    ? agentSummary(take.length + drop.length, kept)
    : "Saved from the workspace folder";
  const change = { written, deleted: drop };
  // One revision per agent turn (KOBE-962): a later save in the same run replaces its revision.
  if (author.kind === "agent" && author.runId !== undefined)
    await recordTurnRevision(
      tx,
      next,
      { ...author, kind: "agent", runId: author.runId },
      summary,
      change,
    );
  else await recordRevision(tx, next, author, summary, change);
  if (agent)
    await markAgentSave(
      tx,
      ctx.teamId,
      draft.id,
      manifestOf(files),
      source.toolCall?.runId ?? null,
    );
  else await markSynced(tx, ctx.teamId, draft.id);
  return { draft: { ...next, syncedRev: next.rev }, kept };
}

/**
 * Replaces (member) or merges (agent) the author's draft with `files`: one new revision,
 * `skill.draft.updated`. Author only; the draft's own limits are checked on `files` first. An
 * agent's save marks its run as holding the draft for the rest of the turn (SB-10).
 */
export async function replaceDraftFiles(
  ctx: DraftContext,
  id: string,
  files: ReadonlyMap<string, Uint8Array>,
  source: ReplaceSource = {},
): Promise<DraftOutcome<ReplaceResult>> {
  const problem = startFilesProblem(files);
  if (problem) return { ok: false, ...problem };
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await lockedDraft(tx, ctx, id);
    if (!draft) return { ok: false, error: "not_found" };
    if (draft.ownerUserId !== ctx.viewer.userId)
      return {
        ok: false,
        error: "forbidden",
        message: "Only the draft's author can sync into it.",
      };
    // A member's whole-folder save while an agent turn holds the draft (review L2): refused, not
    // held. Held edits land on top of the turn file by file; a held replace would delete the
    // agent's new files of the turn, the overwrite SB-10 exists to prevent.
    if (source.via !== "tool" && (await agentTurnActive(tx, draft)))
      return { ok: false, error: "agent_turn" };
    const result = await applyReplace(tx, ctx, draft, files, source);
    if ("error" in result) return { ok: false, ...result };
    await recordAudit(tx, {
      action: "skill.draft.updated",
      teamId: ctx.teamId,
      target: {
        draftId: id,
        ...(source.fromThreadId ? { fromThreadId: source.fromThreadId } : {}),
        ...(source.via ? { via: source.via } : {}),
        ...(source.toolCall ?? {}),
      },
    });
    return { ok: true, ...result };
  });
}
