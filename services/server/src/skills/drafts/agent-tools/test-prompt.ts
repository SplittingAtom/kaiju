import type { ActorContext, SubmitMessageCommand, TestSkillDraftInput } from "@kaiju/protocol";
import { SKILL_DRAFT_TEST_WAIT_MS, isTerminalRunStatus, type RunStatus } from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import { resolveAgentPin } from "../../../agents/versions/pins.js";
import { teamRoleAllows } from "../../../authz/permissions.js";
import { hitRateLimit } from "../../../rate-limit.js";
import type { BlobStore } from "../../../retention/blobs.js";
import { messageText } from "../../../threads/messages.js";
import { createThread } from "../../../threads/repository.js";
import { DRAFT_PREVIEW_RATE } from "../files.js";
import { visibleDraft } from "../records.js";
import type { DraftContext } from "../service.js";
import { prepareTestChat, testChatStart } from "../test-chat.js";
import { refused, type AgentToolOutcome } from "./run-context.js";

/** Test prompts per member: each is a whole agent run (SB-14 runs them without asking). */
export const AGENT_TEST_RATE = { windowMs: 10 * 60_000, max: 20 } as const;
/** The reply's text the model gets back at most (characters). */
export const TEST_REPLY_MAX_CHARS = 16_000;
const POLL_MS = 1_000;

export interface TestPromptDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  /** Sends the prompt in the test chat as the member (the run orchestrator's `submitMessage`). */
  readonly submit: (
    actor: ActorContext,
    command: SubmitMessageCommand,
  ) => Promise<{ readonly run_id: string }>;
  /** How long to wait for the reply (default {@link SKILL_DRAFT_TEST_WAIT_MS}). */
  readonly waitMs?: number;
  readonly pollMs?: number;
}

const NOT_FOUND = "No draft with that id that you may edit.";

/** A test run of `draftId` started by this member: its status and the thread it ran in. */
async function testRun(ctx: DraftContext, draftId: string, runId: string) {
  const res = await withTeam(ctx.db, ctx.teamId, (tx) =>
    tx.execute<{ status: RunStatus; thread_id: string }>(sql`
      SELECT r.status, r.thread_id FROM runs r
        JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${ctx.teamId} AND r.id = ${runId} AND t.team_id = ${ctx.teamId}
         AND t.owner_user_id = ${ctx.viewer.userId} AND t.skill_test
         AND t.skill_draft_id = ${draftId}`),
  );
  return res.rows[0];
}

/** The test chat's answer: the last assistant text (a test chat holds one exchange). */
async function replyOf(ctx: DraftContext, threadId: string): Promise<string> {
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
  ctx: DraftContext,
  draftId: string,
  runId: string,
  deps: Pick<TestPromptDeps, "waitMs" | "pollMs">,
): Promise<AgentToolOutcome> {
  const deadline = Date.now() + (deps.waitMs ?? SKILL_DRAFT_TEST_WAIT_MS);
  let run = await testRun(ctx, draftId, runId);
  while (run && !isTerminalRunStatus(run.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, deps.pollMs ?? POLL_MS));
    run = await testRun(ctx, draftId, runId);
  }
  if (!run) return refused("not_found", "No test of this draft with that test_run_id.");
  const base = { draft_id: draftId, test_run_id: runId, test_thread_id: run.thread_id };
  if (!isTerminalRunStatus(run.status))
    return {
      ok: true,
      result: {
        ...base,
        status: run.status,
        next: "The test is still running. Call test_skill_draft again with this draft_id and test_run_id to read its reply.",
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
      note: "The reply of an agent that had only this draft as its skill. The member can open the test chat in the Workbench's Test tab.",
    },
  };
}

/**
 * `test_skill_draft` (KOBE-962, SB-14: single test prompts run without asking): the prompt is sent
 * as the member in a new Workbench test chat of the draft (KOBE-323: the Kaiju agent with only
 * this draft, scanned first; the member's budget, policy and approval mode apply as to any of their
 * runs), then the reply is awaited for a while. With `test_run_id` it reads an earlier test's reply.
 */
export async function testForAgent(
  deps: TestPromptDeps,
  ctx: DraftContext,
  input: TestSkillDraftInput,
): Promise<AgentToolOutcome> {
  if (input.test_run_id !== undefined) {
    const key = `skill-draft-agent-preview:${ctx.viewer.userId}`;
    if (!(await hitRateLimit(ctx.db, key, DRAFT_PREVIEW_RATE)))
      return refused("rate_limited", "Too many requests; wait a minute.");
    return answer(ctx, input.draft_id, input.test_run_id, deps);
  }
  const prompt = input.prompt as string;
  if (!teamRoleAllows(ctx.viewer.role, "team.chat"))
    return refused("forbidden", "The member's team role doesn't allow conversations.");
  if (!(await hitRateLimit(ctx.db, `skill-draft-agent-test:${ctx.viewer.userId}`, AGENT_TEST_RATE)))
    return refused("rate_limited", "Too many test prompts; wait a few minutes.");
  const who = { teamId: ctx.teamId, userId: ctx.viewer.userId, role: ctx.viewer.role };
  const created = await withTeam(ctx.db, ctx.teamId, async (tx) => {
    if (!(await visibleDraft(tx, ctx.teamId, input.draft_id, ctx.viewer))) return "not_found";
    const chat = await testChatStart(tx, who, input.draft_id, null);
    if (!chat.ok) return chat.error;
    const pin = await resolveAgentPin(tx, who, chat.agentId);
    if (!pin.ok) return pin.error;
    const thread = await createThread(tx, {
      teamId: ctx.teamId,
      ownerUserId: ctx.viewer.userId,
      projectId: null,
      agent: pin.value,
      skillDraftId: input.draft_id,
      title: `Test: ${prompt.replace(/\s+/g, " ").trim()}`.slice(0, 120),
    });
    return { threadId: thread.thread_id };
  });
  if (created === "not_found" || created === "draft_not_found")
    return refused("not_found", NOT_FOUND);
  if (typeof created === "string")
    return refused("unavailable", "The Kaiju agent that runs skill tests isn't available here.");
  const refusal = await prepareTestChat({ db: ctx.db, blobs: deps.blobs }, who, created.threadId);
  if (refusal)
    return refused(refusal.status === 503 ? "unavailable" : "invalid_skill", refusal.message);
  const actor: ActorContext = {
    user_id: ctx.viewer.userId,
    team_id: ctx.teamId,
    site_role: "user",
    team_role: ctx.viewer.role,
  };
  const run = await deps.submit(actor, {
    content: prompt,
    thread_id: created.threadId,
    trigger: "user",
  });
  return answer(ctx, input.draft_id, run.run_id, deps);
}
