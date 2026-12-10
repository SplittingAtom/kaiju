import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import type { SkillDraftToolFrame, SkillDraftToolResultFrame } from "@kaiju/protocol/sandbox-wire";
import { toolsError } from "./channel.js";
import { PendingRequests } from "./pending-requests.js";

/**
 * Routes the agent skill draft tools' kaiju-tools requests to the server and its answers back
 * (KOBE-962, skill-draft-agent-frames.ts `skill.draft_tool`, `skill.draft_tool_result`). Nothing
 * is pushed first: the call is its input, and the draft lives in Kaiju's database. Same rules as
 * the other brokers: wire ids are minted here, the frame carries the run and thread the agent
 * knows, every pending request is answered exactly once (a run that ends fails its calls), and
 * anything that prevents an answer is an error (fail closed).
 */
export const MAX_PENDING_DRAFT_TOOLS = 16;
export const MAX_PENDING_DRAFT_TOOLS_PER_THREAD = 4;

type DraftToolRequest = Extract<KaijuToolsRequest, { op: "skill.draft_tool" }>;

export interface SkillDraftToolBrokerDeps {
  /** Send a frame now; false when the wire is not ready. */
  readonly send: (frame: SkillDraftToolFrame) => boolean;
}

export class SkillDraftToolBroker {
  readonly #deps: SkillDraftToolBrokerDeps;
  readonly #pending = new PendingRequests({
    prefix: "dt",
    max: MAX_PENDING_DRAFT_TOOLS,
    maxPerThread: MAX_PENDING_DRAFT_TOOLS_PER_THREAD,
  });

  constructor(deps: SkillDraftToolBrokerDeps) {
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
      reply(toolsError(request.id, "unavailable", "too many skill draft calls in flight"));
      return;
    }
    const { id: _id, op: _op, ...call } = request;
    const frame = {
      v: 1,
      type: "skill.draft_tool",
      request_id: requestId,
      run_id: runId,
      thread_id: threadId,
      ...call,
    } as SkillDraftToolFrame;
    if (!this.#deps.send(frame)) {
      this.#pending.fail(requestId, "unavailable", "Kaiju server not reachable");
    }
  }

  /** `skill.draft_tool_result` from the server; false when nothing waits for it. */
  onResult(frame: SkillDraftToolResultFrame): boolean {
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
