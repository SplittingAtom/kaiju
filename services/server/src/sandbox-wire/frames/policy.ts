import { type PolicyCheckFrame, type ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { CAPABILITY_FILE_EDITS, builtinToolDescriptor } from "@kaiju/protocol";
import { isSingleUseTool, type AllowedArtifactCalls } from "../../artifacts/allowed.js";
import { POLICY_ANSWERED_MAX, remember } from "../connection-limits.js";
import type { WireContext } from "../context.js";
import type { RunCheck } from "../gated-frame.js";
import { decidePolicyCheck, denyFrame } from "../policy-check.js";
import type { TraceIntake } from "../trace-intake.js";
import type { NestedChecks } from "../nested-checks.js";
import type { SandboxTarget } from "../types.js";

/** What a `policy.check` needs from its connection (KOBE-706: moved out of connection.ts). */
export interface PolicyCheckPort {
  readonly ctx: WireContext;
  readonly target: SandboxTarget;
  readonly sandboxId: string;
  readonly connectionId: string;
  /** Decisions in flight, by `run_id:request_id`. */
  readonly pending: Map<string, AbortController>;
  /** The calls made inside scripts: settled when their script ends (KOBE-1076). */
  readonly nested: NestedChecks;
  /** Answered request keys (a replay must not ask twice). */
  readonly answered: Set<string>;
  readonly allowed: Pick<AllowedArtifactCalls, "record">;
  readonly traces: TraceIntake | undefined;
  hasCapability(name: string): boolean;
  checkToolRun(runId: string, threadId: string, frameType: string): RunCheck;
  /** Whether the run's lease here has ended; undefined without a lease. */
  leaseEnded(runId: string): boolean | undefined;
  takeDeniedToken(runId: string): boolean;
  /**
   * Claims (run, tool call id) durably for a single-use allowance (KOBE-1094): false when the
   * call was answered in the run before (also on another connection, or after eviction).
   */
  claimAnswered(runId: string, toolCallId: string): Promise<boolean>;
  send(frame: ServerToSandboxFrame): boolean;
}

const runEnded = (frame: PolicyCheckFrame) =>
  denyFrame(frame, [], "The run has ended, so the tool call was denied.", "run_not_active");

/**
 * `policy.check`: the server decides every tool call (D-3). One answer per request id; a run that
 * ended while deciding gets a deny whatever the decision was; an allowed call's input is recorded
 * (by hash) before the answer reaches the sandbox, which the tool-frame gate checks later.
 */
export function onPolicyCheck(c: PolicyCheckPort, frame: PolicyCheckFrame): void {
  const check = c.checkToolRun(frame.run_id, frame.thread_id, "policy.check");
  if (check === "violation") return;
  if (check === "ended") {
    c.send(runEnded(frame));
    return;
  }
  if (c.pending.size >= c.ctx.tuning.maxPendingPolicyChecks) {
    c.send(denyFrame(frame, [], "Too many tool calls are waiting for a decision. Try again."));
    return;
  }
  const key = `${frame.run_id}:${frame.request_id}`;
  // One answer per request id, also after it was answered (a replay must not ask twice).
  if (c.pending.has(key) || c.answered.has(key)) return;
  if (c.nested.parentEnded(frame)) {
    remember(c.answered, key, POLICY_ANSWERED_MAX);
    c.send(denyFrame(frame, [], "The script that made this call has ended, so it was denied."));
    return;
  }
  const abort = new AbortController();
  c.nested.started(frame, abort);
  c.pending.set(key, abort);
  c.ctx.metrics.policyChecks += 1;
  let deferred = false;
  void decidePolicyCheck(
    c.ctx.policy,
    {
      ...c.target,
      sandboxId: c.sandboxId,
      connectionId: c.connectionId,
      fileEdits: c.hasCapability(CAPABILITY_FILE_EDITS),
    },
    frame,
    abort.signal,
    (pending) =>
      c.send({
        v: 1,
        type: "policy.pending",
        request_id: frame.request_id,
        run_id: frame.run_id,
        tool_call_id: frame.tool_call_id,
        approval_id: pending.approvalId,
        expires_at: pending.expiresAt,
      }),
    () => c.takeDeniedToken(frame.run_id),
    () => {
      deferred = true;
    },
  )
    .then((decided) => durably(c, frame, decided))
    .then(({ result, used }) => {
      c.pending.delete(key);
      c.nested.answered(frame);
      remember(c.answered, key, POLICY_ANSWERED_MAX);
      // Tool spans get their name from this decision, never from the sandbox (KOBE-274): a denied
      // call's name is model text unless it names a built-in.
      const known = result.decision === "allow" || builtinToolDescriptor(frame.tool) !== undefined;
      c.traces?.noteToolCall(frame.run_id, frame.tool_call_id, known ? frame.tool : undefined);
      // A run that ended while we decided gets a deny, whatever the decision was.
      const ended = c.leaseEnded(frame.run_id);
      if (result.decision === "allow" && ended === false) {
        // D-3: the artifact input the server allowed, by hash, before the call reaches the sandbox.
        // KOBE-579: "a rule allowed it outright" is a positive mark on the allowance; a deferred
        // approval (or no entry at all) means the frame handler must ask (fail closed).
        // KOBE-1094: a single-use call answered before in the run is recorded already used.
        c.allowed.record(frame.run_id, frame.tool_call_id, frame.tool, frame.input, {
          ruleAllowed: !deferred,
          used,
        });
      }
      c.send(ended === true && result.decision === "allow" ? runEnded(frame) : result);
    });
}

type Decided = Awaited<ReturnType<typeof decidePolicyCheck>>;

/**
 * KOBE-1094 (review CR-4): an allowed single-use call is claimed in the database before its answer
 * goes out, so a repeat of its tool call id in the run stays used after the connection's bounded
 * allowances evict it or the sandbox reconnects (the frame is then refused as replayed). A failed
 * claim denies the call (fail closed).
 */
async function durably(
  c: PolicyCheckPort,
  frame: PolicyCheckFrame,
  result: Decided,
): Promise<{ readonly result: Decided; readonly used: boolean }> {
  if (result.decision !== "allow" || !isSingleUseTool(frame.tool)) return { result, used: false };
  try {
    const first = await c.claimAnswered(frame.run_id, frame.tool_call_id);
    return { result, used: !first };
  } catch (err) {
    c.ctx.log.warn({ err, run_id: frame.run_id }, "could not record an answered tool call");
    return {
      result: denyFrame(frame, [], "The tool call could not be recorded, so it was denied."),
      used: false,
    };
  }
}
