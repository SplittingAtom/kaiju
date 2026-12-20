import {
  isActiveRunStatus,
  type ElicitationAction,
  type ElicitationAnsweredBy,
  type ElicitationContent,
  type ElicitationField,
  type ElicitationReason,
} from "@kaiju/protocol";
import { SYSTEM_ACTOR, sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { appendRunEventsInTx, type NewRunEvent } from "../../event-stream/append.js";
import { recordSkippedActionInTx } from "../../policy/skipped-actions.js";
import { otherPendingCount } from "../../approvals/store.js";
import { applyTransition, type RunRow, type ThreadRow } from "../../runs/store.js";
import type { ElicitationCard } from "./plan.js";

/**
 * KOBE-986: the rows of connectors' input requests (`mcp_elicitations`) and what answering one
 * does, inside the caller's transaction: the run's card events, the run waiting like for an
 * approval (`waiting_approval` while any request or approval is pending), the audit record of how
 * it was answered (never the answer), and for unattended runs the member's notification and the
 * run's skipped action.
 */

/** Requests one run may make; past it they are declined (a looping connector must not grow rows). */
export const ELICITATIONS_MAX_PER_RUN = 50;

export type ElicitationStatus = "pending" | "accepted" | "declined" | "cancelled";

export interface ElicitationRow {
  readonly id: string;
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly userId: string;
  readonly sandboxId: string;
  readonly connectorId: string;
  readonly toolCallId: string;
  readonly tool: string;
  readonly mode: "form" | "url";
  readonly request: StoredRequest;
  readonly status: ElicitationStatus;
  readonly answeredBy: ElicitationAnsweredBy | null;
  readonly reason: ElicitationReason | null;
  readonly content: ElicitationContent | null;
  readonly expiresAt: Date;
  readonly deliveredAt: Date | null;
}

/** What a row keeps of the request: the card (and the connector's name), never an answer. */
export interface StoredRequest {
  readonly connector: string;
  readonly message?: string;
  readonly fields?: readonly ElicitationField[];
  readonly url?: string;
  readonly url_domain?: string;
  /** `confirm` for a form without fields. */
  readonly kind: "form" | "confirm" | "url";
}

export const STATUS_OF: Readonly<Record<ElicitationAction, ElicitationStatus>> = {
  accept: "accepted",
  decline: "declined",
  cancel: "cancelled",
};
export const ACTION_OF: Readonly<Record<Exclude<ElicitationStatus, "pending">, ElicitationAction>> =
  { accepted: "accept", declined: "decline", cancelled: "cancel" };

type RawRow = {
  id: string;
  team_id: string;
  run_id: string;
  thread_id: string;
  user_id: string;
  sandbox_id: string;
  connector_id: string;
  tool_call_id: string;
  tool: string;
  mode: "form" | "url";
  request: StoredRequest;
  status: ElicitationStatus;
  answered_by: ElicitationAnsweredBy | null;
  reason: ElicitationReason | null;
  content: ElicitationContent | null;
  expires_at: string | Date;
  delivered_at: string | Date | null;
};

const toRow = (r: RawRow): ElicitationRow => ({
  id: r.id,
  teamId: r.team_id,
  runId: r.run_id,
  threadId: r.thread_id,
  userId: r.user_id,
  sandboxId: r.sandbox_id,
  connectorId: r.connector_id,
  toolCallId: r.tool_call_id,
  tool: r.tool,
  mode: r.mode,
  request: r.request,
  status: r.status,
  answeredBy: r.answered_by,
  reason: r.reason,
  content: r.content,
  expiresAt: new Date(r.expires_at),
  deliveredAt: r.delivered_at === null ? null : new Date(r.delivered_at),
});

/** The row, locked for update (callers lock the thread and run first). */
export async function lockElicitation(
  tx: KaijuTx,
  teamId: string,
  id: string,
): Promise<ElicitationRow | undefined> {
  const res = await tx.execute<RawRow>(sql`
    SELECT id, team_id, run_id, thread_id, user_id, sandbox_id, connector_id, tool_call_id, tool,
           mode, request, status, answered_by, reason, content, expires_at, delivered_at
      FROM mcp_elicitations WHERE team_id = ${teamId} AND id = ${id} FOR UPDATE`);
  const raw = res.rows[0];
  return raw === undefined ? undefined : toRow(raw);
}

/** The run, thread and ids a new row needs. */
export interface NewRequest {
  readonly teamId: string;
  readonly run: RunRow;
  readonly thread: ThreadRow;
  readonly userId: string;
  readonly sandboxId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  /** Pi's tool call the card is shown on; undefined when it could not be found. */
  readonly toolCallId: string | undefined;
  readonly tool: string;
  /** The call's risk class from its `tool.call` (`write` when unknown), for a skipped action. */
  readonly risk: "read" | "write" | "destructive";
  readonly scheduleId: string | null;
}

export async function countForRun(tx: KaijuTx, teamId: string, runId: string): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM mcp_elicitations WHERE team_id = ${teamId} AND run_id = ${runId}`);
  return res.rows[0]?.n ?? 0;
}

const storedOf = (connector: string, card: ElicitationCard): StoredRequest =>
  card.mode === "url"
    ? { connector, kind: "url", message: card.message, url: card.url, url_domain: card.url_domain }
    : {
        connector,
        kind: card.fields.length === 0 ? "confirm" : "form",
        message: card.message,
        fields: card.fields,
      };

/**
 * A pending request and its card (`elicitation.requested`); the run waits (`waiting_approval`)
 * until it is answered. Needs the call's tool card.
 */
export async function insertPending(
  tx: KaijuTx,
  req: NewRequest & { readonly toolCallId: string },
  card: ElicitationCard,
  expiresAt: Date,
): Promise<string> {
  const stored = storedOf(req.connectorName, card);
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO mcp_elicitations (team_id, run_id, thread_id, user_id, sandbox_id, connector_id,
                                  tool_call_id, tool, mode, request, expires_at)
    VALUES (${req.teamId}, ${req.run.id}, ${req.thread.id}, ${req.userId}, ${req.sandboxId},
            ${req.connectorId}, ${req.toolCallId}, ${req.tool}, ${card.mode},
            ${JSON.stringify(stored)}::jsonb, ${expiresAt.toISOString()})
    RETURNING id`);
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error("mcp_elicitations insert returned nothing");
  const event: NewRunEvent = {
    type: "elicitation.requested",
    payload: {
      elicitation_id: id,
      tool_call_id: req.toolCallId,
      tool: req.tool,
      connector: req.connectorName,
      mode: card.mode,
      message: card.message,
      ...(card.mode === "form"
        ? { fields: card.fields }
        : { url: card.url, url_domain: card.url_domain }),
      expires_at: expiresAt.toISOString(),
    },
  };
  if (req.run.status === "running") {
    await applyTransition(tx, req.thread, req.run, "waiting_approval", "approval_requested", event);
  } else {
    await appendRunEventsInTx(tx, req.teamId, req.run.id, [event]);
  }
  return id;
}

/** What answering records besides the row. */
interface Answering {
  readonly action: ElicitationAction;
  readonly by: ElicitationAnsweredBy;
  readonly reason?: ElicitationReason;
  readonly decidedBy?: string;
}

/**
 * A request answered at once (by Kaiju or a rule, no card waited): its row (already delivered,
 * no answer kept), its `elicitation.resolved` on the call's card when there is one, its audit
 * record, and for an unattended run the member's notification and, when declined in a scheduled
 * run, a skipped action (EL-1). One notification per run (the first such answer; the
 * conversation's cards show every one). Returns the row's id.
 */
export async function insertAnswered(
  tx: KaijuTx,
  req: NewRequest,
  answer: Answering & { readonly kind: "form" | "confirm" | "url" },
  unattended: boolean,
): Promise<string> {
  const toolCallId = req.toolCallId ?? `unshown-${crypto.randomUUID()}`;
  const stored: StoredRequest = { connector: req.connectorName, kind: answer.kind };
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO mcp_elicitations (team_id, run_id, thread_id, user_id, sandbox_id, connector_id,
                                  tool_call_id, tool, mode, request, status, answered_by, reason,
                                  expires_at, answered_at, delivered_at)
    VALUES (${req.teamId}, ${req.run.id}, ${req.thread.id}, ${req.userId}, ${req.sandboxId},
            ${req.connectorId}, ${toolCallId}, ${req.tool},
            ${answer.kind === "url" ? "url" : "form"}, ${JSON.stringify(stored)}::jsonb,
            ${STATUS_OF[answer.action]}, ${answer.by}, ${answer.reason ?? null},
            now(), now(), now())
    RETURNING id`);
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error("mcp_elicitations insert returned nothing");
  if (req.toolCallId !== undefined && isActiveRunStatus(req.run.status)) {
    await appendRunEventsInTx(tx, req.teamId, req.run.id, [
      resolvedEvent(id, req.toolCallId, req.tool, req.connectorName, answer),
    ]);
  }
  await auditAnswered(tx, {
    id,
    teamId: req.teamId,
    connectorId: req.connectorId,
    userId: req.userId,
    runId: req.run.id,
    threadId: req.thread.id,
    tool: req.tool,
    kind: answer.kind,
    answer,
  });
  if (unattended) {
    await tx.execute(sql`
      INSERT INTO notifications (team_id, user_id, kind, schedule_id, thread_id, run_id,
                                 elicitation_id)
      VALUES (${req.teamId}, ${req.userId}, 'connector.input.answered', ${req.scheduleId},
              ${req.thread.id}, ${req.run.id}, ${id})
      ON CONFLICT DO NOTHING`);
    if (answer.action === "decline") {
      await recordSkippedActionInTx(tx, {
        teamId: req.teamId,
        runId: req.run.id,
        toolCallId,
        tool: req.tool,
        risk: req.risk,
        reason: "elicitation_declined",
      });
    }
  }
  return id;
}

function resolvedEvent(
  id: string,
  toolCallId: string,
  tool: string,
  connector: string,
  answer: Answering,
): NewRunEvent {
  return {
    type: "elicitation.resolved",
    payload: {
      elicitation_id: id,
      tool_call_id: toolCallId,
      tool,
      connector,
      action: answer.action,
      by: answer.by,
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer.decidedBy === undefined ? {} : { decided_by: answer.decidedBy }),
    },
  };
}

async function auditAnswered(
  tx: KaijuTx,
  a: {
    readonly id: string;
    readonly teamId: string;
    readonly connectorId: string;
    readonly userId: string;
    readonly runId: string;
    readonly threadId: string;
    readonly tool: string;
    readonly kind: "form" | "confirm" | "url";
    readonly answer: Answering;
  },
): Promise<void> {
  await recordAudit(tx, {
    action: "mcp.elicitation.answered",
    // The member who answered; otherwise Kaiju.
    actor:
      a.answer.by === "member" && a.answer.decidedBy !== undefined
        ? { kind: "user", id: a.answer.decidedBy }
        : SYSTEM_ACTOR,
    teamId: a.teamId,
    target: {
      elicitationId: a.id,
      connectorId: a.connectorId,
      userId: a.userId,
      runId: a.runId,
      threadId: a.threadId,
      tool: a.tool,
      mode: a.kind,
      action: a.answer.action,
      answeredBy: a.answer.by,
      ...(a.answer.reason === undefined ? {} : { reason: a.answer.reason }),
      ...(a.answer.decidedBy === undefined ? {} : { decidedBy: a.answer.decidedBy }),
    },
  });
}

/**
 * Answers a pending row (the member, its timeout, or the run ending): the row (an accepted answer
 * kept only until mcp-proxy collects it), the card's `elicitation.resolved`, the run back to
 * `running` when nothing else waits, and the audit record. The thread, run and row are locked.
 */
export async function resolvePending(
  tx: KaijuTx,
  thread: ThreadRow,
  run: RunRow,
  row: ElicitationRow,
  answer: Answering & { readonly content?: ElicitationContent },
): Promise<void> {
  const content = answer.action === "accept" ? (answer.content ?? {}) : null;
  await tx.execute(sql`
    UPDATE mcp_elicitations
       SET status = ${STATUS_OF[answer.action]}, answered_by = ${answer.by},
           reason = ${answer.reason ?? null}, decided_by = ${answer.decidedBy ?? null},
           content = ${content === null ? null : JSON.stringify(content)}::jsonb,
           answered_at = now()
     WHERE team_id = ${row.teamId} AND id = ${row.id}`);
  if (isActiveRunStatus(run.status)) {
    const event = resolvedEvent(row.id, row.toolCallId, row.tool, row.request.connector, answer);
    if (
      run.status === "waiting_approval" &&
      (await otherPendingCount(tx, run.teamId, run.id, row.id)) === 0
    ) {
      await applyTransition(tx, thread, run, "running", "approval_resolved", event);
    } else {
      await appendRunEventsInTx(tx, run.teamId, run.id, [event]);
    }
  }
  await auditAnswered(tx, {
    id: row.id,
    teamId: row.teamId,
    connectorId: row.connectorId,
    userId: row.userId,
    runId: row.runId,
    threadId: row.threadId,
    tool: row.tool,
    kind: row.request.kind,
    answer,
  });
}

/** mcp-proxy collected the answer: it is delivered and no longer kept. */
export async function markDelivered(tx: KaijuTx, row: ElicitationRow): Promise<void> {
  await tx.execute(sql`
    UPDATE mcp_elicitations SET delivered_at = now(), content = NULL
     WHERE team_id = ${row.teamId} AND id = ${row.id}`);
}

/** mcp-proxy is still waiting on this pending request (KOBE-1025: the sweep reads it). */
export async function touchPolled(tx: KaijuTx, row: ElicitationRow, at: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE mcp_elicitations SET proxy_polled_at = ${at.toISOString()}
     WHERE team_id = ${row.teamId} AND id = ${row.id}`);
}
