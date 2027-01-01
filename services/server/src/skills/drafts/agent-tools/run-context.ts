import { SKILL_DRAFT_AGENT_RESULT_MAX_BYTES } from "@kaiju/protocol";
import { getMembership, sql, withTeam, type KaijuDb } from "@kaiju/db";
import type { DraftContext } from "../service.js";

/**
 * Where an agent's draft tool call acts (KOBE-962): the connection's member, and the run and tool
 * call the gate already checked were leased here and allowed by the policy check.
 */
export interface AgentToolTarget {
  readonly teamId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
}

/** A tool's answer: the JSON the model gets, or an error (and, when audited, why). */
export type AgentToolOutcome =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /** Set when the refusal is a security event the caller audits. */
      readonly refusal?:
        "run_not_active" | "not_own_run" | "not_interactive" | "test_or_eval_thread";
    };

export const refused = (
  code: string,
  message: string,
  refusal?: Extract<AgentToolOutcome, { ok: false }>["refusal"],
): Extract<AgentToolOutcome, { ok: false }> => ({
  ok: false,
  code,
  message,
  ...(refusal ? { refusal } : {}),
});

/**
 * The member's draft context for this call, after the server's own checks (SB-D2): the run is this
 * member's message run on this thread and still active, the thread is neither a skill eval's nor a
 * Workbench test chat's (a draft under test never edits or tests itself), and the member is still in
 * the team. Their team role then decides which drafts they may edit (records.ts `canEdit`).
 *
 * `startsRun`: the call sends a test prompt. A scheduled run may not (KOBE-1212): the test would be a
 * run that no longer counts as scheduled. It reads and edits drafts as any run does.
 */
export async function agentDraftContext(
  db: KaijuDb,
  target: AgentToolTarget,
  options: { readonly startsRun?: boolean } = {},
): Promise<
  { readonly ok: true; readonly ctx: DraftContext } | Extract<AgentToolOutcome, { ok: false }>
> {
  const res = await withTeam(db, target.teamId, (tx) =>
    tx.execute<{
      status: string;
      kind: string;
      trigger: string;
      owner_user_id: string;
      skill_test: boolean;
      skill_eval: boolean;
    }>(sql`
      SELECT r.status, r.kind, r.trigger, t.owner_user_id, t.skill_test, t.skill_eval
        FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${target.teamId} AND r.id = ${target.runId}
         AND t.team_id = ${target.teamId} AND r.thread_id = ${target.threadId}`),
  );
  const row = res.rows[0];
  if (!row || (row.status !== "running" && row.status !== "waiting_approval"))
    return refused("not_allowed", "The run has ended, so nothing was done.", "run_not_active");
  if (row.owner_user_id !== target.userId || row.kind !== "message")
    return refused(
      "not_allowed",
      "Skill drafts work only in your own conversations.",
      "not_own_run",
    );
  if (options.startsRun && row.trigger !== "user")
    return refused(
      "not_allowed",
      "A scheduled run never sends a skill draft a test prompt.",
      "not_interactive",
    );
  if (row.skill_test || row.skill_eval)
    return refused(
      "not_allowed",
      "A skill test chat or eval never changes or tests skill drafts.",
      "test_or_eval_thread",
    );
  const role = await getMembership(db, target.teamId, target.userId);
  if (role === null) return refused("forbidden", "You are no longer a member of this team.");
  return { ok: true, ctx: { db, teamId: target.teamId, viewer: { userId: target.userId, role } } };
}

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * Keeps a result under {@link SKILL_DRAFT_AGENT_RESULT_MAX_BYTES} (the kaiju-tools reply line is
 * 64 KiB): file texts are left out, last first, and listed in `omitted` so the model can read them
 * on their own; anything still too large is replaced by a short note.
 */
export function fitResult(
  result: Record<string, unknown>,
  texts: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
  const kept = new Map(Object.entries(texts));
  const omitted: string[] = [];
  const build = () => ({
    ...result,
    ...(kept.size > 0 ? { contents: Object.fromEntries(kept) } : {}),
    ...(omitted.length > 0
      ? {
          omitted,
          omitted_note:
            "These files were left out to keep the answer small: read them with read_skill_draft and paths.",
        }
      : {}),
  });
  const paths = [...kept.keys()];
  while (size(build()) > SKILL_DRAFT_AGENT_RESULT_MAX_BYTES && paths.length > 0) {
    const path = paths.pop() as string;
    kept.delete(path);
    omitted.unshift(path);
  }
  const out = build();
  if (size(out) <= SKILL_DRAFT_AGENT_RESULT_MAX_BYTES) return out;
  return { note: "The answer was too large to return; ask for fewer files." };
}
