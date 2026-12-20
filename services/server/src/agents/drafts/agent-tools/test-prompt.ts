import type { ActorContext, SubmitMessageCommand, TestAgentDraftInput } from "@kaiju/protocol";
import { AGENT_DRAFT_TEST_WAIT_MS, isTerminalRunStatus, type RunStatus } from "@kaiju/protocol";
import { sql, withTeam } from "@kaiju/db";
import { teamRoleAllows } from "../../../authz/permissions.js";
import { hitRateLimit } from "../../../rate-limit.js";
import { messageText } from "../../../threads/messages.js";
import { createThread } from "../../../threads/mutations.js";
import { resolveDraftPin } from "../../versions/pins.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "./authorize.js";

/** Test prompts per member: each is a whole agent run (spec §7: 20 per 10 minutes). */
export const AGENT_TEST_RATE = { windowMs: 10 * 60_000, max: 20 } as const;
/** Reads of an earlier test's reply per member. */
const AGENT_TEST_READ_RATE = { windowMs: 60_000, max: 60 } as const;
/** The reply's text the model gets back at most (characters). */
export const TEST_REPLY_MAX_CHARS = 16_000;
const POLL_MS = 1_000;

export interface AgentTestDeps {
  /** Sends the prompt in the test chat as the member (the run orchestrator's `submitMessage`). */
  readonly submit: (
    actor: ActorContext,
    command: SubmitMessageCommand,
  ) => Promise<{ readonly run_id: string }>;
  readonly waitMs?: number;
  readonly pollMs?: number;
}

/** A builder test run of `agentId` this member started: its status and thread. */
async function testRun(ctx: AgentToolContext, agentId: string, runId: string) {
  const res = await withTeam(ctx.db, ctx.teamId, (tx) =>
    tx.execute<{ status: RunStatus; thread_id: string }>(sql`
      SELECT r.status, r.thread_id FROM runs r
        JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${ctx.teamId} AND r.id = ${runId} AND t.team_id = ${ctx.teamId}
         AND t.owner_user_id = ${ctx.userId} AND t.is_test AND t.agent_id = ${agentId}`),
  );
  return res.rows[0];
}

async function replyOf(ctx: AgentToolContext, threadId: string): Promise<string> {
  const res = await withTeam(ctx.db, ctx.teamId, (tx) =>
    tx.execute<{ content: unknown }>(sql`
      SELECT payload -> 'message' -> 'content' AS content FROM thread_entries
       WHERE team_id = ${ctx.teamId} AND thread_id = ${threadId} AND type = 'message'
         AND payload -> 'message' ->> 'role' = 'assistant'
       ORDER BY seq DESC LIMIT 8`),
  );
  return res.rows.map((r) => messageText(r.content)).find((t) => t.trim() !== "") ?? "";
}

async function answer(
  ctx: AgentToolContext,
  agentId: string,
  runId: string,
  deps: Pick<AgentTestDeps, "waitMs" | "pollMs">,
): Promise<AgentToolOutcome> {
  const deadline = Date.now() + (deps.waitMs ?? AGENT_DRAFT_TEST_WAIT_MS);
  let run = await testRun(ctx, agentId, runId);
  while (run && !isTerminalRunStatus(run.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, deps.pollMs ?? POLL_MS));
    run = await testRun(ctx, agentId, runId);
  }
  if (!run) return refused("not_found", "No test of this agent with that test_run_id.");
  const base = { agent_id: agentId, test_run_id: runId, test_thread_id: run.thread_id };
  if (!isTerminalRunStatus(run.status))
    return {
      ok: true,
      result: {
        ...base,
        status: run.status,
        next: "The test is still running. Call test_agent_draft again with this agent_id and test_run_id to read its reply.",
      },
    };
  const reply = await replyOf(ctx, run.thread_id);
  const cut = reply.length > TEST_REPLY_MAX_CHARS;
  return {
    ok: true,
    result: {
      ...base,
      status: run.status,
      reply: cut ? reply.slice(0, TEST_REPLY_MAX_CHARS) : reply,
      ...(cut ? { reply_truncated: true } : {}),
      note: "The draft's reply in a builder test chat (a normal turn on the member's budget, with their policy and approvals). The member can open it in the builder's Test section.",
    },
  };
}

/**
 * `test_agent_draft` (KOBE-1034, spec 5.6, AB-20): one prompt in a new builder test chat of a draft
 * the member may edit (KOBE-85: the draft, not a version), sent as the member: their budget,
 * policy and approval mode apply as to any of their runs, so it is a normal turn with no confirm.
 * With `test_run_id` it reads an earlier test's reply. A test chat's own runs never reach the
 * draft tools (authorize.ts), so a draft never edits or tests itself.
 */
export async function testForAgent(
  deps: AgentTestDeps,
  ctx: AgentToolContext,
  input: TestAgentDraftInput,
): Promise<AgentToolOutcome> {
  const found = await editableAgent(ctx, input.agent_id);
  if (!found) return refused("not_found", AGENT_NOT_FOUND);
  if (input.test_run_id !== undefined) {
    if (!(await hitRateLimit(ctx.db, `agent-draft-agent-read:${ctx.userId}`, AGENT_TEST_READ_RATE)))
      return refused("rate_limited", "Too many requests; wait a minute.");
    return answer(ctx, found.agent.id, input.test_run_id, deps);
  }
  const prompt = input.prompt as string;
  if (!teamRoleAllows(ctx.role, "team.chat"))
    return refused("forbidden", "The member's team role doesn't allow conversations.");
  if (!(await hitRateLimit(ctx.db, `agent-draft-agent-test:${ctx.userId}`, AGENT_TEST_RATE)))
    return refused("rate_limited", "Too many test prompts; wait a few minutes.");
  const viewer = { teamId: ctx.teamId, userId: ctx.userId };
  const created = await withTeam(ctx.db, ctx.teamId, async (tx) => {
    const pin = await resolveDraftPin(
      tx,
      viewer,
      { userId: ctx.userId, role: ctx.role },
      found.agent.id,
    );
    if (!pin.ok) return pin.error;
    const thread = await createThread(tx, {
      teamId: ctx.teamId,
      ownerUserId: ctx.userId,
      projectId: null,
      agent: pin.value,
      isTest: true,
      title: `Test: ${prompt.replace(/\s+/g, " ").trim()}`.slice(0, 120),
    });
    return { threadId: thread.thread_id };
  });
  if (created === "agent_not_found") return refused("not_found", AGENT_NOT_FOUND);
  if (typeof created === "string")
    return refused("unavailable", "This agent can't be tested now (it is suspended or archived).");
  const actor: ActorContext = {
    user_id: ctx.userId,
    team_id: ctx.teamId,
    site_role: "user",
    team_role: ctx.role,
  };
  const run = await deps.submit(actor, {
    content: prompt,
    thread_id: created.threadId,
    trigger: "user",
  });
  return answer(ctx, found.agent.id, run.run_id, deps);
}
