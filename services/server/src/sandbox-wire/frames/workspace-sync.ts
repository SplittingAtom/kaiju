import { MAX_SYNC_REQUESTS } from "../connection-limits.js";
import type { ConnectionPort } from "./port.js";

/**
 * Refresh in the Files panel (KOBE-599) on one connection: asks the agent to push now. The answer
 * (`workspace.synced`) goes back to the requester as a bus hint; an agent that cannot (older, not
 * ready, too many asks in flight) is answered `unsynced` at once, so the requester lists without
 * waiting. (KOBE-706: moved out of connection.ts.)
 */
export class WorkspaceSyncAsks {
  readonly #port: ConnectionPort;
  /** `workspace.sync_now` asks sent here and not answered yet. */
  readonly #pending = new Set<string>();

  constructor(port: ConnectionPort) {
    this.#port = port;
  }

  /** `ready`: the connection is ready and the agent announced the capability the ask needs. */
  ask(requestId: string, ready: boolean, projectId?: string): void {
    if (!ready || this.#pending.size >= MAX_SYNC_REQUESTS) {
      this.#answered(requestId, false);
      return;
    }
    this.#pending.add(requestId);
    const project = projectId === undefined ? {} : { project_id: projectId };
    if (!this.#port.send({ v: 1, type: "workspace.sync_now", request_id: requestId, ...project })) {
      this.#pending.delete(requestId);
      this.#answered(requestId, false);
    }
  }

  /** Only answers to asks sent on this connection are passed on; anything else is dropped. */
  synced(requestId: string, ok: boolean): void {
    if (!this.#pending.delete(requestId)) return;
    this.#answered(requestId, ok);
  }

  /** The connection closed: waiting Refreshes list now instead of at their timeout. */
  close(): void {
    for (const id of this.#pending) this.#answered(id, false);
    this.#pending.clear();
  }

  #answered(requestId: string, ok: boolean): void {
    const { ctx, log } = this.#port;
    ctx.bus
      .notify(ctx.db, { kind: ok ? "synced" : "unsynced", id: requestId })
      .catch((err: unknown) => log.warn({ err }, "could not pass on a workspace sync answer"));
  }
}
