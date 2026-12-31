import {
  ASK_USER_PER_RUN_MAX,
  ASK_USER_UNANSWERED_IN_A_ROW_MAX,
  agentQuestionAnswerBodySchema,
  checkAskAnswers,
  isActiveRunStatus,
  type AgentQuestionView,
  type AskDeclineReason,
  type AskUserInput,
  type AskUserResult,
} from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { otherPendingCount } from "../approvals/store.js";
import { appendRunEventsInTx, withAppendTx, type NewRunEvent } from "../event-stream/append.js";
import { recordSkippedActionInTx } from "../policy/skipped-actions.js";
import {
  applyTransition,
  isMessageRun,
  lockRunRow,
  lockThreadRow,
  type RunRow,
  type ThreadRow,
} from "../runs/store.js";
import { looksSecretQuestion } from "./secret.js";
import { readAgentQuestionWaitMinutes } from "./settings.js";
import {
  insertDeclinedQuestion,
  insertPendingQuestion,
  lockQuestion,
  lockQuestionOfCall,
  requestedEvent,
  resolveQuestionRow,
  resultOf,
  runQuestionCounts,
  type QuestionRow,
  type Resolution,
} from "./store.js";

/**
 * KOBE-1169 (AU-B; docs/specs/ask-user.md §5): the agent's questions to the run's member.
 *
 * - The sandbox's `ask.create` (after the tool-frame gate) lands in {@link createQuestion}: one
 *   transaction locks thread and run, checks the run is active and attended (AU-6), the limits
 *   (AU-8) and secret-looking texts (AU-9), and records the row: a card (`ask.requested`, the run
 *   `waiting_approval`, AU-5) or a decline at once. Idempotent on run and tool call.
 * - `ask.poll` steps {@link pollQuestion} (the wire holds it, `sandbox-wire/ask-user.ts`): a result,
 *   still waiting, or the run is over. A poll past `expires_at` times the question out.
 * - The member answers on the card ({@link answerQuestion}) or by typing a message
 *   ({@link replyToPendingQuestionInTx}, AU-4).
 *
 * The thread named by the sandbox is checked against the run's own thread here: the table does not
 * enforce it (KOBE-1168).
 */

/** Who the sandbox's frame speaks for: the connection's principal and the frame's run. */
export interface QuestionCaller {
  readonly teamId: string;
  readonly userId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly toolCallId: string;
  /** A skill eval's sandbox (KOBE-325): never attended. */
  readonly evalSandbox?: boolean;
}

export type QuestionAnswer =
  | { readonly kind: "waiting"; readonly questionId: string; readonly expiresAt: Date }
  | { readonly kind: "result"; readonly questionId: string; readonly result: AskUserResult }
  | {
      readonly kind: "failed";
      readonly code: "not_found" | "run_not_active";
      readonly message: string;
    };

export interface QuestionDeps {
  readonly db: KaijuDb;
  readonly now?: () => Date;
}

const nowOf = (deps: QuestionDeps) => deps.now?.() ?? new Date();

const RUN_ENDED: QuestionAnswer = {
  kind: "failed",
  code: "run_not_active",
  message: "The run has ended, so nobody can answer the question.",
};
const NOT_FOUND: QuestionAnswer = {
  kind: "failed",
  code: "not_found",
  message: "There is no such question in this run.",
};

/** The thread and run of the caller's frame, locked, when they belong together and to the caller. */
async function lockCallerRun(
  tx: KaijuTx,
  caller: QuestionCaller,
): Promise<{ readonly thread: ThreadRow; readonly run: RunRow } | undefined> {
  const thread = await lockThreadRow(tx, caller.teamId, caller.threadId);
  const run = await lockRunRow(tx, caller.teamId, caller.runId);
  if (!thread || !run || run.threadId !== thread.id || thread.ownerUserId !== caller.userId) {
    return undefined;
  }
  return { thread, run };
}

/** AU-6: schedules, skill evals and scenario runs: nobody is there to answer. Auto mode asks. */
async function unattended(
  tx: KaijuTx,
  caller: QuestionCaller,
  thread: ThreadRow,
  run: RunRow,
): Promise<boolean> {
  if (run.trigger === "schedule" || thread.skillEval || caller.evalSandbox === true) return true;
  const res = await tx.execute<{ scenario: boolean }>(sql`
    SELECT agent_scenario_run_id IS NOT NULL AS scenario FROM threads
     WHERE team_id = ${caller.teamId} AND id = ${thread.id}`);
  return res.rows[0]?.scenario === true;
}

/** Why Kaiju answers at once without a card, if it does (§6, §9). */
async function declineReason(
  tx: KaijuTx,
  caller: QuestionCaller,
  thread: ThreadRow,
  run: RunRow,
  input: AskUserInput,
): Promise<AskDeclineReason | undefined> {
  if (await unattended(tx, caller, thread, run)) return "unattended";
  const counts = await runQuestionCounts(
    tx,
    caller.teamId,
    run.id,
    ASK_USER_UNANSWERED_IN_A_ROW_MAX,
  );
  if (counts.pending > 0) return "busy";
  if (
    counts.total >= ASK_USER_PER_RUN_MAX ||
    counts.unansweredInARow >= ASK_USER_UNANSWERED_IN_A_ROW_MAX
  ) {
    return "limit";
  }
  if (looksSecretQuestion(input)) return "secret_question";
  return undefined;
}

/** The answer a row gives its tool now (a re-sent create, or a poll). */
async function answerOf(tx: KaijuTx, row: QuestionRow): Promise<QuestionAnswer> {
  if (row.status === "pending") {
    return { kind: "waiting", questionId: row.id, expiresAt: row.expiresAt };
  }
  const result = await resultOf(tx, row);
  return result === undefined ? RUN_ENDED : { kind: "result", questionId: row.id, result };
}

/**
 * `ask.create`: the `ask_user` call the gate let through (checked input, defaults applied). A
 * re-sent create of the same tool call answers with the row it made.
 */
export async function createQuestion(
  deps: QuestionDeps,
  caller: QuestionCaller,
  input: AskUserInput,
): Promise<QuestionAnswer> {
  const waitMinutes = await readAgentQuestionWaitMinutes(deps.db);
  return withAppendTx(deps.db, caller.teamId, async (tx) => {
    const locked = await lockCallerRun(tx, caller);
    if (!locked) return NOT_FOUND;
    const { thread, run } = locked;
    const existing = await lockQuestionOfCall(tx, caller.teamId, run.id, caller.toolCallId);
    if (existing) return answerOf(tx, existing);
    if (!isActiveRunStatus(run.status) || !isMessageRun(run)) return RUN_ENDED;
    const q = {
      teamId: caller.teamId,
      runId: run.id,
      threadId: thread.id,
      userId: thread.ownerUserId,
      toolCallId: caller.toolCallId,
      request: input,
    };
    const reason = await declineReason(tx, caller, thread, run, input);
    if (reason !== undefined) {
      const row = await insertDeclinedQuestion(tx, q, reason);
      // A scheduled run lists it in its skipped actions (and so in its end-of-run notification).
      if (reason === "unattended") {
        await recordSkippedActionInTx(tx, {
          teamId: caller.teamId,
          runId: run.id,
          toolCallId: caller.toolCallId,
          tool: "ask_user",
          risk: "read",
          reason: "question_declined",
        });
      }
      return { kind: "result", questionId: row.id, result: { status: "declined", reason } };
    }
    const expiresAt = new Date(nowOf(deps).getTime() + waitMinutes * 60_000);
    const row = await insertPendingQuestion(tx, q, expiresAt);
    const event = requestedEvent(row);
    if (run.status === "running") {
      await applyTransition(tx, thread, run, "waiting_approval", "approval_requested", event);
    } else {
      await appendRunEventsInTx(tx, caller.teamId, run.id, [event]);
    }
    return { kind: "waiting", questionId: row.id, expiresAt };
  });
}

/**
 * Resolves a pending row and appends its `ask.resolved`: the run goes back to `running` when
 * nothing else waits (approvals, connector requests, AU-5). `before` events go first (AU-4's
 * `steer.applied`). The thread, run and row are locked.
 */
export async function resolveQuestionInTx(
  tx: KaijuTx,
  thread: ThreadRow,
  run: RunRow,
  row: QuestionRow,
  resolution: Resolution,
  before: readonly NewRunEvent[] = [],
): Promise<QuestionRow> {
  const { row: resolved, event } = await resolveQuestionRow(tx, row, resolution);
  if (!isActiveRunStatus(run.status)) return resolved;
  if (
    run.status === "waiting_approval" &&
    (await otherPendingCount(tx, run.teamId, run.id, row.id)) === 0
  ) {
    if (before.length > 0) await appendRunEventsInTx(tx, run.teamId, run.id, before);
    await applyTransition(tx, thread, run, "running", "approval_resolved", event);
  } else {
    await appendRunEventsInTx(tx, run.teamId, run.id, [...before, event]);
  }
  return resolved;
}

/**
 * One step of `ask.poll`: the result once resolved, still waiting, or the run is over. A pending
 * question past its time is timed out here; one whose run ended is cancelled. `touch` records the
 * poll for the stranded sweep (once per frame).
 */
export async function pollQuestion(
  deps: QuestionDeps,
  caller: QuestionCaller,
  questionId: string,
  touch: boolean,
): Promise<QuestionAnswer> {
  return withAppendTx(deps.db, caller.teamId, async (tx) => {
    const locked = await lockCallerRun(tx, caller);
    if (!locked) return NOT_FOUND;
    const { thread, run } = locked;
    const row = await lockQuestion(tx, caller.teamId, questionId);
    if (
      !row ||
      row.runId !== run.id ||
      row.threadId !== thread.id ||
      row.toolCallId !== caller.toolCallId ||
      row.userId !== caller.userId
    ) {
      return NOT_FOUND;
    }
    if (row.status !== "pending") return answerOf(tx, row);
    if (!isActiveRunStatus(run.status)) {
      await resolveQuestionInTx(tx, thread, run, row, { status: "cancelled" });
      return RUN_ENDED;
    }
    if (row.expiresAt.getTime() <= nowOf(deps).getTime()) {
      return answerOf(tx, await resolveQuestionInTx(tx, thread, run, row, { status: "timed_out" }));
    }
    if (touch) {
      await tx.execute(sql`
        UPDATE agent_questions SET last_polled_at = ${nowOf(deps).toISOString()}
         WHERE team_id = ${row.teamId} AND id = ${row.id}`);
    }
    return { kind: "waiting", questionId: row.id, expiresAt: row.expiresAt };
  });
}

/**
 * KOBE-1076: the script that made this `ask_user` call has ended, so nothing waits for the answer:
 * its pending question is cancelled and the run goes on. No question, or one already resolved, is
 * left alone.
 */
export async function cancelQuestionOfCall(db: KaijuDb, caller: QuestionCaller): Promise<void> {
  await withAppendTx(db, caller.teamId, async (tx) => {
    const locked = await lockCallerRun(tx, caller);
    if (!locked) return;
    const row = await lockQuestionOfCall(tx, caller.teamId, locked.run.id, caller.toolCallId);
    if (row?.status !== "pending" || row.userId !== caller.userId) return;
    await resolveQuestionInTx(tx, locked.thread, locked.run, row, { status: "cancelled" });
  });
}

/** Whether a question still waits for its answer (a held poll's cheap re-check). */
export async function questionPending(
  db: KaijuDb,
  teamId: string,
  questionId: string,
): Promise<{ readonly pending: boolean; readonly expiresAt?: Date }> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute<{ status: string; expires_at: string | Date }>(sql`
      SELECT status, expires_at FROM agent_questions
       WHERE team_id = ${teamId} AND id = ${questionId}`),
  );
  const row = res.rows[0];
  if (row === undefined || row.status !== "pending") return { pending: false };
  return { pending: true, expiresAt: new Date(row.expires_at) };
}

export class AgentQuestionError extends Error {
  constructor(
    readonly code:
      "not_found" | "already_answered" | "expired" | "run_not_active" | "invalid_answer",
    readonly status: 400 | 404 | 409,
    message: string,
    readonly view?: AgentQuestionView,
  ) {
    super(message);
    this.name = "AgentQuestionError";
  }
}

const notFound = () =>
  new AgentQuestionError("not_found", 404, "There is no such question for you to answer.");

export function viewOf(row: QuestionRow): AgentQuestionView {
  return {
    question_id: row.id,
    status: row.status,
    ...(row.answeredBy === null ? {} : { by: row.answeredBy }),
    expires_at: row.expiresAt.toISOString(),
    ...(row.answeredAt === null ? {} : { answered_at: row.answeredAt.toISOString() }),
  };
}

/**
 * `POST /v1/agent-questions/{id}`: the run's member answers or skips (AU-10; anyone else 404). An
 * answered, expired or ended one is 409 (the body says how it ended); answers that do not fit the
 * stored questions are 400.
 */
export async function answerQuestion(
  deps: QuestionDeps,
  actor: { readonly teamId: string; readonly userId: string },
  id: string,
  body: unknown,
): Promise<AgentQuestionView> {
  const parsed = agentQuestionAnswerBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new AgentQuestionError(
      "invalid_answer",
      400,
      "Send action (answer or skip) and, to answer, answers keyed by question id.",
    );
  }
  const answer = parsed.data;
  const head = await withTeam(deps.db, actor.teamId, (tx) => lockQuestion(tx, actor.teamId, id));
  if (head === undefined || head.userId !== actor.userId) throw notFound();
  const outcome = await withAppendTx(deps.db, actor.teamId, async (tx) => {
    const thread = await lockThreadRow(tx, actor.teamId, head.threadId);
    const run = await lockRunRow(tx, actor.teamId, head.runId);
    const row = await lockQuestion(tx, actor.teamId, id);
    // The row's thread must be its run's (the table does not enforce it).
    if (!thread || !run || !row || row.userId !== actor.userId || run.threadId !== thread.id) {
      throw notFound();
    }
    if (thread.ownerUserId !== actor.userId) throw notFound();
    if (row.status !== "pending") return { kind: "resolved" as const, row };
    if (!isActiveRunStatus(run.status)) {
      return {
        kind: "run_ended" as const,
        row: await resolveQuestionInTx(tx, thread, run, row, { status: "cancelled" }),
      };
    }
    if (row.expiresAt.getTime() <= nowOf(deps).getTime()) {
      return {
        kind: "expired" as const,
        row: await resolveQuestionInTx(tx, thread, run, row, { status: "timed_out" }),
      };
    }
    if (answer.action === "skip") {
      const done = await resolveQuestionInTx(tx, thread, run, row, {
        status: "skipped",
        decidedBy: actor.userId,
      });
      return { kind: "done" as const, row: done };
    }
    const answers = answer.answers ?? {};
    if (checkAskAnswers(row.request.questions, answers).length > 0) {
      return { kind: "invalid" as const, row };
    }
    const done = await resolveQuestionInTx(tx, thread, run, row, {
      status: "answered",
      decidedBy: actor.userId,
      answers,
    });
    return { kind: "done" as const, row: done };
  });
  switch (outcome.kind) {
    case "done":
      return viewOf(outcome.row);
    case "invalid":
      throw new AgentQuestionError(
        "invalid_answer",
        400,
        "Some answers are missing or do not fit the questions.",
      );
    case "resolved":
      throw new AgentQuestionError(
        "already_answered",
        409,
        "This question was already answered.",
        viewOf(outcome.row),
      );
    case "expired":
      throw new AgentQuestionError(
        "expired",
        409,
        "This question timed out; the agent went on without it.",
        viewOf(outcome.row),
      );
    case "run_ended":
      throw new AgentQuestionError(
        "run_not_active",
        409,
        "The run ended before you answered.",
        viewOf(outcome.row),
      );
  }
}

/**
 * AU-4: the member typed a message while the run's question waited. In the caller's transaction
 * (thread and run locked, `run` the thread's active run): when the run has a pending question of
 * this member, it is resolved `replied` and the message is recorded in the run as `steer.applied`
 * (it reaches the agent as the tool's result, not as a second message). True when it did.
 */
export async function replyToPendingQuestionInTx(
  tx: KaijuTx,
  thread: ThreadRow,
  run: RunRow,
  memberId: string,
  text: string,
  clientKey: string | null = null,
  now: Date = new Date(),
): Promise<boolean> {
  if (run.status !== "waiting_approval" || thread.ownerUserId !== memberId) return false;
  // Longer than the run's event keeps it: never cut, it goes the usual way instead.
  if (text.length > STEER_EVENT_MAX_CHARS) return false;
  if (run.threadId !== thread.id) return false;
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM agent_questions
     WHERE team_id = ${run.teamId} AND run_id = ${run.id} AND status = 'pending'`);
  const id = res.rows[0]?.id;
  if (id === undefined) return false;
  const row = await lockQuestion(tx, run.teamId, id);
  if (!row || row.status !== "pending" || row.userId !== memberId || row.threadId !== thread.id) {
    return false;
  }
  // Past its time: timed out (the poll would have), and the message goes the usual way.
  if (row.expiresAt.getTime() <= now.getTime()) {
    await resolveQuestionInTx(tx, thread, run, row, { status: "timed_out" });
    return false;
  }
  await resolveQuestionInTx(
    tx,
    thread,
    run,
    row,
    { status: "replied", decidedBy: memberId, ...(clientKey === null ? {} : { clientKey }) },
    [{ type: "steer.applied", payload: { content: text } }],
  );
  return true;
}

/**
 * AU-4 from the composer's send: the thread's active run, when it waits on a question of this
 * member, takes the message as the answer ({@link replyToPendingQuestionInTx}). The thread is
 * locked by the caller. Returns that run's id when it did.
 */
export async function replyInThreadInTx(
  tx: KaijuTx,
  teamId: string,
  thread: ThreadRow,
  memberId: string,
  text: string,
  clientKey: string | null = null,
): Promise<string | undefined> {
  if (thread.ownerUserId !== memberId || text.trim() === "") return undefined;
  // The question's run must be this thread's own run (the table does not enforce it).
  const res = await tx.execute<{ run_id: string }>(sql`
    SELECT q.run_id FROM agent_questions q
      JOIN runs r ON r.team_id = q.team_id AND r.id = q.run_id AND r.thread_id = q.thread_id
     WHERE q.team_id = ${teamId} AND q.thread_id = ${thread.id} AND q.status = 'pending'
       AND r.status = 'waiting_approval'
     LIMIT 1`);
  const runId = res.rows[0]?.run_id;
  if (runId === undefined) return undefined;
  const run = await lockRunRow(tx, teamId, runId);
  if (!run) return undefined;
  const replied = await replyToPendingQuestionInTx(tx, thread, run, memberId, text, clientKey);
  return replied ? run.id : undefined;
}

/** As the orchestrator's steer (the event payload cap is 256 KiB). */
const STEER_EVENT_MAX_CHARS = 50_000;
