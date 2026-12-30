import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import type {
  AskCreateFrame,
  AskCreateResultFrame,
  AskPollFrame,
  AskPollResultFrame,
} from "@kaiju/protocol/sandbox-wire";
import { toolsError } from "./channel.js";
import { PendingRequests } from "./pending-requests.js";

/**
 * Routes `ask_user`'s kaiju-tools requests to the server and its answers back (KOBE-1170, AU-C;
 * frames `ask.create` / `ask.create_result`, `ask.poll` / `ask.poll_result`). Same rules as
 * {@link ArtifactBroker}: wire ids are minted here, the frame carries the run and thread the agent
 * knows, and every pending request is answered exactly once.
 *
 * One difference: a lost connection (or a wire not ready yet) answers `disconnected`, which the
 * tool retries with backoff (AU-2: the question is a stored row, a new poll finds it after a
 * reconnect). A run or thread ending answers `run_ended`, which the tool does not retry.
 */
export const MAX_PENDING_ASKS = 32;
/** A create and a poll per call; a parallel call is declined `busy` by the server. */
export const MAX_PENDING_ASKS_PER_THREAD = 4;

/** The code a lost or not-yet-ready wire answers with; `ask_user` retries it. */
export const ASK_DISCONNECTED = "disconnected";
export const ASK_RUN_ENDED = "run_ended";

type CreateRequest = Extract<KaijuToolsRequest, { op: "ask.create" }>;
type PollRequest = Extract<KaijuToolsRequest, { op: "ask.poll" }>;

export interface AskBrokerDeps {
  /** Send a frame now; false when the wire is not ready. */
  readonly send: (frame: AskCreateFrame | AskPollFrame) => boolean;
}

export class AskBroker {
  readonly #deps: AskBrokerDeps;
  readonly #pending = new PendingRequests({
    prefix: "aq",
    max: MAX_PENDING_ASKS,
    maxPerThread: MAX_PENDING_ASKS_PER_THREAD,
  });

  constructor(deps: AskBrokerDeps) {
    this.#deps = deps;
  }

  request(
    threadId: string,
    runId: string | undefined,
    request: CreateRequest | PollRequest,
    reply: (response: KaijuToolsResponse) => void,
  ): void {
    if (runId === undefined) {
      reply(toolsError(request.id, ASK_RUN_ENDED, "no active run on this thread"));
      return;
    }
    const requestId = this.#pending.add(threadId, runId, request.id, reply);
    if (requestId === undefined) {
      reply(toolsError(request.id, "unavailable", "too many questions in flight"));
      return;
    }
    const common = {
      v: 1,
      request_id: requestId,
      run_id: runId,
      thread_id: threadId,
      tool_call_id: request.tool_call_id,
    } as const;
    const frame: AskCreateFrame | AskPollFrame =
      request.op === "ask.create"
        ? { ...common, type: "ask.create", tool: request.tool, input: request.input }
        : { ...common, type: "ask.poll", question_id: request.question_id };
    if (!this.#deps.send(frame)) {
      this.#pending.fail(requestId, ASK_DISCONNECTED, "Kaiju server not reachable");
    }
  }

  /** `ask.create_result` / `ask.poll_result`; false when nothing waits for it. */
  onResult(frame: AskCreateResultFrame | AskPollResultFrame): boolean {
    const pending = this.#pending.take(frame.request_id);
    if (pending === undefined) return false;
    const { v: _v, type: _type, request_id: _request, ...body } = frame;
    pending.reply({ id: pending.extensionId, ...body } as KaijuToolsResponse);
    return true;
  }

  /** Connection lost: the server dropped the requests with it; the tool polls again. */
  failAll(message: string): void {
    this.#pending.failAll(message, ASK_DISCONNECTED);
  }

  failRun(runId: string, message: string): void {
    this.#pending.failRun(runId, message, ASK_RUN_ENDED);
  }

  failThread(threadId: string, message: string): void {
    this.#pending.failThread(threadId, message, ASK_RUN_ENDED);
  }
}
