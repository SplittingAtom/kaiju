import { z } from "zod";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { TOOL_PROGRESS_MESSAGE_MAX, toolInputSchema } from "@kaiju/protocol";
import { appInputDigest, pinnedInputSchema } from "../apps/input-canonical.js";
import { AppendError, appendRunEventsInTx } from "../event-stream/append.js";
import { logger } from "../logger.js";
import type { McpPrincipal } from "./decide-types.js";
import { callRefSchema, type CallCancelRegistry } from "./call-cancel.js";
import { verifyProgressTicket, type ProgressClaims } from "./progress-ticket.js";

/**
 * KOBE-985 (MCP-3): mcp-proxy's report on a running connector call,
 * `POST /internal/v1/mcp/connectors/{id}/progress {ticket, progress?, total?, message?}`, under
 * the internal key and the calling sandbox's own token. The answer says whether the call's run
 * goes on (`active`) or was stopped, cancelled or ended (`ended`: the proxy cancels the call
 * upstream). A report with `progress` also becomes a `tool.progress` event on the run's stream,
 * on the tool card of the one open call with the ticket's tool and input (mcp-proxy cannot tell
 * which of Pi's calls it serves, as for MCP Apps captures, apps/claim.ts); with none or several,
 * nothing is shown. Nothing is audited: the call's decision already was.
 */
export const progressReportSchema = z.strictObject({
  ticket: z.string().min(1).max(4096),
  progress: z.number().nonnegative().finite().optional(),
  total: z.number().positive().finite().optional(),
  message: z.string().max(TOOL_PROGRESS_MESSAGE_MAX).optional(),
  /** KOBE-1023: the call being reported on, so a cancel Pi sent to another replica is heard. */
  call: callRefSchema.optional(),
});
export type ProgressReportBody = z.infer<typeof progressReportSchema>;

export type ProgressOutcome = "active" | "ended" | "ticket_invalid";

export interface ProgressDeps {
  readonly db: KaijuDb;
  readonly key: Buffer;
  readonly callCancel?: CallCancelRegistry;
  readonly now?: () => Date;
}

export async function reportProgress(
  deps: ProgressDeps,
  principal: McpPrincipal,
  connectorId: string,
  report: ProgressReportBody,
): Promise<ProgressOutcome> {
  const claims = ticketClaims(deps, principal, connectorId, report.ticket);
  if (!claims) {
    logger.warn({ sandboxId: principal.sandboxId, connectorId }, "mcp progress: ticket refused");
    return "ticket_invalid";
  }
  // Pi abandoned this one call (the cancel reached another replica): the holder cancels upstream.
  if (report.call && deps.callCancel?.take(principal.sandboxId, connectorId, report.call)) {
    return "ended";
  }
  try {
    return await withTeam(deps.db, claims.teamId, async (tx) => {
      if (!(await runActive(tx, claims))) return "ended";
      if (report.progress === undefined) return "active";
      const toolCallId = await openCallOf(tx, claims);
      if (toolCallId === undefined) return "active";
      await appendRunEventsInTx(tx, claims.teamId, claims.runId, [
        {
          type: "tool.progress",
          payload: {
            tool_call_id: toolCallId,
            tool: claims.piName,
            progress: report.progress,
            ...(report.total === undefined ? {} : { total: report.total }),
            ...(report.message === undefined || report.message === ""
              ? {}
              : { message: report.message }),
          },
        },
      ]);
      return "active";
    });
  } catch (err) {
    if (err instanceof AppendError && err.code === "run_finished") return "ended";
    throw err;
  }
}

/**
 * The ticket's claims when it is valid, unexpired and names the reporting sandbox, its team and
 * user, and this connector (also KOBE-987's task reports).
 */
export function ticketClaims(
  deps: Pick<ProgressDeps, "key" | "now">,
  principal: McpPrincipal,
  connectorId: string,
  ticket: string,
): ProgressClaims | undefined {
  const claims = verifyProgressTicket(deps.key, ticket, deps.now?.() ?? new Date());
  if (
    !claims ||
    claims.sandboxId !== principal.sandboxId ||
    claims.teamId !== principal.teamId ||
    claims.userId !== principal.userId ||
    claims.connectorId !== connectorId
  ) {
    return undefined;
  }
  return claims;
}

/** The run is still going (a stopped, cancelled, failed or completed run is not). */
export async function runActive(tx: KaijuTx, claims: ProgressClaims): Promise<boolean> {
  const res = await tx.execute<{ status: string }>(sql`
    SELECT status FROM runs
     WHERE team_id = ${claims.teamId} AND id = ${claims.runId} AND thread_id = ${claims.threadId}`);
  const status = res.rows[0]?.status;
  return status === "running" || status === "waiting_approval";
}

/**
 * The one call of the run with the ticket's Pi tool and canonical input that has no result yet;
 * undefined when there is none (Pi's `tool.call` not in yet) or several (identical calls).
 */
export async function openCallOf(tx: KaijuTx, claims: ProgressClaims): Promise<string | undefined> {
  const res = await tx.execute<{ id: string; input: unknown }>(sql`
    SELECT c.payload->>'tool_call_id' AS id, c.payload->'input' AS input
      FROM run_events c
     WHERE c.team_id = ${claims.teamId} AND c.run_id = ${claims.runId} AND c.type = 'tool.call'
       AND c.payload->>'tool' = ${claims.piName}
       AND NOT EXISTS (
         SELECT 1 FROM run_events r
          WHERE r.team_id = ${claims.teamId} AND r.run_id = ${claims.runId}
            AND r.type = 'tool.result'
            AND r.payload->>'tool_call_id' = c.payload->>'tool_call_id')
     LIMIT 16`);
  if (res.rows.length === 0) return undefined;
  const schema = await pinnedInputSchema(tx, claims.connectorId, claims.tool);
  const matching = res.rows.filter((row) => {
    const input = toolInputSchema.safeParse(row.input);
    if (!input.success || "kobe_omitted" in input.data) return false;
    return appInputDigest(schema, input.data) === claims.inputSha256;
  });
  return matching.length === 1 ? matching[0]?.id : undefined;
}
