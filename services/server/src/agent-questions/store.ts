import {
  ASK_USER_REPLY_TEXT_MAX,
  askAnswersSchema,
  askUserInputSchema,
  type AgentQuestionAnsweredBy,
  type AgentQuestionStatus,
  type AskAnswers,
  type AskDeclineReason,
  type AskUserInput,
  type AskUserResult,
} from "@kaiju/protocol";
import { SYSTEM_ACTOR, sql, type KaijuTx } from "@kaiju/db";
import { AuditThrottle } from "../approvals/throttle.js";
import { recordAudit } from "../audit/record.js";
import { appendRunEventsInTx, type NewRunEvent } from "../event-stream/append.js";
import { recordAgentQuestionResolved } from "../metrics/record.js";
import { notifyHintInTx } from "../sandbox-wire/bus.js";

/**
 * KOBE-1169 (AU-B): the rows of `agent_questions` (AU-A) and what resolving one records, inside
 * the caller's transaction: the card's `ask.resolved` event, the bus hint `ask:<id>` that wakes a
 * held poll on any replica, the audit record (status and counts only, AU-13) and the metrics.
 * Leaf module (database, event append, audit, bus), so the run store can import it for the run's
 * end without a cycle.
 */

export interface QuestionRow {
  readonly id: string;
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly userId: string;
  readonly toolCallId: string;
  readonly request: AskUserInput;
  readonly status: AgentQuestionStatus;
  readonly answeredBy: AgentQuestionAnsweredBy | null;
  readonly reason: AskDeclineReason | null;
  readonly decidedBy: string | null;
  readonly answers: AskAnswers | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly answeredAt: Date | null;
}

type RawRow = {
  id: string;
  team_id: string;
  run_id: string;
  thread_id: string;
  user_id: string;
  tool_call_id: string;
  request: unknown;
  status: AgentQuestionStatus;
  answered_by: AgentQuestionAnsweredBy | null;
  reason: AskDeclineReason | null;
  decided_by: string | null;
  answers: unknown;
  expires_at: string | Date;
  created_at: string | Date;
  answered_at: string | Date | null;
};

const asDate = (v: string | Date) => (v instanceof Date ? v : new Date(v));

function toRow(r: RawRow): QuestionRow {
  // Written only by this module from checked input; a row that no longer parses is shown empty.
  const request = askUserInputSchema.safeParse(r.request);
  const answers = r.answers === null ? undefined : askAnswersSchema.safeParse(r.answers);
  return {
    id: r.id,
    teamId: r.team_id,
    runId: r.run_id,
    threadId: r.thread_id,
    userId: r.user_id,
    toolCallId: r.tool_call_id,
    request: request.success ? request.data : { questions: [] },
    status: r.status,
    answeredBy: r.answered_by,
    reason: r.reason,
    decidedBy: r.decided_by,
    answers: answers?.success === true ? answers.data : null,
    expiresAt: asDate(r.expires_at),
    createdAt: asDate(r.created_at),
    answeredAt: r.answered_at === null ? null : asDate(r.answered_at),
  };
}

const COLUMNS = sql`id, team_id, run_id, thread_id, user_id, tool_call_id, request, status,
  answered_by, reason, decided_by, answers, expires_at, created_at, answered_at`;

/** The row, locked for update (callers lock the thread and run first). */
export async function lockQuestion(
  tx: KaijuTx,
  teamId: string,
  id: string,
): Promise<QuestionRow | undefined> {
  const res = await tx.execute<RawRow>(sql`
    SELECT ${COLUMNS} FROM agent_questions WHERE team_id = ${teamId} AND id = ${id} FOR UPDATE`);
  const raw = res.rows[0];
  return raw === undefined ? undefined : toRow(raw);
}

/** The row of this run's tool call (the idempotent create), locked. */
export async function lockQuestionOfCall(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  toolCallId: string,
): Promise<QuestionRow | undefined> {
  const res = await tx.execute<RawRow>(sql`
    SELECT ${COLUMNS} FROM agent_questions
     WHERE team_id = ${teamId} AND run_id = ${runId} AND tool_call_id = ${toolCallId}
       FOR UPDATE`);
  const raw = res.rows[0];
  return raw === undefined ? undefined : toRow(raw);
}

/** The run's pending question (at most one, AU-8), locked. */
export async function lockPendingOfRun(
  tx: KaijuTx,
  teamId: string,
  runId: string,
): Promise<QuestionRow | undefined> {
  const res = await tx.execute<RawRow>(sql`
    SELECT ${COLUMNS} FROM agent_questions
     WHERE team_id = ${teamId} AND run_id = ${runId} AND status = 'pending' FOR UPDATE`);
  const raw = res.rows[0];
  return raw === undefined ? undefined : toRow(raw);
}

/**
 * What the AU-8 limits read: the run's questions, and how many of the newest went unanswered.
 * Kaiju's own `busy` declines count toward neither limit (the member never saw them); every other
 * decline does (a `secret_question` loop must stop too).
 */
export async function runQuestionCounts(
  tx: KaijuTx,
  teamId: string,
  runId: string,
  window: number,
): Promise<{
  readonly total: number;
  readonly pending: number;
  readonly unansweredInARow: number;
}> {
  const res = await tx.execute<{ total: number; pending: number; recent: string[] | null }>(sql`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE status = 'pending')::int AS pending,
           (SELECT array_agg(status ORDER BY created_at DESC, id DESC) FROM (
              SELECT status, created_at, id FROM agent_questions
               WHERE team_id = ${teamId} AND run_id = ${runId} AND status <> 'pending'
                 AND ${COUNTED}
               ORDER BY created_at DESC, id DESC LIMIT ${window}) recent) AS recent
      FROM agent_questions WHERE team_id = ${teamId} AND run_id = ${runId} AND ${COUNTED}`);
  const row = res.rows[0];
  const recent = row?.recent ?? [];
  let unanswered = 0;
  for (const status of recent) {
    // The member answered, skipped or replied: they are there, the run of unanswered ones ends.
    if (status === "answered" || status === "skipped" || status === "replied") break;
    unanswered += 1;
  }
  return { total: row?.total ?? 0, pending: row?.pending ?? 0, unansweredInARow: unanswered };
}

/** The rows the AU-8 limits count: all but Kaiju's `busy` declines. */
const COUNTED = sql`reason IS DISTINCT FROM 'busy'`;

export interface NewQuestion {
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly userId: string;
  readonly toolCallId: string;
  readonly request: AskUserInput;
}

/** A pending question waiting until `expiresAt`; returns the row. */
export async function insertPendingQuestion(
  tx: KaijuTx,
  q: NewQuestion,
  expiresAt: Date,
): Promise<QuestionRow> {
  const res = await tx.execute<RawRow>(sql`
    INSERT INTO agent_questions (team_id, run_id, thread_id, user_id, tool_call_id, request,
                                 expires_at)
    VALUES (${q.teamId}, ${q.runId}, ${q.threadId}, ${q.userId}, ${q.toolCallId},
            ${JSON.stringify(q.request)}::jsonb, ${expiresAt.toISOString()})
    RETURNING ${COLUMNS}`);
  const raw = res.rows[0];
  if (raw === undefined) throw new Error("agent_questions insert returned nothing");
  return toRow(raw);
}

/**
 * A question Kaiju declined at once (no card waited): its row (kept, so the call stays answered
 * on a re-sent create), the card's `ask.resolved` ("Not shown"), the audit record (throttled per
 * run and reason) and the metric.
 */
export async function insertDeclinedQuestion(
  tx: KaijuTx,
  q: NewQuestion,
  reason: AskDeclineReason,
): Promise<QuestionRow> {
  const res = await tx.execute<RawRow>(sql`
    INSERT INTO agent_questions (team_id, run_id, thread_id, user_id, tool_call_id, request,
                                 status, answered_by, reason, expires_at, answered_at)
    VALUES (${q.teamId}, ${q.runId}, ${q.threadId}, ${q.userId}, ${q.toolCallId},
            ${JSON.stringify(q.request)}::jsonb, 'declined', 'kaiju', ${reason}, now(), now())
    RETURNING ${COLUMNS}`);
  const raw = res.rows[0];
  if (raw === undefined) throw new Error("agent_questions insert returned nothing");
  const row = toRow(raw);
  await appendRunEventsInTx(tx, q.teamId, q.runId, [resolvedEvent(row)]);
  await auditResolved(tx, row);
  recordAgentQuestionResolved(row);
  return row;
}

/** How a pending question ends. */
export type Resolution =
  | { readonly status: "answered"; readonly decidedBy: string; readonly answers: AskAnswers }
  | { readonly status: "skipped"; readonly decidedBy: string }
  /** AU-4: `clientKey` is the send's own key, so a resend answers with the same result. */
  | { readonly status: "replied"; readonly decidedBy: string; readonly clientKey?: string }
  | { readonly status: "timed_out" | "cancelled" };

const BY: Readonly<Record<Resolution["status"], AgentQuestionAnsweredBy>> = {
  answered: "member",
  skipped: "member",
  replied: "member",
  timed_out: "timeout",
  cancelled: "run_ended",
};

/**
 * Resolves a pending row (locked, as are its thread and run): the row, the hint, the audit
 * record and the metric. Returns the resolved row and its `ask.resolved` event, which the caller
 * appends (alone, or as the event of the run's transition back to `running`).
 */
export async function resolveQuestionRow(
  tx: KaijuTx,
  row: QuestionRow,
  resolution: Resolution,
): Promise<{ readonly row: QuestionRow; readonly event: NewRunEvent }> {
  const decidedBy = "decidedBy" in resolution ? resolution.decidedBy : null;
  const answers = resolution.status === "answered" ? JSON.stringify(resolution.answers) : null;
  const clientKey = resolution.status === "replied" ? (resolution.clientKey ?? null) : null;
  const res = await tx.execute<RawRow>(sql`
    UPDATE agent_questions
       SET status = ${resolution.status}, answered_by = ${BY[resolution.status]},
           decided_by = ${decidedBy}, answers = ${answers}::jsonb, answered_at = now(),
           reply_client_key = ${clientKey}
     WHERE team_id = ${row.teamId} AND id = ${row.id} AND status = 'pending'
     RETURNING ${COLUMNS}`);
  const raw = res.rows[0];
  if (raw === undefined) throw new Error("agent question was not pending");
  const resolved = toRow(raw);
  await notifyHintInTx(tx, { kind: "ask", id: row.id });
  await auditResolved(tx, resolved);
  recordAgentQuestionResolved(resolved);
  return { row: resolved, event: resolvedEvent(resolved) };
}

const waitedSeconds = (row: QuestionRow) =>
  Math.max(
    0,
    Math.round(((row.answeredAt ?? row.expiresAt).getTime() - row.createdAt.getTime()) / 1000),
  );

export function resolvedEvent(row: QuestionRow): NewRunEvent {
  return {
    type: "ask.resolved",
    payload: {
      question_id: row.id,
      tool_call_id: row.toolCallId,
      status: row.status,
      by: row.answeredBy ?? "kaiju",
      ...(row.reason === null ? {} : { reason: row.reason }),
      ...(row.decidedBy === null ? {} : { decided_by: row.decidedBy }),
      ...(row.answers === null ? {} : { answers: row.answers }),
      ...(row.status === "timed_out" ? { waited_s: waitedSeconds(row) } : {}),
    },
  };
}

/** The `ask.requested` card of a pending row. */
export function requestedEvent(row: QuestionRow): NewRunEvent {
  return {
    type: "ask.requested",
    payload: {
      question_id: row.id,
      tool_call_id: row.toolCallId,
      ...(row.request.title === undefined ? {} : { title: row.request.title }),
      questions: row.request.questions,
      expires_at: row.expiresAt.toISOString(),
    },
  };
}

/** Kaiju's refusals are throttled per run and reason (a looping agent must not flood the log). */
const declinedAudits = new AuditThrottle();

async function auditResolved(tx: KaijuTx, row: QuestionRow): Promise<void> {
  let suppressed: number | undefined;
  if (row.status === "declined") {
    const decision = declinedAudits.take(`${row.teamId}:${row.runId}:${row.reason ?? ""}`);
    if (!decision.record) return;
    suppressed = decision.suppressed > 0 ? decision.suppressed : undefined;
  }
  const answered =
    row.answers === null
      ? undefined
      : Object.values(row.answers).filter((a) => !("skipped" in a)).length;
  await recordAudit(tx, {
    action: "agent_question.resolved",
    actor: row.decidedBy === null ? SYSTEM_ACTOR : { kind: "user", id: row.decidedBy },
    teamId: row.teamId,
    target: {
      questionId: row.id,
      runId: row.runId,
      threadId: row.threadId,
      status: row.status as Exclude<AgentQuestionStatus, "pending">,
      answeredBy: row.answeredBy ?? "kaiju",
      ...(row.reason === null ? {} : { reason: row.reason }),
      ...(row.decidedBy === null ? {} : { decidedBy: row.decidedBy }),
      questions: row.request.questions.length,
      ...(answered === undefined ? {} : { answered }),
      ...(suppressed === undefined ? {} : { suppressed }),
    },
  });
}

/**
 * AU-4: the member's reply text, from the `steer.applied` event written with the question's
 * `ask.resolved` (the message is in the conversation; the row keeps no copy).
 */
async function replyTextOf(tx: KaijuTx, row: QuestionRow): Promise<string> {
  const res = await tx.execute<{ content: string | null }>(sql`
    SELECT s.payload->>'content' AS content
      FROM run_events r
      JOIN run_events s ON s.team_id = r.team_id AND s.run_id = r.run_id
                       AND s.type = 'steer.applied' AND s.seq < r.seq
     WHERE r.team_id = ${row.teamId} AND r.run_id = ${row.runId} AND r.type = 'ask.resolved'
       AND r.payload->>'question_id' = ${row.id}
     ORDER BY s.seq DESC LIMIT 1`);
  return res.rows[0]?.content ?? "";
}

/** The tool's result for a resolved row; undefined while pending or once cancelled (no result). */
export async function resultOf(tx: KaijuTx, row: QuestionRow): Promise<AskUserResult | undefined> {
  switch (row.status) {
    case "pending":
    case "cancelled":
      return undefined;
    case "answered":
      return { status: "answered", answers: row.answers ?? {} };
    case "skipped":
      return { status: "skipped" };
    case "timed_out":
      return { status: "timed_out", waited_s: waitedSeconds(row) };
    case "declined":
      return { status: "declined", reason: row.reason ?? "disabled" };
    case "replied": {
      const text = await replyTextOf(tx, row);
      return text.length > ASK_USER_REPLY_TEXT_MAX
        ? { status: "replied", text: text.slice(0, ASK_USER_REPLY_TEXT_MAX), truncated: true }
        : { status: "replied", text };
    }
  }
}
