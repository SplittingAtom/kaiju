import type { RunSkillDraftEvalInput } from "@kaiju/protocol";
import { EVAL_CASES_PATH, EVAL_MAX_CASES } from "@kaiju/protocol";
import { caseIdsOf, suggestTriggerCases } from "@kaiju/protocol/skill-evals";
import { withTeam } from "@kaiju/db";
import type { BlobStore } from "../../../retention/blobs.js";
import { hitRateLimit } from "../../../rate-limit.js";
import { estimateSkillEval } from "../../evals/start.js";
import { parseSkillMd } from "../../skill-md.js";
import { DRAFT_PREVIEW_RATE, SKILL_MD_PATH } from "../files.js";
import { readFile, visibleDraft } from "../records.js";
import type { DraftContext } from "../service.js";
import { refused, type AgentToolOutcome } from "./run-context.js";

const NOT_FOUND = "No draft with that id that you may edit.";

const preview = (ctx: DraftContext) =>
  hitRateLimit(ctx.db, `skill-draft-agent-preview:${ctx.viewer.userId}`, DRAFT_PREVIEW_RATE);

/**
 * `run_skill_draft_eval` (KOBE-962, SB-14): the eval's cost estimate for the draft's current
 * revision, and nothing else. The agent never starts an eval: the member does, with Run on the
 * chat's card (which shows the server's estimate again) or in the Workbench's Eval tab, so no eval
 * money is spent without their click.
 */
export async function estimateForAgent(
  ctx: DraftContext,
  blobs: BlobStore | undefined,
  input: RunSkillDraftEvalInput,
): Promise<AgentToolOutcome> {
  if (!blobs) return refused("unavailable", "Skill evals are not available on this server.");
  if (!(await preview(ctx))) return refused("rate_limited", "Too many requests; wait a minute.");
  const mode = input.mode ?? "full";
  const who = { teamId: ctx.teamId, userId: ctx.viewer.userId, role: ctx.viewer.role };
  const out = await estimateSkillEval(
    { db: ctx.db, blobs },
    who,
    { kind: "draft", draftId: input.draft_id },
    mode,
  );
  if (!out.ok) {
    const { status, code, message, issues } = out.refusal;
    if (status === 404) return refused("not_found", NOT_FOUND);
    // Counted, never quoted: issue texts name paths from the draft (untrusted, review L2).
    const detail = issues?.length
      ? ` evals/cases.yaml has ${issues.length} problem${issues.length === 1 ? "" : "s"}: read it with read_skill_draft.`
      : "";
    return refused(
      code === "invalid_suite" ? "invalid_skill" : "not_allowed",
      `${message}${detail}`,
    );
  }
  const { estimate, runModel, blocked } = out.value;
  return {
    ok: true,
    result: {
      status: "awaiting_member",
      draft_id: input.draft_id,
      rev: out.value.rev,
      mode,
      estimate: {
        executions: estimate.executions,
        cost_usd: estimate.costUsd,
        minutes: estimate.minutes,
        basis: estimate.basis,
      },
      model: runModel.used,
      ...(blocked ? { blocked: blocked.message } : {}),
      next: blocked
        ? "The eval can't start now (see blocked); tell the member why."
        : "Nothing has run. Show the member the estimate and ask them to click Run on the card below this call (or Run in the Workbench's Eval tab); you can't start it. Afterwards read_skill_draft shows the result as latest_eval.",
    },
  };
}

/**
 * `suggest_cases` (KOBE-962): the Eval tab's Suggest cases (KOBE-328) for the draft's current
 * description: positive trigger cases from its "Use when …" requests and always negative ones,
 * with ids not yet used in `evals/cases.yaml`. Writes nothing: the agent adds the ones it keeps
 * with `edit_skill_draft`.
 */
export async function suggestForAgent(
  ctx: DraftContext,
  draftId: string,
): Promise<AgentToolOutcome> {
  if (!(await preview(ctx))) return refused("rate_limited", "Too many requests; wait a minute.");
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await visibleDraft(tx, ctx.teamId, draftId, ctx.viewer);
    if (!draft) return refused("not_found", NOT_FOUND);
    const md = await readFile(tx, ctx.teamId, draftId, SKILL_MD_PATH);
    const parsed = md ? parseSkillMd(md.bytes) : "The draft has no SKILL.md.";
    if (typeof parsed === "string") return refused("invalid_skill", parsed);
    const cases = await readFile(tx, ctx.teamId, draftId, EVAL_CASES_PATH);
    const taken = caseIdsOf(cases ? new TextDecoder().decode(cases.bytes) : undefined);
    const suggested = suggestTriggerCases({
      name: parsed.name,
      description: parsed.description,
      taken,
    });
    return {
      ok: true,
      result: {
        draft_id: draftId,
        rev: draft.rev,
        existing_case_ids: taken,
        max_cases: EVAL_MAX_CASES,
        suggested: suggested.map((c) => ({
          id: c.id,
          prompt: c.prompt,
          expect: { triggers: c.triggers },
        })),
        next: `Nothing was written. Improve these with the member (real requests they would type, checks like contains or a judge rubric), keep at least one triggers: false case, then add them to ${EVAL_CASES_PATH} with edit_skill_draft (at most ${EVAL_MAX_CASES} cases).`,
      },
    };
  });
}
