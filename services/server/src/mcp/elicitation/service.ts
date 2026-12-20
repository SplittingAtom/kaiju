import { z } from "zod";
import {
  elicitationAnswerSchema,
  isActiveRunStatus,
  type ElicitationAction,
  type ElicitationAnsweredBy,
  type ElicitationContent,
  type ElicitationView,
} from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { AppendError, withAppendTx } from "../../event-stream/append.js";
import { logger } from "../../logger.js";
import { lockRunRow, lockThreadRow } from "../../runs/store.js";
import type { McpPrincipal } from "../decide-types.js";
import { openCallOf } from "../progress.js";
import { verifyProgressTicket, type ProgressClaims } from "../progress-ticket.js";
import { checkContent } from "./form.js";
import { planElicitation } from "./plan.js";
import { readElicitationTimeoutMinutes } from "./settings.js";
import {
  ACTION_OF,
  ELICITATIONS_MAX_PER_RUN,
  countForRun,
  insertAnswered,
  insertPending,
  lockElicitation,
  markDelivered,
  touchPolled,
  resolvePending,
  type ElicitationRow,
  type NewRequest,
} from "./store.js";

/**
 * KOBE-986 (MCP-4): connectors asking the member for input during a tool call.
 *
 * - mcp-proxy, holding a call whose connector answered `input_required`, sends each
 *   `elicitation/create` here under the call's progress ticket (`POST .../elicitations`): the
 *   server decides it ({@link planElicitation}) and either answers at once or shows a card and
 *   answers `pending`; the proxy then polls (`POST .../elicitations/{id}`) until the member, the
 *   timeout or the run's end answers, and retries the call upstream with the answer.
 * - The member answers on the card (`POST /v1/elicitations/{id}`, {@link answerElicitation}).
 *
 * Nothing here reaches the sandbox: the proxy talks to the server with the internal key, and the
 * answer is kept only until the proxy collects it.
 */

export const elicitationCreateSchema = z.strictObject({
  ticket: z.string().min(1).max(4096),
  /** The connector's `{method: "elicitation/create", params}` (checked by planElicitation). */
  request: z.record(z.string(), z.unknown()),
  /** The call's own time left for the member (mcp-proxy's budget). */
  max_wait_ms: z
    .number()
    .int()
    .positive()
    .max(24 * 3_600_000),
});
export type ElicitationCreateBody = z.infer<typeof elicitationCreateSchema>;

export const elicitationPollSchema = z.strictObject({
  ticket: z.string().min(1).max(4096),
  /** The call stopped waiting (Stop, Pi gone, its time ran out): cancel a pending request. */
  cancel: z.literal(true).optional(),
});

/** What the proxy is told: an answer to send upstream, still waiting, or the run is over. */
export type ProxyAnswer =
  | {
      readonly status: "answered";
      readonly action: ElicitationAction;
      readonly by: ElicitationAnsweredBy;
      readonly content?: ElicitationContent;
    }
  | { readonly status: "pending"; readonly id: string; readonly expires_at: string }
  | { readonly status: "ended" }
  | { readonly status: "ticket_invalid" };

export interface ElicitationDeps {
  readonly db: KaijuDb;
  /** The progress ticket key (KOBE-985): the call's proof. */
  readonly key: Buffer;
  readonly now?: () => Date;
}

const nowOf = (deps: ElicitationDeps) => deps.now?.() ?? new Date();

/** The ticket, valid for this sandbox, its member and this connector, and allowing requests. */
function claimsFor(
  deps: ElicitationDeps,
  principal: McpPrincipal,
  connectorId: string,
  ticket: string,
): ProgressClaims | undefined {
  const claims = verifyProgressTicket(deps.key, ticket, nowOf(deps));
  if (
    !claims ||
    claims.sandboxId !== principal.sandboxId ||
    claims.teamId !== principal.teamId ||
    claims.userId !== principal.userId ||
    claims.connectorId !== connectorId ||
    claims.elicitation !== true
  ) {
    logger.warn({ sandboxId: principal.sandboxId, connectorId }, "mcp elicitation: ticket refused");
    return undefined;
  }
  return claims;
}

interface ConnectorFacts {
  readonly name: string;
  readonly url: string;
  readonly linkOrigins: readonly string[];
  readonly enabled: boolean;
}

async function connectorFacts(tx: KaijuTx, id: string): Promise<ConnectorFacts | undefined> {
  const res = await tx.execute<{
    name: string;
    url: string;
    link_origins: string[];
    elicitation_enabled: boolean;
  }>(sql`
    SELECT name, url, link_origins, elicitation_enabled FROM connectors
     WHERE id = ${id} AND deleted_at IS NULL AND status = 'active'`);
  const row = res.rows[0];
  return row === undefined
    ? undefined
    : {
        name: row.name,
        url: row.url,
        linkOrigins: row.link_origins,
        enabled: row.elicitation_enabled,
      };
}

async function callFacts(
  tx: KaijuTx,
  claims: ProgressClaims,
): Promise<{ toolCallId: string | undefined; risk: "read" | "write" | "destructive" }> {
  const toolCallId = await openCallOf(tx, claims);
  if (toolCallId === undefined) return { toolCallId, risk: "write" };
  const res = await tx.execute<{ risk: string | null }>(sql`
    SELECT payload->>'risk' AS risk FROM run_events
     WHERE team_id = ${claims.teamId} AND run_id = ${claims.runId} AND type = 'tool.call'
       AND payload->>'tool_call_id' = ${toolCallId}
     LIMIT 1`);
  const risk = res.rows[0]?.risk;
  return {
    toolCallId,
    risk: risk === "read" || risk === "destructive" ? risk : "write",
  };
}

/** A connector's request during an allowed call: answered at once, or a card the member answers. */
export async function createElicitation(
  deps: ElicitationDeps,
  principal: McpPrincipal,
  connectorId: string,
  body: ElicitationCreateBody,
): Promise<ProxyAnswer> {
  const claims = claimsFor(deps, principal, connectorId, body.ticket);
  if (!claims) return { status: "ticket_invalid" };
  const timeoutMinutes = await readElicitationTimeoutMinutes(deps.db);
  try {
    return await withAppendTx(deps.db, claims.teamId, async (tx) => {
      const connector = await connectorFacts(tx, connectorId);
      const thread = await lockThreadRow(tx, claims.teamId, claims.threadId);
      const run = await lockRunRow(tx, claims.teamId, claims.runId);
      if (
        !connector ||
        !thread ||
        !run ||
        run.threadId !== thread.id ||
        thread.ownerUserId !== claims.userId ||
        !isActiveRunStatus(run.status)
      ) {
        return { status: "ended" as const };
      }
      const call = await callFacts(tx, claims);
      const scheduleId = await scheduleOf(tx, claims);
      const req: NewRequest = {
        teamId: claims.teamId,
        run,
        thread,
        userId: claims.userId,
        sandboxId: claims.sandboxId,
        connectorId,
        connectorName: connector.name,
        toolCallId: call.toolCallId,
        tool: claims.piName,
        risk: call.risk,
        scheduleId,
      };
      const unattended = claims.unattended === true;
      let plan = planElicitation({
        request: body.request,
        connector,
        unattended,
        allowRule: claims.allowRule,
        timeoutMs: timeoutMinutes * 60_000,
        maxWaitMs: body.max_wait_ms,
      });
      // The switch turned off since the call was allowed, or a run that keeps asking.
      if (
        !connector.enabled ||
        (await countForRun(tx, claims.teamId, run.id)) >= ELICITATIONS_MAX_PER_RUN
      ) {
        plan = {
          kind: "answer",
          action: "decline",
          by: "kaiju",
          reason: "unsupported_request",
          mode: "form",
        };
      }
      // Nobody can be asked without the call's card.
      if (plan.kind === "ask" && call.toolCallId === undefined) {
        plan = {
          kind: "answer",
          action: "decline",
          by: "kaiju",
          reason: "not_shown",
          mode:
            plan.card.mode === "url" ? "url" : plan.card.fields.length === 0 ? "confirm" : "form",
        };
      }
      if (plan.kind === "answer") {
        await insertAnswered(
          tx,
          req,
          { action: plan.action, by: plan.by, reason: plan.reason, kind: plan.mode },
          unattended,
        );
        return {
          status: "answered" as const,
          action: plan.action,
          by: plan.by,
          ...(plan.action === "accept" ? { content: {} } : {}),
        };
      }
      const expiresAt = new Date(nowOf(deps).getTime() + plan.waitMs);
      const id = await insertPending(
        tx,
        { ...req, toolCallId: call.toolCallId as string },
        plan.card,
        expiresAt,
      );
      return { status: "pending" as const, id, expires_at: expiresAt.toISOString() };
    });
  } catch (err) {
    if (err instanceof AppendError && err.code === "run_finished") return { status: "ended" };
    throw err;
  }
}

async function scheduleOf(tx: KaijuTx, claims: ProgressClaims): Promise<string | null> {
  const res = await tx.execute<{ schedule_id: string | null }>(sql`
    SELECT t.schedule_id FROM threads t JOIN runs r ON r.team_id = t.team_id AND r.thread_id = t.id
     WHERE t.team_id = ${claims.teamId} AND t.id = ${claims.threadId} AND r.id = ${claims.runId}
       AND r.trigger = 'schedule'`);
  return res.rows[0]?.schedule_id ?? null;
}

/**
 * mcp-proxy asks how a request it is waiting on was answered. A pending request past its time is
 * declined by its timeout (EL-4); one whose run ended is cancelled. An accepted answer is handed
 * over once, then no longer kept.
 */
export async function pollElicitation(
  deps: ElicitationDeps,
  principal: McpPrincipal,
  connectorId: string,
  id: string,
  ticket: string,
  cancel = false,
): Promise<ProxyAnswer> {
  const claims = claimsFor(deps, principal, connectorId, ticket);
  if (!claims) return { status: "ticket_invalid" };
  try {
    return await withAppendTx(deps.db, claims.teamId, async (tx) => {
      const thread = await lockThreadRow(tx, claims.teamId, claims.threadId);
      const run = await lockRunRow(tx, claims.teamId, claims.runId);
      const row = await lockElicitation(tx, claims.teamId, id);
      if (
        !thread ||
        !run ||
        !row ||
        row.runId !== run.id ||
        row.threadId !== thread.id ||
        row.sandboxId !== claims.sandboxId ||
        row.userId !== claims.userId ||
        row.connectorId !== connectorId
      ) {
        return { status: "ticket_invalid" as const };
      }
      if (row.status === "pending") {
        if (!isActiveRunStatus(run.status) || cancel) {
          await resolvePending(tx, thread, run, row, { action: "cancel", by: "run_ended" });
          return { status: "ended" as const };
        }
        if (row.expiresAt.getTime() > nowOf(deps).getTime()) {
          await touchPolled(tx, row, nowOf(deps));
          return {
            status: "pending" as const,
            id: row.id,
            expires_at: row.expiresAt.toISOString(),
          };
        }
        await resolvePending(tx, thread, run, row, { action: "decline", by: "timeout" });
        return { status: "answered" as const, action: "decline" as const, by: "timeout" as const };
      }
      return await deliver(tx, row);
    });
  } catch (err) {
    if (err instanceof AppendError && err.code === "run_finished") return { status: "ended" };
    throw err;
  }
}

async function deliver(tx: KaijuTx, row: ElicitationRow): Promise<ProxyAnswer> {
  const action = ACTION_OF[row.status as Exclude<ElicitationRow["status"], "pending">];
  const content = row.deliveredAt === null && action === "accept" ? (row.content ?? {}) : undefined;
  if (row.deliveredAt === null) await markDelivered(tx, row);
  return {
    status: "answered",
    action,
    by: row.answeredBy ?? "kaiju",
    ...(content === undefined ? {} : { content }),
  };
}

export class ElicitationError extends Error {
  constructor(
    readonly code:
      "not_found" | "already_answered" | "expired" | "run_not_active" | "invalid_answer",
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "ElicitationError";
  }
}

const notFound = () =>
  new ElicitationError("not_found", 404, "There is no such request for you to answer.");

/**
 * The run's member answers a request on its card (EL-4: before it expires; an accepted form must
 * fit its fields; a URL-mode or confirm-only accept carries no content). Anyone else: 404.
 */
export async function answerElicitation(
  deps: Pick<ElicitationDeps, "db" | "now">,
  actor: { readonly teamId: string; readonly userId: string },
  id: string,
  body: unknown,
): Promise<ElicitationView> {
  const parsed = elicitationAnswerSchema.safeParse(body);
  if (!parsed.success) {
    throw new ElicitationError(
      "invalid_answer",
      400,
      "Send action (accept, decline or cancel) and, to accept a form, content.",
    );
  }
  const answer = parsed.data;
  const head = await withTeam(deps.db, actor.teamId, (tx) => lockElicitation(tx, actor.teamId, id));
  if (head === undefined || head.userId !== actor.userId) throw notFound();
  const result = await withAppendTx(deps.db, actor.teamId, async (tx) => {
    const thread = await lockThreadRow(tx, actor.teamId, head.threadId);
    const run = await lockRunRow(tx, actor.teamId, head.runId);
    const row = await lockElicitation(tx, actor.teamId, id);
    if (!thread || !run || !row || row.userId !== actor.userId) throw notFound();
    if (row.status !== "pending") {
      throw new ElicitationError("already_answered", 409, "This request was already answered.");
    }
    if (!isActiveRunStatus(run.status)) {
      await resolvePending(tx, thread, run, row, { action: "cancel", by: "run_ended" });
      return { kind: "run_ended" as const };
    }
    if (row.expiresAt.getTime() <= (deps.now?.() ?? new Date()).getTime()) {
      await resolvePending(tx, thread, run, row, { action: "decline", by: "timeout" });
      return { kind: "expired" as const };
    }
    let content: ElicitationContent | undefined;
    if (answer.action === "accept") {
      const fields = row.request.fields ?? [];
      if (row.mode === "url" || fields.length === 0) {
        if (answer.content !== undefined && Object.keys(answer.content).length > 0) {
          throw new ElicitationError("invalid_answer", 400, "This request takes no answers.");
        }
        content = {};
      } else {
        const checked = checkContent(fields, answer.content ?? {});
        if (!checked.ok) {
          throw new ElicitationError(
            "invalid_answer",
            400,
            "Some answers are missing or do not fit the form.",
          );
        }
        content = checked.content;
      }
    }
    await resolvePending(tx, thread, run, row, {
      action: answer.action,
      by: "member",
      decidedBy: actor.userId,
      ...(content === undefined ? {} : { content }),
    });
    return { kind: "answered" as const, row };
  });
  if (result.kind === "run_ended") {
    throw new ElicitationError("run_not_active", 409, "The run ended before you answered.");
  }
  if (result.kind === "expired") {
    throw new ElicitationError("expired", 409, "This request timed out and was declined.");
  }
  return {
    elicitation_id: id,
    status:
      answer.action === "accept"
        ? "accepted"
        : answer.action === "decline"
          ? "declined"
          : "cancelled",
    by: "member",
    expires_at: result.row.expiresAt.toISOString(),
  };
}
