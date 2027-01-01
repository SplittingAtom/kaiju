import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import type { SharedFilesFrame, SharedFilesResultFrame } from "@kaiju/protocol/sandbox-wire";
import { PushPathError } from "../workspace/sync.js";
import { toolsError } from "./channel.js";
import { PendingRequests } from "./pending-requests.js";

/**
 * The agent side of `save_shared_files` and `delete_shared_files` (KOBE-1211; contract:
 * packages/protocol `shared-file-tools.ts`). kaiju-policy has let the call through. A save first
 * pushes My files, so the server sees the prepared files as they are; then the frame goes out, and
 * its result, which comes only after the person decided, is the tool's. Before answering, the new
 * state of the shared folders is pulled, so the next read finds it: after a refusal because a file
 * changed, the agent has to read that version.
 */
export const MAX_PENDING_SHARED_FILES = 8;
export const MAX_PENDING_SHARED_FILES_PER_THREAD = 4;

export interface SharedFilesBrokerDeps {
  readonly send: (frame: SharedFilesFrame) => boolean;
  /** Push every local change now (WorkspaceSync.pushAll). */
  readonly push: () => Promise<unknown>;
  /** Pull the server's changes now (WorkspaceSync.pullNow). */
  readonly pull: () => Promise<unknown>;
}

type Request = Extract<KaijuToolsRequest, { op: "shared.files" }>;

export class SharedFilesBroker {
  readonly #deps: SharedFilesBrokerDeps;
  readonly #pending = new PendingRequests({
    prefix: "sf",
    max: MAX_PENDING_SHARED_FILES,
    maxPerThread: MAX_PENDING_SHARED_FILES_PER_THREAD,
  });

  constructor(deps: SharedFilesBrokerDeps) {
    this.#deps = deps;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  request(
    threadId: string,
    runId: string | undefined,
    request: Request,
    reply: (response: KaijuToolsResponse) => void,
  ): void {
    if (runId === undefined) {
      reply(toolsError(request.id, "not_allowed", "no active run on this thread"));
      return;
    }
    // Registered before the (slow) push, so a run that ends meanwhile answers it exactly once.
    const requestId = this.#pending.add(threadId, runId, request.id, reply);
    if (requestId === undefined) {
      reply(
        toolsError(
          request.id,
          "too_many_waiting",
          "Too many changes to shared files already wait for the user's approval, maybe in another conversation. Do not try again now: tell the user to answer those cards first. Nothing was changed.",
        ),
      );
      return;
    }
    void this.#run(requestId, threadId, runId, request);
  }

  async #run(requestId: string, threadId: string, runId: string, request: Request) {
    try {
      if (request.tool === "save_shared_files") await this.#deps.push();
    } catch (error) {
      const why =
        error instanceof PushPathError
          ? error.message
          : "the files could not be pushed to the Kaiju server";
      this.#pending.fail(requestId, "not_synced", why);
      return;
    }
    if (!this.#pending.has(requestId)) return; // answered while pushing: send nothing
    const head = {
      v: 1,
      type: "shared_files.change",
      request_id: requestId,
      run_id: runId,
      thread_id: threadId,
      tool_call_id: request.tool_call_id,
    } as const;
    const frame: SharedFilesFrame =
      request.tool === "save_shared_files"
        ? { ...head, tool: request.tool, input: request.input }
        : { ...head, tool: request.tool, input: request.input };
    if (!this.#deps.send(frame)) {
      this.#pending.fail(requestId, "unavailable", "Kaiju server not reachable");
    }
  }

  /** `shared_files.result` from the server; false when nothing waits for it. */
  onResult(frame: SharedFilesResultFrame): boolean {
    if (!this.#pending.has(frame.request_id)) return false;
    void this.#answer(frame);
    return true;
  }

  async #answer(frame: SharedFilesResultFrame): Promise<void> {
    // The change is decided already: a failed pull only means the files follow a little later.
    if (frame.ok || frame.error.code === "changed") await this.#deps.pull().catch(() => undefined);
    const pending = this.#pending.take(frame.request_id);
    if (pending === undefined) return;
    pending.reply(
      frame.ok
        ? { id: pending.extensionId, ok: true, op: frame.op, outcome: frame.outcome }
        : { id: pending.extensionId, ok: false, error: frame.error },
    );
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
