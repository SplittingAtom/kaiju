import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import type { AgentDraftToolFrame, AgentDraftToolResultFrame } from "@kaiju/protocol/sandbox-wire";
import { toolsError } from "./channel.js";
import { PendingRequests } from "./pending-requests.js";

/**
 * Routes the agent draft tools' kaiju-tools requests to the server and its answers back
 * (KOBE-1034, agent-draft-agent-frames.ts `agent.draft_tool`, `agent.draft_tool_result`). Nothing
 * is pushed first: the call is its input, and the agent draft lives in Kaiju's database. Same
 * rules as the other brokers: wire ids are minted here, the frame carries the run and thread the
 * agent knows, every pending request is answered exactly once (a run that ends fails its calls),
 * and anything that prevents an answer is an error (fail closed).
 */
export const MAX_PENDING_AGENT_DRAFT_TOOLS = 16;
export const MAX_PENDING_AGENT_DRAFT_TOOLS_PER_THREAD = 4;

type DraftToolRequest = Extract<KaijuToolsRequest, { op: "agent.draft_tool" }>;

export interface AgentDraftToolBrokerDeps {
  /** Send a frame now; false when the wire is not ready. */
  readonly send: (frame: AgentDraftToolFrame) => boolean;
}

export class AgentDraftToolBroker {
  readonly #deps: AgentDraftToolBrokerDeps;
  readonly #pending = new PendingRequests({
    prefix: "at",
    max: MAX_PENDING_AGENT_DRAFT_TOOLS,
    maxPerThread: MAX_PENDING_AGENT_DRAFT_TOOLS_PER_THREAD,
  });

  constructor(deps: AgentDraftToolBrokerDeps) {
    this.#deps = deps;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  request(
    threadId: string,
    runId: string | undefined,
    request: DraftToolRequest,
    reply: (response: KaijuToolsResponse) => void,
  ): void {
    if (runId === undefined) {
      reply(toolsError(request.id, "not_allowed", "no active run on this thread"));
      return;
    }
    const requestId = this.#pending.add(threadId, runId, request.id, reply);
    if (requestId === undefined) {
      reply(toolsError(request.id, "unavailable", "too many agent draft calls in flight"));
      return;
    }
    const { id: _id, op: _op, ...call } = request;
    const frame = {
      v: 1,
      type: "agent.draft_tool",
      request_id: requestId,
      run_id: runId,
      thread_id: threadId,
      ...call,
    } as AgentDraftToolFrame;
    if (!this.#deps.send(frame)) {
      this.#pending.fail(requestId, "unavailable", "Kaiju server not reachable");
    }
  }

  /** `agent.draft_tool_result` from the server; false when nothing waits for it. */
  onResult(frame: AgentDraftToolResultFrame): boolean {
    const pending = this.#pending.take(frame.request_id);
    if (pending === undefined) return false;
    const { v: _v, type: _type, request_id: _request, ...body } = frame;
    pending.reply({ id: pending.extensionId, ...body });
    return true;
  }

  failAll(message: string): void {
    this.#pending.failAll(message);
  }

  failRun(runId: string, message: string): void {
    this.#pending.failRun(runId, message);
  }

  failThread(threadId: string, message: string): void {
    this.#pending.failThread(threadId, message);
  }
}
