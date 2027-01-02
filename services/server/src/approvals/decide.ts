import {
  ALWAYS_ASK_TOOLS,
  canonicalJson,
  isActiveRunStatus,
  isSharedFileTool,
  parseMcpToolName,
  type ActorContext,
  type ApprovalResolutionBody,
  type ToolDescriptor,
} from "@kaiju/protocol";
import { signApproval } from "@kaiju/protocol/node";
import { eq, sql, users, withTeam, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { insertUserAllowRule, type ApprovedCall } from "../policy/remember.js";
import { ALWAYS_ASKS_MESSAGE } from "../policy/patterns.js";
import { readTeamRememberLimits } from "../policy/remember-limits-store.js";
import { isViewedFileAsk, VIEWED_FILE_NOT_REMEMBERED } from "../policy/viewed-file-guard.js";
import { isKaijuAdminAsk, KAIJU_ADMIN_NOT_REMEMBERED } from "../policy/kaiju-admin-guard.js";
import { lockRunRow, lockThreadRow } from "../runs/store.js";
import { notifyHintInTx } from "../sandbox-wire/bus.js";
import { WIRE_DEFAULTS } from "../sandbox-wire/constants.js";
import { ApprovalError, type ApprovalContext } from "./context.js";
import { resumeIfNoneWaiting } from "./expiry.js";
import { auditExpiredApprovals, expireRunApprovalsInTx } from "./run-end.js";
import { listApprovals, loadApproval, type ApprovalRow } from "./store.js";
import { viewOf, type ApprovalView } from "./view.js";
import { saveAskedAnyway } from "./remember-options.js";
import { parseCanonicalInput } from "./canonical-input.js";

/** A connection not touched for this long has lost its replica (the wire's `staleConnectionMs`). */
const STALE_CONNECTION_SECONDS = WIRE_DEFAULTS.staleConnectionMs / 1000;

/**
 * `POST /v1/approvals/{id}` (§6.1, D29): the run's user allows or denies a pending approval.
 *
 * - **Who:** only the run's user (the thread owner whose sandbox and credentials run the call;
 *   D8 gives no role the power to consent for someone else, and site admins can't read team
 *   content). Anyone else gets 404, as for a thread they can't see.
 * - **Allow** signs `HMAC(team, run, tool_call_id, tool, token expiry, canonical input)` with the
 *   site's approval key (`@kaiju/protocol` approval.ts), over the canonical input stored when the
 *   approval was requested — the exact bytes the sandbox asked about. Built-in and kaiju tools have
 *   no downstream verifier (the `policy.result` is the authorisation), so their approval is marked
 *   used at once; MCP approvals stay consumable once, by the MCP proxy (KOBE-58).
 * - **Remember** (allow only) writes a user allow rule for exactly this tool (`insertUserAllowRule`,
 *   KOBE-35; scopes KOBE-289) in the same transaction, from the approval's own tool, input, thread
 *   and run, under the team's remember limits; it lifts future risk-class and mode prompts in
 *   interactive runs, never an ask or deny rule.
 * - One transaction: thread → run → approval locks, decision, `approval.resolved`, run back to
 *   `running` when nothing else waits, bus hint, audit last.
 */
/**
 * A write into the project's shared state: a `remember` into project memory (KOBE-156) or a
 * `commit_project` (KOBE-579; `propose_project_file` was removed in WS-7), and the agent's shared
 * file tools (KOBE-1211). The server does it only
 * against its approval, which it verifies and consumes itself.
 */
export function isProjectWrite(tool: string, input: unknown): boolean {
  // KOBE-767 (review M2): an agent's commit to a Repo is approved as its own subject.
  if (tool === "commit_project" || tool === "commit_repo") return true;
  if (isSharedFileTool(tool)) return true;
  return (
    tool === "remember" &&
    typeof input === "object" &&
    input !== null &&
    (input as { scope?: unknown }).scope === "project"
  );
}

export async function decideApproval(
  ctx: ApprovalContext,
  actor: ActorContext,
  approvalId: string,
  body: ApprovalResolutionBody,
): Promise<ApprovalView> {
  const keys = ctx.keys;
  if (!keys) {
    throw new ApprovalError(
      "approvals_unavailable",
      503,
      "Approvals are not configured on this server.",
    );
  }
  if (body.remember !== undefined && body.decision !== "allow") {
    throw new ApprovalError("invalid_remember", 400, "Only an approval can be remembered.");
  }
  const teamId = actor.team_id;
  const notFound = () =>
    new ApprovalError("approval_not_found", 404, "No pending approval with that id.");
  const head = await withTeam(ctx.db, teamId, (tx) => loadApproval(tx, teamId, approvalId));
  if (head?.userId !== actor.user_id) throw notFound();
  // KOBE-767 (review M2): a push to an external git host is approved each time, never remembered.
  if (body.remember !== undefined && head.tool === "commit_repo") {
    throw new ApprovalError(
      "invalid_remember",
      400,
      "A commit to a Repo is approved each time; it can't be remembered.",
    );
  }
  if (body.remember !== undefined && ALWAYS_ASK_TOOLS.includes(head.tool)) {
    throw new ApprovalError("invalid_remember", 400, ALWAYS_ASKS_MESSAGE);
  }
  const askedAnyway = body.remember === undefined ? null : saveAskedAnyway(head);
  if (askedAnyway !== null) throw new ApprovalError("remember_not_allowed", 403, askedAnyway);
  // The server's own descriptor of the approved tool (KOBE-289): risk and source decide which
  // remember choices are allowed. Resolved outside the transaction (the registry reads on its own).
  const rememberTool =
    body.remember === undefined ? undefined : await ctx.registry.resolve(teamId, head.tool);
  const result = await withAppendTx(ctx.db, teamId, async (tx) => {
    const thread = await lockThreadRow(tx, teamId, head.threadId);
    const run = await lockRunRow(tx, teamId, head.runId);
    const row = await loadApproval(tx, teamId, approvalId, { lock: true });
    if (!thread || !run || !row || row.userId !== actor.user_id) throw notFound();
    if (row.status !== "pending") {
      throw new ApprovalError("approval_resolved", 409, `This approval is already ${row.status}.`);
    }
    const now = ctx.now();
    if (now >= row.expiresAt) {
      throw new ApprovalError("approval_expired", 409, "This approval request has expired.");
    }
    if (!isActiveRunStatus(run.status)) {
      throw new ApprovalError("run_not_active", 409, "The run has ended.");
    }
    // Only the connection that asked can deliver the answer (KOBE-37 review): with it gone, an
    // allow would sit unused while the sandbox was told "deny". Expire it instead (committed),
    // then refuse.
    if (!(await askerConnected(tx, teamId, row.userId, row.connectionId))) {
      const expired = await expireRunApprovalsInTx(tx, teamId, run.id, "run_interrupted", row.id);
      await resumeIfNoneWaiting(tx, thread, run, row.id, expired);
      await auditExpiredApprovals(tx, teamId, expired);
      return { unavailable: true as const };
    }
    let ruleId: string | undefined;
    if (body.decision === "allow") {
      if (body.remember !== undefined) {
        const call = approvedCall(row, rememberTool);
        ruleId = await remember(tx, actor, call, body, now);
      }
      await allowRowInTx(tx, keys, actor, row, now, { ruleId });
    } else {
      await tx.execute(sql`
        UPDATE approvals
           SET status = 'denied', cause = 'user', decided_by = ${actor.user_id},
               decided_at = ${now.toISOString()}
         WHERE team_id = ${teamId} AND id = ${row.id}`);
      await resolvedInTx(tx, actor, row, "deny", {});
    }
    await resumeIfNoneWaiting(tx, thread, run, row.id, true);
    const decided = await loadApproval(tx, teamId, row.id);
    if (!decided) throw notFound();
    return viewOf(decided);
  });
  if ("unavailable" in result) {
    throw new ApprovalError(
      "approval_unavailable",
      409,
      "The workspace that asked is no longer connected, so this request expired. The tool did not run.",
    );
  }
  return result;
}

/** The asking connection is still the sandbox's open, live one (`sandbox_connections`). */
export async function askerConnected(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  connectionId: string,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT true AS ok FROM sandbox_connections
     WHERE team_id = ${teamId} AND user_id = ${userId} AND connection_id = ${connectionId}
       AND closed_at IS NULL AND last_seen_at > now() - make_interval(secs => ${STALE_CONNECTION_SECONDS})`);
  return res.rows.length === 1;
}

/** The approved call as the server stored it (tool from the registry, input from the row). */
function approvedCall(row: ApprovalRow, tool: ToolDescriptor | undefined): ApprovedCall {
  // KOBE-493: a viewed-file ask is asked again whatever is remembered.
  if (isViewedFileAsk(row.reasons)) {
    throw new ApprovalError("remember_not_allowed", 403, VIEWED_FILE_NOT_REMEMBERED);
  }
  // KOBE-619: a Kaiju admin change is asked every time.
  if (isKaijuAdminAsk(row.reasons)) {
    throw new ApprovalError("remember_not_allowed", 403, KAIJU_ADMIN_NOT_REMEMBERED);
  }
  if (tool === undefined || tool.name !== row.tool) {
    throw new ApprovalError(
      "remember_not_allowed",
      403,
      "This tool can't be remembered; allow it without remembering.",
    );
  }
  return {
    tool,
    input: parseCanonicalInput(row),
    threadId: row.threadId,
    runId: row.runId,
  };
}

/** The member's stored time zone (KOBE-289), for "until end of today"; null = UTC. */
async function storedTimeZone(tx: KaijuTx, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, userId));
  return row?.timeZone ?? null;
}

async function remember(
  tx: KaijuTx,
  actor: ActorContext,
  call: ApprovedCall,
  body: ApprovalResolutionBody,
  now: Date,
): Promise<string> {
  const limits = (await readTeamRememberLimits(tx, actor.team_id)).effective;
  const result = await insertUserAllowRule(tx, {
    teamId: actor.team_id,
    userId: actor.user_id,
    call,
    remember: body.remember,
    limits,
    timeZone: await storedTimeZone(tx, actor.user_id),
    now,
    actor: { kind: "user", id: actor.user_id },
  });
  if (result.ok) return result.rule.id;
  switch (result.error) {
    case "glob_too_broad":
      throw new ApprovalError(
        "glob_too_broad",
        400,
        `A remembered approval names exactly this tool (${call.tool.name}).`,
      );
    case "too_many_rules":
      throw new ApprovalError("too_many_rules", 409, "You have too many remembered approvals.");
    case "remember_not_allowed":
      throw new ApprovalError(
        "remember_not_allowed",
        403,
        "Your team doesn't allow remembering this approval that way. Allow it without remembering.",
      );
    case "thread_not_live":
      throw new ApprovalError(
        "remember_not_allowed",
        403,
        "This conversation is archived or no longer open to you, so it can't be remembered for it. Allow it without remembering.",
      );
    case "exact_unavailable":
      throw new ApprovalError(
        "exact_unavailable",
        400,
        "This action can't be pinned exactly (its input is too long or has no arguments).",
      );
    default:
      throw new ApprovalError("invalid_remember", 400, "Check the remember rule.");
  }
}

/**
 * Allows one pending approval inside the deciding transaction (shared with "Approve all
 * waiting"): signs `HMAC(team, run, tool_call_id, tool, token expiry, canonical input)` over the
 * stored canonical input, marks it allowed (spent at once for sandbox-enforced tools), appends
 * `approval.resolved`, wakes the waiting broker and audits `approval.decided`. The caller has
 * locked thread, run and approval and checked it is pending, live and the caller's own.
 */
export async function allowRowInTx(
  tx: KaijuTx,
  keys: NonNullable<ApprovalContext["keys"]>,
  actor: ActorContext,
  row: ApprovalRow,
  now: Date,
  options: { readonly ruleId?: string | undefined; readonly approveAll?: boolean },
): Promise<void> {
  const input = parseCanonicalInput(row);
  // The stored text is canonical by construction; never sign anything else.
  if (canonicalJson(input) !== row.inputCanonical) {
    throw new Error(`approval ${row.id}: stored input is not canonical`);
  }
  const token = signApproval({
    key: keys.current,
    approval_id: row.id,
    team_id: actor.team_id,
    run_id: row.runId,
    tool_call_id: row.toolCallId,
    tool: row.tool,
    input,
    now,
  });
  // Sandbox-enforced tools are spent by the decision itself. Two are enforced again by the
  // server and verified-and-consumed there: MCP calls (the proxy) and project writes (project
  // `remember`, the memory handler, KOBE-156; `commit_project`,
  // KOBE-579).
  const usedNow = parseMcpToolName(row.tool) === undefined && !isProjectWrite(row.tool, input);
  await tx.execute(sql`
    UPDATE approvals
       SET status = 'allowed', cause = 'user', decided_by = ${actor.user_id},
           decided_at = ${now.toISOString()}, token_kid = ${token.kid},
           token_expires_at = ${token.expires_at}, input_hmac = ${token.mac},
           consumed_at = ${usedNow ? now.toISOString() : null},
           remembered = ${options.ruleId !== undefined}
     WHERE team_id = ${actor.team_id} AND id = ${row.id}`);
  await resolvedInTx(tx, actor, row, "allow", options);
}

/** `approval.resolved`, the broker's wake-up hint and `approval.decided`, for one decision. */
async function resolvedInTx(
  tx: KaijuTx,
  actor: ActorContext,
  row: ApprovalRow,
  decision: "allow" | "deny",
  options: { readonly ruleId?: string | undefined; readonly approveAll?: boolean },
): Promise<void> {
  const ruleId = options.ruleId;
  await appendRunEventsInTx(tx, actor.team_id, row.runId, [
    {
      type: "approval.resolved",
      payload: {
        approval_id: row.id,
        tool_call_id: row.toolCallId,
        decision: decision === "allow" ? "allowed" : "denied",
        cause: "user",
        decided_by: actor.user_id,
        remembered: ruleId !== undefined,
      },
    },
  ]);
  await notifyHintInTx(tx, { kind: "apr", id: row.id });
  await recordAudit(tx, {
    action: "approval.decided",
    teamId: actor.team_id,
    target: {
      approvalId: row.id,
      runId: row.runId,
      toolCallId: row.toolCallId,
      tool: row.tool,
      decision,
      remember: ruleId !== undefined,
      ...(ruleId === undefined ? {} : { ruleId }),
      ...(options.approveAll ? { approveAll: true } : {}),
    },
  });
}

export async function getApproval(
  ctx: ApprovalContext,
  actor: ActorContext,
  approvalId: string,
): Promise<ApprovalView> {
  const row = await withTeam(ctx.db, actor.team_id, (tx) =>
    loadApproval(tx, actor.team_id, approvalId),
  );
  if (row?.userId !== actor.user_id) {
    throw new ApprovalError("approval_not_found", 404, "No approval with that id.");
  }
  return viewOf(row);
}

export async function listMyApprovals(
  ctx: ApprovalContext,
  actor: ActorContext,
  filter: { readonly status?: ApprovalView["status"]; readonly runId?: string },
): Promise<ApprovalView[]> {
  const rows = await withTeam(ctx.db, actor.team_id, (tx) =>
    listApprovals(tx, actor.team_id, actor.user_id, { ...filter, limit: 100 }),
  );
  return rows.map(viewOf);
}
