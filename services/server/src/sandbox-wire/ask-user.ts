import {
  ASK_POLL_HOLD_MS,
  ASK_USER_TOOL,
  CAPABILITY_ASK_USER,
  type AskUserResult,
} from "@kaiju/protocol";
import {
  type AskCreateFrame,
  type AskPollFrame,
  type ServerToSandboxFrame,
} from "@kaiju/protocol/sandbox-wire";
import type { KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import {
  cancelQuestionOfCall,
  createQuestion,
  pollQuestion,
  questionPending,
  type QuestionAnswer,
  type QuestionCaller,
} from "../agent-questions/service.js";
import { QuestionWaiters } from "../agent-questions/waiters.js";
import type { GateRefusal, InFlight, ToolFrameSpec } from "./gated-frame.js";
import type { NestedChecks } from "./nested-checks.js";
import type { SandboxTarget } from "./types.js";

/**
 * `ask.create` and `ask.poll` (KOBE-1169, AU-B; protocol `sandbox-wire/ask-frames.ts`) on one
 * connection, behind hello capability `ask_user`.
 *
 * - `ask.create` passes the gate with the policy check's allowance (`check`: idempotent on run and
 *   tool call) and records the question (`agent-questions/service.ts`). One asked by a script that
 *   has ended (KOBE-1076) is refused, or cancelled when the script ended while it was written.
 * - `ask.poll` passes with `stored`: the question row its create stored must be this run's, this
 *   tool call's, this thread's and this member's (checked in {@link pollQuestion}), so a poll
 *   after a reconnect, which drops the connection's allowances, still finds its question (AU-2).
 *   It is held up to {@link ASK_POLL_HOLD_MS}: woken by the bus hint `ask:<id>` and re-checking
 *   every {@link RECHECK_MS}, answering at once when the question resolves.
 */

/** A held poll re-reads its question this often even without a hint. */
export const RECHECK_MS = 5_000;

/** Used when the wire was built without waiters (tests): every held poll re-checks on its own. */
const UNHINTED = new QuestionWaiters();

export interface AskUserConnection {
  readonly db: KaijuDb;
  readonly target: SandboxTarget;
  readonly waiters?: QuestionWaiters;
  /** Ends held polls when the connection closes (nothing is sent then). */
  readonly signal: AbortSignal;
  readonly inFlight: InFlight;
  /** Whether the script that made this `ask_user` call has ended (`nested-checks.ts`). */
  readonly nested: Pick<NestedChecks, "askEnded">;
  readonly log: Pick<Logger, "error" | "warn">;
  /** How long a poll is held (tests shorten it). */
  readonly holdMs?: number;
  send(frame: ServerToSandboxFrame): boolean;
}

type Out =
  | {
      readonly ok: true;
      readonly op: "ask_waiting";
      readonly question_id: string;
      readonly expires_at: string;
    }
  | {
      readonly ok: true;
      readonly op: "ask_result";
      readonly question_id: string;
      readonly result: AskUserResult;
    }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

const failed = (code: string, message: string): Out => ({ ok: false, error: { code, message } });

function outOf(answer: QuestionAnswer): Out {
  switch (answer.kind) {
    case "waiting":
      return {
        ok: true,
        op: "ask_waiting",
        question_id: answer.questionId,
        expires_at: answer.expiresAt.toISOString(),
      };
    case "result":
      return { ok: true, op: "ask_result", question_id: answer.questionId, result: answer.result };
    case "failed":
      return failed(answer.code, answer.message);
  }
}

function refusalOut(refusal: GateRefusal): Out {
  switch (refusal.stage) {
    case "capability":
      return failed("not_allowed", "This sandbox did not announce ask_user.");
    case "ended":
      return failed("not_allowed", "The run has ended, so nobody can answer the question.");
    case "verdict":
      return failed(
        "not_allowed",
        refusal.verdict === "input_mismatch"
          ? "The questions differ from the call that was allowed."
          : "This tool call was not allowed for ask_user.",
      );
    case "busy":
      return failed("storage_failed", "Too many questions are being sent at once. Try again.");
  }
}

const callerOf = (c: AskUserConnection, frame: AskCreateFrame | AskPollFrame): QuestionCaller => ({
  teamId: c.target.teamId,
  userId: c.target.userId,
  runId: frame.run_id,
  threadId: frame.thread_id,
  toolCallId: frame.tool_call_id,
  ...(c.target.evalThreadId === undefined ? {} : { evalSandbox: true }),
});

const SCRIPT_ENDED = failed(
  "not_allowed",
  "The script that asked has ended, so nobody waits for the answer.",
);

/**
 * Records the question unless its script ended. The script's end cancels the question it finds
 * (`connection.ts`); the check after the write covers an end that came before the row was there.
 */
async function createUnlessEnded(c: AskUserConnection, frame: AskCreateFrame): Promise<Out> {
  const ended = () => c.nested.askEnded(frame.run_id, frame.tool_call_id);
  if (ended()) return SCRIPT_ENDED;
  const caller = callerOf(c, frame);
  const answer = await createQuestion({ db: c.db }, caller, frame.input);
  if (answer.kind !== "waiting" || !ended()) return outOf(answer);
  await cancelQuestionOfCall(c.db, caller);
  return SCRIPT_ENDED;
}

/** The gate's spec for `ask.create`. */
export function askCreateSpec(c: AskUserConnection): ToolFrameSpec<AskCreateFrame, "check"> {
  const answer = (frame: AskCreateFrame, out: Out) =>
    c.send({ v: 1, type: "ask.create_result", request_id: frame.request_id, ...out });
  return {
    capabilities: [CAPABILITY_ASK_USER],
    allowance: "check",
    tool: ASK_USER_TOOL,
    inFlight: c.inFlight,
    refuse(frame, refusal) {
      if (refusal.stage === "verdict") {
        c.log.warn(
          { run_id: frame.run_id, verdict: refusal.verdict, security: true },
          "ask.create refused",
        );
      }
      answer(frame, refusalOut(refusal));
    },
    act(frame) {
      return createUnlessEnded(c, frame)
        .catch((err: unknown) => {
          c.log.error({ err, run_id: frame.run_id }, "ask.create failed");
          return failed("storage_failed", "The question could not be recorded. Try again.");
        })
        .then((out) => answer(frame, out));
    },
  };
}

/** The gate's spec for `ask.poll`, held until a result or {@link ASK_POLL_HOLD_MS}. */
export function askPollSpec(c: AskUserConnection): ToolFrameSpec<AskPollFrame, "stored"> {
  const answer = (frame: AskPollFrame, out: Out) =>
    c.send({ v: 1, type: "ask.poll_result", request_id: frame.request_id, ...out });
  return {
    capabilities: [CAPABILITY_ASK_USER],
    allowance: "stored",
    inFlight: c.inFlight,
    refuse(frame, refusal) {
      answer(frame, refusalOut(refusal));
    },
    act(frame) {
      return heldPoll(c, frame)
        .then((a) => (a === undefined ? undefined : outOf(a)))
        .catch((err: unknown) => {
          c.log.error({ err, run_id: frame.run_id }, "ask.poll failed");
          return failed("storage_failed", "The question could not be read. Try again.");
        })
        .then((out) => {
          if (out !== undefined) answer(frame, out);
        });
    },
  };
}

/** One poll: a result at once, or held while the question waits. Undefined once the connection closed. */
async function heldPoll(
  c: AskUserConnection,
  frame: AskPollFrame,
): Promise<QuestionAnswer | undefined> {
  const caller = callerOf(c, frame);
  const id = frame.question_id;
  const deps = { db: c.db };
  const waiters = c.waiters ?? UNHINTED;
  const holdUntil = Date.now() + (c.holdMs ?? ASK_POLL_HOLD_MS);
  let answer = await pollQuestion(deps, caller, id, true);
  while (answer.kind === "waiting") {
    const left = holdUntil - Date.now();
    if (left <= 0) return answer;
    const toExpiry = Math.max(0, answer.expiresAt.getTime() - Date.now()) + 50;
    await waiters.wait(id, Math.min(left, RECHECK_MS, toExpiry), c.signal);
    if (c.signal.aborted) return undefined;
    const state = await questionPending(c.db, caller.teamId, id);
    if (state.pending && (state.expiresAt?.getTime() ?? 0) > Date.now()) continue;
    answer = await pollQuestion(deps, caller, id, false);
  }
  return answer;
}
