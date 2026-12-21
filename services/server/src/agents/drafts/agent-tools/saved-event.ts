import {
  agentDraftSavedPayloadSchema,
  type AgentDraftSavedPayload,
  type EditAgentDraftInput,
} from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import { appendRunEventsInTx, withAppendTx } from "../../../event-stream/append.js";
import { logger } from "../../../logger.js";
import { findThread } from "../../../threads/repository.js";
import { viewerProjectIds } from "../../../threads/references.js";
import type { AgentToolContext, AgentToolOutcome } from "./authorize.js";

/**
 * The server's own record of an `edit_agent_draft` that saved a draft or returned a proposal
 * (KOBE-1035, spec 5.4, 5.10): an `agent.draft_saved` event on the run. The web's Agent draft
 * card and the builder tab that opens on the first save read it (never the tool result the
 * sandbox relays, as `skill.draft_saved`, KOBE-442 review L4). Kept clear of the run's event cap;
 * the draft is saved either way.
 */
export function savedPayload(
  toolCallId: string,
  input: EditAgentDraftInput,
  out: AgentToolOutcome,
): AgentDraftSavedPayload | null {
  if (!out.ok) return null;
  const r = out.result;
  if (r["status"] === "proposal") {
    const proposal = r["proposal"] as AgentDraftSavedPayload["proposal"];
    const name = proposal?.frontmatter["name"];
    return parse({
      tool_call_id: toolCallId,
      name: typeof name === "string" ? name : input.changes.name,
      status: "proposal",
      proposal,
    });
  }
  if (r["applied"] !== true || typeof r["agent_id"] !== "string") return null;
  const draft = r["draft"] as { frontmatter?: Record<string, unknown> } | undefined;
  const name = draft?.frontmatter?.["name"];
  return parse({
    tool_call_id: toolCallId,
    agent_id: r["agent_id"],
    name: typeof name === "string" ? name : (input.changes.name ?? "Agent draft"),
    status: r["created"] === true ? "created" : "updated",
  });
}

function parse(value: unknown): AgentDraftSavedPayload | null {
  const ok = agentDraftSavedPayloadSchema.safeParse(value);
  return ok.success ? ok.data : null;
}

export async function recordAgentDraftSaved(
  db: KaijuDb,
  runMaxEvents: number,
  ctx: Pick<AgentToolContext, "teamId" | "runId">,
  payload: AgentDraftSavedPayload,
): Promise<void> {
  try {
    await withAppendTx(db, ctx.teamId, async (tx) => {
      const run = await tx.execute<{ last_seq: number }>(sql`
        SELECT last_seq FROM runs WHERE team_id = ${ctx.teamId} AND id = ${ctx.runId}`);
      if ((run.rows[0]?.last_seq ?? runMaxEvents) + 2 > runMaxEvents) return;
      await appendRunEventsInTx(tx, ctx.teamId, ctx.runId, [
        { type: "agent.draft_saved", payload },
      ]);
    });
  } catch (err) {
    logger.warn({ err, run_id: ctx.runId }, "agent.draft_saved event not recorded");
  }
}

/** The most records one answer lists (a conversation rarely has more than a few). */
export const AGENT_SAVES_MAX = 200;

/**
 * The `agent.draft_saved` records of one conversation, oldest first: only for a conversation of
 * this team the caller can read; null otherwise. A proposal's definition is what the tool call
 * in the conversation already shows its readers; only the run's member gets Save draft (web).
 */
export async function recordedAgentDraftSaves(
  db: KaijuDb,
  teamId: string,
  viewerId: string,
  threadId: string,
): Promise<AgentDraftSavedPayload[] | null> {
  return withTeam(db, teamId, async (tx) => {
    const viewer = {
      teamId,
      userId: viewerId,
      projectIds: await viewerProjectIds(tx, teamId, viewerId),
    };
    if (!(await findThread(tx, viewer, threadId))) return null;
    const res = await tx.execute<{ payload: unknown }>(sql`
      SELECT e.payload FROM run_events e
        JOIN runs r ON r.team_id = e.team_id AND r.id = e.run_id
       WHERE e.team_id = ${teamId} AND r.thread_id = ${threadId}
         AND e.type = 'agent.draft_saved'
       ORDER BY r.created_at DESC, r.id DESC, e.seq DESC
       LIMIT ${AGENT_SAVES_MAX}`);
    return res.rows.reverse().flatMap(({ payload }) => {
      const saved = parse(payload);
      return saved ? [saved] : [];
    });
  });
}
