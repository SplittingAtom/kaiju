import type { z } from "zod";
import type { readSkillDraftInputSchema } from "@kaiju/protocol";
import { withTeam, type KaijuTx } from "@kaiju/db";
import { listEvalRuns } from "../../evals/views.js";
import { SKILL_MD_PATH } from "../files.js";
import { agentTurnActive, queuedEdits } from "../queued-edits.js";
import { fileInfos, readFile, type DraftRecord } from "../records.js";
import { lockedDraft, type DraftContext } from "../service.js";
import { conversationDrafts, markToldInTx, memberChangesSince } from "./changes.js";
import { fitResult, refused, type AgentToolOutcome, type AgentToolTarget } from "./run-context.js";

type ReadInput = z.infer<typeof readSkillDraftInputSchema>;

const NOT_FOUND =
  "No draft with that id that you may edit. Call read_skill_draft without draft_id to list this conversation's drafts.";

/** The draft as `read_skill_draft` lists it. */
export const draftSummary = (d: DraftRecord) => ({
  draft_id: d.id,
  name: d.name,
  rev: d.rev,
  file_count: d.fileCount,
  size_bytes: d.sizeBytes,
  shared: d.shared,
  updated_at: d.updatedAt.toISOString(),
});

/** The newest eval of the draft, short: what failed is what the agent improves (SB-13). */
async function latestEval(tx: KaijuTx, ctx: DraftContext, draftId: string) {
  const [run] = await listEvalRuns(
    tx,
    { teamId: ctx.teamId, userId: ctx.viewer.userId, role: ctx.viewer.role },
    { kind: "draft", id: draftId },
    1,
  );
  if (!run) return undefined;
  const card = run.scorecard;
  return {
    eval_run_id: run.id,
    status: run.status,
    mode: run.mode,
    started_at: run.startedAt,
    progress: run.progress,
    ...(run.failure ? { failure: run.failure } : {}),
    ...(card
      ? {
          pass_rate: card.passRate,
          baseline_pass_rate: card.baselinePassRate,
          lift: card.lift,
          trigger_precision: card.triggerPrecision,
          trigger_recall: card.triggerRecall,
          cases: card.details.map((d) => ({
            case_id: d.caseId,
            status: d.with.status,
            triggered: d.with.triggered,
            expects_trigger: d.expectsTrigger,
            failed_checks: d.with.checks.filter((c) => !c.passed).map((c) => c.check),
          })),
        }
      : {}),
  };
}

/** The text of `paths` (default: every text file, SKILL.md first), and the binary ones' names. */
async function texts(
  tx: KaijuTx,
  draft: DraftRecord,
  paths: readonly string[] | undefined,
): Promise<{ texts: Record<string, string>; missing: string[]; binary: string[] }> {
  const infos = await fileInfos(tx, draft.teamId, draft.id);
  const known = new Map(infos.map((f) => [f.path, f]));
  const wanted =
    paths ??
    infos
      .filter((f) => f.kind === "text")
      .map((f) => f.path)
      .sort((a, b) => (a === SKILL_MD_PATH ? -1 : b === SKILL_MD_PATH ? 1 : a < b ? -1 : 1));
  const out: Record<string, string> = {};
  const missing: string[] = [];
  const binary: string[] = [];
  for (const path of wanted) {
    const info = known.get(path);
    if (!info) missing.push(path);
    else if (info.kind === "binary") binary.push(path);
    else {
      const file = await readFile(tx, draft.teamId, draft.id, path);
      if (file) out[path] = new TextDecoder().decode(file.bytes);
    }
  }
  return { texts: out, missing, binary };
}

/**
 * `read_skill_draft`: without an id, the drafts of this conversation; with one, the draft at its
 * revision: files, the text asked for, members' edits held for the turn's end, what members
 * changed since the agent last saw it (SB-10) and the newest eval. Reading marks it seen.
 */
export async function readForAgent(
  ctx: DraftContext,
  t: AgentToolTarget,
  input: ReadInput,
): Promise<AgentToolOutcome> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    if (input.draft_id === undefined) {
      const drafts = await conversationDrafts(tx, ctx.teamId, ctx.viewer, t.threadId);
      return {
        ok: true,
        result: {
          drafts: drafts.map(draftSummary),
          note:
            drafts.length === 0
              ? "This conversation has no skill draft yet: start one with edit_skill_draft (no draft_id, a SKILL.md create change)."
              : "Read one with read_skill_draft and its draft_id.",
        },
      };
    }
    const draft = await lockedDraft(tx, ctx, input.draft_id);
    if (!draft) return refused("not_found", NOT_FOUND);
    const files = await fileInfos(tx, ctx.teamId, draft.id);
    const read = await texts(tx, draft, input.paths);
    const held = (await queuedEdits(tx, ctx.teamId, draft.id)).map((q) => ({
      path: q.path,
      change: q.sha256 === null ? "delete" : "write",
      by: q.authorName ?? "a member",
    }));
    const changes = await memberChangesSince(tx, draft, t.threadId);
    const evalRun = await latestEval(tx, ctx, draft.id);
    const busy = draft.agentRunId !== null && draft.agentRunId !== t.runId;
    await markToldInTx(tx, ctx.teamId, draft.id, t.threadId, draft.rev);
    const result = {
      ...draftSummary(draft),
      files: files.map((f) => ({ path: f.path, size: f.size, kind: f.kind })),
      ...(read.missing.length > 0 ? { missing: read.missing } : {}),
      ...(read.binary.length > 0 ? { binary: read.binary } : {}),
      ...(held.length > 0
        ? {
            held_edits: held,
            held_note:
              "Members' edits made during your turn: they are applied on top when your turn ends.",
          }
        : {}),
      ...(changes
        ? {
            member_changes: {
              changes: changes.changes,
              more: changes.more,
              summaries: changes.summaries,
            },
          }
        : {}),
      ...(busy && (await agentTurnActive(tx, draft))
        ? { agent_turn: "Another conversation's agent is changing this draft now." }
        : {}),
      ...(evalRun ? { latest_eval: evalRun } : {}),
    };
    return { ok: true, result: fitResult(result, read.texts) };
  });
}
