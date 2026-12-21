import type { AgentDraftChangeNote, SkillDraftChangeNote } from "@kaiju/protocol";
import type { KaijuDb } from "@kaiju/db";
import {
  markAgentDraftsTold,
  untoldAgentDraftChanges,
} from "../../agents/drafts/agent-tools/told.js";
import { markDraftsTold, untoldDraftChanges } from "../../skills/drafts/agent-tools/changes.js";
import type { DeliveryEnv } from "./env.js";

/**
 * The run start's notes of members' draft changes (skill drafts, KOBE-962; agent drafts,
 * KOBE-1045): read when the start goes out, marked told only once the sandbox accepts it. A failed
 * read means no note (the drafts stay untold).
 */

/** A draft (skill or agent) and the revision the agent in conversation `thread_id` is told about. */
export interface DraftTold {
  readonly kind: "skill" | "agent";
  readonly draft_id: string;
  readonly thread_id: string;
  readonly rev: number;
}

/** `run.start.skill_draft_changes`. */
export async function runSkillDraftChanges(
  env: DeliveryEnv,
  threadId: string,
): Promise<SkillDraftChangeNote[]> {
  try {
    const { teamId, userId } = env.host.target;
    return [...(await untoldDraftChanges(env.ctx.db, { teamId, userId }, threadId)).notes];
  } catch (err) {
    env.host.log.warn({ err }, "run.start.skill_draft_changes could not be read; sent without it");
    return [];
  }
}

/** `run.start.agent_draft_changes`. */
export async function runAgentDraftChanges(
  env: DeliveryEnv,
  threadId: string,
): Promise<AgentDraftChangeNote[]> {
  try {
    const { teamId, userId } = env.host.target;
    return await untoldAgentDraftChanges(env.ctx.db, { teamId, userId }, threadId);
  } catch (err) {
    env.host.log.warn({ err }, "run.start.agent_draft_changes could not be read; sent without it");
    return [];
  }
}

/** The start that carried `drafts` (one conversation's) was accepted: its agent was told. */
export async function markCarriedDraftsTold(
  db: KaijuDb,
  teamId: string,
  drafts: readonly DraftTold[],
): Promise<void> {
  const threadId = drafts[0]?.thread_id;
  if (threadId === undefined) return;
  const of = (kind: DraftTold["kind"]) =>
    drafts.filter((d) => d.kind === kind).map((d) => ({ draft_id: d.draft_id, rev: d.rev }));
  await markDraftsTold(db, teamId, threadId, of("skill"));
  await markAgentDraftsTold(
    db,
    teamId,
    threadId,
    of("agent").map((d) => ({ agent_id: d.draft_id, rev: d.rev })),
  );
}
