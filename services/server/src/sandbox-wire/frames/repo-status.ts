import {
  CAPABILITY_GIT,
  type RepoStatusFrame,
  type SandboxErrorCode,
} from "@kaiju/protocol/sandbox-wire";
import { recordRepoStatus } from "../../git/working-copy.js";
import type { ConnectionPort } from "./port.js";

/** Reports a connection may send per minute (two per run: at start and at the end). */
export const REPO_STATUS_PER_MINUTE = 30;
/** Ended runs remembered as having sent their one end-of-run report. */
export const REPO_STATUS_ENDED_MAX = 256;

/** The connection's lease check and error answer, as the intake needs them (KOBE-1093). */
export interface RepoStatusLeases {
  /** The run against this connection's leases; a violation is already handled (closing). */
  leasedHere(runId: string, threadId: string, frameType: string): "live" | "ended" | "violation";
  sendError(code: SandboxErrorCode, message: string, ref?: string): void;
}

/**
 * `repo.status` (KOBE-767, G19) on one connection: the agent's report of the thread's Repo
 * working copy. Kept only from an agent that announced `git`, for a run leased on this connection
 * (KOBE-1093: a run never leased here is a lease violation, like every other run-scoped frame),
 * within a per-connection budget, and for a run of this member on a thread in that Repo (checked
 * against the database). The agent reports once more when the run ended, so an ended run of this
 * connection is kept once; a further report for it is refused with `run_not_active`. Never
 * answered otherwise; anything else is dropped (and logged).
 */
export class RepoStatusIntake {
  readonly #port: ConnectionPort;
  readonly #announced: () => boolean;
  readonly #leases: RepoStatusLeases;
  readonly #endReported = new Set<string>();
  #windowStart = 0;
  #count = 0;

  constructor(port: ConnectionPort, announced: () => boolean, leases: RepoStatusLeases) {
    this.#port = port;
    this.#announced = announced;
    this.#leases = leases;
  }

  take(frame: RepoStatusFrame, now = Date.now()): void {
    if (!this.#announced()) return;
    if (!this.#leaseAllows(frame)) return;
    if (now - this.#windowStart >= 60_000) {
      this.#windowStart = now;
      this.#count = 0;
    }
    this.#count += 1;
    if (this.#count > REPO_STATUS_PER_MINUTE) return;
    const { ctx, target, log } = this.#port;
    if (target.evalThreadId !== undefined) return;
    recordRepoStatus(ctx.db, target, frame)
      .then((kept) => {
        if (!kept) log.warn({ run_id: frame.run_id }, "repo.status for another thread dropped");
      })
      .catch((err: unknown) => log.warn({ err }, "repo.status not recorded"));
  }

  #leaseAllows(frame: RepoStatusFrame): boolean {
    const check = this.#leases.leasedHere(frame.run_id, frame.thread_id, frame.type);
    if (check === "live") return true;
    if (check === "violation") return false;
    if (this.#endReported.has(frame.run_id)) {
      this.#leases.sendError("run_not_active", "the run has ended", frame.type);
      return false;
    }
    this.#endReported.add(frame.run_id);
    if (this.#endReported.size > REPO_STATUS_ENDED_MAX) {
      const oldest = this.#endReported.values().next().value;
      if (oldest !== undefined) this.#endReported.delete(oldest);
    }
    return true;
  }
}

export const REPO_STATUS_CAPABILITY = CAPABILITY_GIT;
