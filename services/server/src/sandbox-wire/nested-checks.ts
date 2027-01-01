import { ASK_USER_TOOL, isSharedFileTool } from "@kaiju/protocol";
import type { PiEventFrame, PolicyCheckFrame } from "@kaiju/protocol/sandbox-wire";
import { remember } from "./connection-limits.js";

/**
 * Tool calls made inside a script (KOBE-1076, docs/ledger/KOBE-1076.md). Pi runs each through the
 * same policy check as any call, naming its parent. When the script ends while such a call still
 * waits (its timeout, a promise nobody awaited, a failed `Promise.all`), the call can never run,
 * and Pi sends no end event for it: only the script's own. Left alone, its approval card would stay
 * open and its expiry an hour later would fail the whole run.
 *
 * So on the end event of a call, everything still waiting under it is settled: its checks are
 * aborted (the broker expires their approvals and the run goes on), later checks naming it are
 * refused, and its `ask_user` questions are reported for cancelling; one whose `ask.create` is
 * still being written, or comes later, is known as ended ({@link NestedChecks.askEnded}). The
 * events come from the sandbox, but they can only end the sandbox's own calls early, never allow one.
 */

/** Ended calls remembered per connection, for a check that arrives after its script's end. */
export const ENDED_CALLS_MAX = 1_024;
/** `ask_user` calls inside scripts remembered per connection (a question waits one at a time). */
const NESTED_ASKS_MAX = 256;

interface Waiting {
  readonly parent: string;
  readonly abort: AbortController;
}

export interface EndedAsk {
  readonly runId: string;
  readonly threadId: string;
  readonly toolCallId: string;
}

/** Calls inside scripts whose approval the server asks after the check, kept per connection. */
const NESTED_SERVER_APPROVED_MAX = 256;

const key = (runId: string, callId: string) => `${runId}:${callId}`;

export class NestedChecks {
  /** Checks waiting for a decision whose call has a parent, by `run_id:request_id`. */
  readonly #waiting = new Map<string, Waiting>();
  readonly #ended = new Set<string>();
  /** `ask_user` calls inside scripts, oldest first. */
  #asks: (EndedAsk & { readonly parent: string })[] = [];
  /** `ask_user` calls whose script ended, by `run_id:tool_call_id`. */
  readonly #endedAsks = new Set<string>();

  /** Shared file calls inside scripts (KOBE-1211), by `run_id:tool_call_id`, oldest first. */
  readonly #serverApproved = new Map<string, Waiting>();

  /**
   * Aborts when the script of this shared file call ends, so its card doesn't outlive it; undefined
   * for a call outside a script.
   */
  scriptSignal(runId: string, toolCallId: string): AbortSignal | undefined {
    return this.#serverApproved.get(key(runId, toolCallId))?.abort.signal;
  }

  /** Whether the check's script has already ended: the call can't run, so it is refused. */
  parentEnded(frame: PolicyCheckFrame): boolean {
    const parent = frame.parent_tool_call_id;
    return parent !== undefined && this.#ended.has(key(frame.run_id, parent));
  }

  /** Whether this `ask_user` call's script has ended: nothing waits for its answer. */
  askEnded(runId: string, toolCallId: string): boolean {
    return this.#endedAsks.has(key(runId, toolCallId));
  }

  /** A check starts waiting; `abort` settles it. */
  started(frame: PolicyCheckFrame, abort: AbortController): void {
    if (frame.parent_tool_call_id === undefined) return;
    const parent = key(frame.run_id, frame.parent_tool_call_id);
    this.#waiting.set(key(frame.run_id, frame.request_id), { parent, abort });
    if (isSharedFileTool(frame.tool)) {
      this.#holdServerApproved(key(frame.run_id, frame.tool_call_id), parent);
    }
    if (frame.tool !== ASK_USER_TOOL) return;
    this.#asks.push({
      parent,
      runId: frame.run_id,
      threadId: frame.thread_id,
      toolCallId: frame.tool_call_id,
    });
    if (this.#asks.length > NESTED_ASKS_MAX) this.#asks.shift();
  }

  #holdServerApproved(call: string, parent: string): void {
    if (this.#serverApproved.has(call)) return;
    this.#serverApproved.set(call, { parent, abort: new AbortController() });
    if (this.#serverApproved.size <= NESTED_SERVER_APPROVED_MAX) return;
    const oldest = this.#serverApproved.entries().next().value;
    if (oldest === undefined) return;
    oldest[1].abort.abort();
    this.#serverApproved.delete(oldest[0]);
  }

  /** The check was answered. */
  answered(frame: PolicyCheckFrame): void {
    this.#waiting.delete(key(frame.run_id, frame.request_id));
  }

  /**
   * A Pi event of a run arrived: on a call's end, aborts every check waiting under it and returns
   * the questions its nested `ask_user` calls may have open. A replayed event changes nothing.
   */
  observe(frame: PiEventFrame): readonly EndedAsk[] {
    const event = frame.event as { readonly type?: unknown; readonly toolCallId?: unknown };
    if (event.type !== "tool_execution_end" || typeof event.toolCallId !== "string") return [];
    const call = key(frame.run_id, event.toolCallId);
    remember(this.#ended, call, ENDED_CALLS_MAX);
    for (const waiting of this.#waiting.values()) {
      if (waiting.parent === call) waiting.abort.abort();
    }
    for (const waiting of this.#serverApproved.values()) {
      if (waiting.parent === call) waiting.abort.abort();
    }
    const asks = this.#asks.filter((a) => a.parent === call);
    if (asks.length > 0) this.#asks = this.#asks.filter((a) => a.parent !== call);
    for (const a of asks) remember(this.#endedAsks, key(a.runId, a.toolCallId), ENDED_CALLS_MAX);
    return asks.map(({ runId, threadId, toolCallId }) => ({ runId, threadId, toolCallId }));
  }
}
