import { approvalModeSchema, type PolicyReason, type RiskClass } from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { Logger } from "pino";
import { AppendError, appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { readApprovalFloor, strictestApprovalMode } from "../policy/approval-floor.js";
import { recordSkippedActionInTx } from "../policy/skipped-actions.js";
import { runsStartedBy } from "../runs/started-by.js";
import { loadApprovalForCall } from "./store.js";
import type { ApprovalVerifier } from "./verify.js";

/**
 * Shared steps of a server-side write that needs the signed approval of exactly one tool call
 * (project `remember`, KOBE-156; `commit_project`, KOBE-579): whether the policy check
 * already got an approval, whether the run may ask a person at all (D32), and the verification and
 * consumption of the approval against the canonical input. The caller owns the order of steps.
 */
export interface CallRef {
  readonly teamId: string;
  readonly userId: string;
  readonly runId: string;
  readonly toolCallId: string;
}

/** Whether an approval row exists for this call already (the policy check may have got it). */
export async function hasApproval(db: KaijuDb, call: CallRef): Promise<boolean> {
  const row = await withTeam(db, call.teamId, (tx) =>
    loadApprovalForCall(tx, call.teamId, call.runId, call.toolCallId),
  );
  return row !== undefined;
}

/** Verifies and consumes the signed approval of this call over exactly `input`; its id. */
export async function consumeApproval(
  verifier: ApprovalVerifier | undefined,
  call: CallRef,
  tool: string,
  input: unknown,
): Promise<string | undefined> {
  if (!verifier) return undefined;
  const check = await verifier.authorize({ ...call, tool, input, enforcementPoint: "server" });
  return check.ok ? check.approvalId : undefined;
}

export const approvalHolds = async (
  ...args: Parameters<typeof consumeApproval>
): Promise<boolean> => (await consumeApproval(...args)) !== undefined;

export type NoPromptCode = "scheduled_run_no_prompt" | "mode_auto_not_allowlisted";

/**
 * Why this run may not ask a person, if it may not (scheduled run or `auto` approval mode). For a save
 * of shared files (`byOrigin`), a run that goes back to a scheduled one is scheduled (KOBE-1212).
 */
export async function noPromptCode(
  db: KaijuDb,
  call: CallRef,
  byOrigin = false,
): Promise<NoPromptCode | undefined> {
  // The effective mode, as the policy check computes it: scheduled runs are `auto`; otherwise the
  // run's mode clamped to the site floor as it is now (the floor may have risen since).
  const { trigger, mode, floor, startedBy } = await withTeam(db, call.teamId, async (tx) => {
    const res = await tx.execute<{ trigger: string; approval_mode: string }>(sql`
      SELECT trigger, approval_mode FROM runs WHERE team_id = ${call.teamId} AND id = ${call.runId}`);
    const run = res.rows[0];
    return {
      trigger: run?.trigger,
      mode: approvalModeSchema.safeParse(run?.approval_mode),
      floor: await readApprovalFloor(tx),
      startedBy: byOrigin
        ? (await runsStartedBy(tx, call.teamId, [call.runId])).get(call.runId)
        : undefined,
    };
  });
  if (trigger === "schedule" || startedBy === "schedule") return "scheduled_run_no_prompt";
  const requested = mode.success ? mode.data : "ask-on-write";
  return strictestApprovalMode(requested, floor) === "auto"
    ? "mode_auto_not_allowlisted"
    : undefined;
}

async function appendDenied(
  tx: KaijuTx,
  call: CallRef,
  tool: string,
  runMaxEvents: number,
  reason: PolicyReason,
  risk: RiskClass,
): Promise<void> {
  // A scheduled run's report lists it (KOBE-178); the insert only takes scheduled runs.
  await recordSkippedActionInTx(tx, {
    teamId: call.teamId,
    runId: call.runId,
    toolCallId: call.toolCallId,
    tool,
    risk,
    reason: reason.code,
  });
  const run = await tx.execute<{ last_seq: number }>(sql`
    SELECT last_seq FROM runs WHERE team_id = ${call.teamId} AND id = ${call.runId}`);
  if ((run.rows[0]?.last_seq ?? runMaxEvents) + 2 > runMaxEvents) return;
  await appendRunEventsInTx(tx, call.teamId, call.runId, [
    {
      type: "policy.denied",
      payload: {
        tool_call_id: call.toolCallId,
        tool,
        reasons: [reason],
      },
    },
  ]);
}

/**
 * The denied write as the same `policy.denied` event the policy check records, and, for a
 * scheduled run, a `run_skipped_actions` row (KOBE-178), which the run report is built from. `why`
 * is the policy's own reason when it denied the call at the last moment (KOBE-1212).
 */
export async function recordDeniedWrite(
  db: KaijuDb,
  log: Pick<Logger, "warn">,
  call: CallRef,
  tool: string,
  runMaxEvents: number,
  why: NoPromptCode | PolicyReason,
  risk: RiskClass = "write",
): Promise<void> {
  const reason: PolicyReason =
    typeof why === "string"
      ? {
          code: why,
          stage: "approval_mode",
          message: "This run does not wait for approvals, so the project write was skipped.",
        }
      : why;
  try {
    await withAppendTx(db, call.teamId, (tx) =>
      appendDenied(tx, call, tool, runMaxEvents, reason, risk),
    );
  } catch (err) {
    if (!(err instanceof AppendError)) {
      log.warn({ err, run_id: call.runId }, "could not record the skipped project write");
    }
  }
}
