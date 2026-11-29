import {
  CanonicalJsonError,
  canonicalJson,
  isActiveRunStatus,
  type PolicyReason,
} from "@kaiju/protocol";
import { SYSTEM_ACTOR, pgCodeOf, sql, withTeam, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { recordApprovalAsked, recordApprovalSettled } from "../metrics/record.js";
import { kaijuAdminApprovalCard } from "../kaiju-mcp/approval-card.js";
import { kaijuGitApprovalCard } from "../git-tools/card.js";
import { isKaijuAdminAsk } from "../policy/kaiju-admin-guard.js";
import { appendRunEventsInTx, withAppendTx, type NewRunEvent } from "../event-stream/append.js";
import { applyTransition, lockRunRow, lockThreadRow } from "../runs/store.js";
import type { ApprovalBroker, ApprovalOutcome, ApprovalRequest } from "../sandbox-wire/types.js";
import type { ApprovalContext } from "./context.js";
import { expireAborted, expireByTtl } from "./expiry.js";
import { insertPendingApproval, loadApproval, tokenOf, type ApprovalRow } from "./store.js";
import { parseCanonicalInput } from "./canonical-input.js";

/**
 * The approval broker (KOBE-37; `ApprovalBroker` seam of the sandbox wire, KOBE-24). For a
 * `require_approval` decision it records a pending `approvals` row (1 h TTL, D29), moves the run to
 * `waiting_approval`, appends `approval.requested` (the card), tells the sandbox `policy.pending`,
 * and waits — on a bus hint (`apr:<id>`, any replica), a poll, the TTL timer, or the connection
 * closing — until the run's user decides, the TTL passes, or the run ends. Only then does the
 * sandbox get its `policy.result`: `allow` (the signed token stays server-side), or `deny` saying
 * why.
 */

/** Largest canonical input put on an approval card (the event payload cap is 256 KiB). */
export const APPROVAL_INPUT_SHOWN_MAX_BYTES = 192 * 1024;

/**
 * Approvals one run may ask for, in total (KOBE-37 review: a compromised sandbox looping
 * policy.checks with large inputs must not grow rows, events and audit without bound). A person
 * answers each one, so 100 is far above real use; past it the run's further calls that need
 * approval are denied (audited `approval.rejected` `too_many_approvals`).
 */
export const APPROVALS_MAX_PER_RUN = 100;

const CREATE_ATTEMPTS = 3;

/** Postgres lock_not_available (`lock_timeout` expired), possibly wrapped by Drizzle. */
export { isLockTimeout } from "@kaiju/db";

/**
 * A lock conflict that rolled the whole transaction back, so running it again is safe: a lock
 * timeout (55P03) or a deadlock (40P01; KOBE-266 removed its known cause, this is the second line).
 */
export function retryableLockConflict(err: unknown): "55P03" | "40P01" | undefined {
  const code = pgCodeOf(err);
  return code === "55P03" || code === "40P01" ? code : undefined;
}

export interface BrokerTuning {
  /** Re-read a pending approval this often even without a hint (default 2 s). */
  readonly pollMs: number;
}

type Waiter = () => void;

const DENY_PREFIX = "The tool call was denied: ";

/** Why a decided row means deny, in the words the tool error and the card use. */
function denyMessage(row: ApprovalRow): string {
  if (row.status === "denied") return "You denied this tool call.";
  switch (row.cause) {
    case "ttl":
      return "The approval request expired after 1 hour without an answer.";
    case "budget_exhausted":
      return "The budget is used up, so the pending approval expired.";
    case "run_cancelled":
      return "The run was stopped while the approval was pending.";
    case "run_failed":
      return "The run failed while the approval was pending.";
    default:
      return "The run was interrupted while the approval was pending.";
  }
}

/** Reason for an approval that ended without being allowed (the contract has no own code). */
function denyReasons(row: ApprovalRow, prompted: readonly PolicyReason[]): PolicyReason[] {
  if (row.cause === "budget_exhausted") {
    return [{ code: "budget_exhausted", stage: "prompt", message: denyMessage(row) }];
  }
  return prompted.map((r) => ({
    ...r,
    message: `${denyMessage(row)} (${r.message})`.slice(0, 1000),
  }));
}

export class ApprovalBrokerImpl implements ApprovalBroker {
  readonly #ctx: ApprovalContext;
  readonly #tuning: BrokerTuning;
  readonly #waiters = new Map<string, Waiter>();
  /** Expiries of approvals whose connection closed, still being written (awaited on close). */
  readonly #aborting = new Set<Promise<unknown>>();
  readonly #finishers = new Set<() => void>();
  #closed = false;

  constructor(ctx: ApprovalContext, tuning: BrokerTuning) {
    this.#ctx = ctx;
    this.#tuning = tuning;
  }

  /** Approvals this replica is waiting on (tests, metrics). */
  get waiting(): number {
    return this.#waiters.size;
  }

  onHint(approvalId: string): void {
    this.#waiters.get(approvalId)?.();
  }

  onResync(): void {
    for (const check of this.#waiters.values()) check();
  }

  /**
   * Shutdown, after the wire closed its connections (each pending check was aborted, so its
   * approval is being expired): waits for those writes, then stops every remaining wait.
   */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled([...this.#aborting]);
    for (const finish of [...this.#finishers]) finish();
  }

  async request(
    req: ApprovalRequest,
    onPending: (pending: { readonly approvalId: string; readonly expiresAt: string }) => void,
  ): Promise<ApprovalOutcome> {
    const deny = (message: string): ApprovalOutcome => ({
      decision: "deny",
      reasons: req.decision.reasons,
      message: `${DENY_PREFIX}${message}`.slice(0, 2000),
    });
    if (!this.#ctx.keys) {
      return deny("approvals are not configured on this server (KAIJU_APPROVAL_KEY).");
    }
    if (req.signal.aborted || this.#closed) return deny("the run's connection closed.");
    let canonical: string;
    try {
      canonical = canonicalJson(req.input);
    } catch (err) {
      if (err instanceof CanonicalJsonError) return deny("its input is not plain JSON.");
      throw err;
    }
    if (Buffer.byteLength(canonical, "utf8") > APPROVAL_INPUT_SHOWN_MAX_BYTES) {
      return deny("its input is too large to review for approval (over 192 KiB).");
    }
    const created = await this.#createWithRetry(req, canonical);
    if (created.kind !== "created") {
      const why: Record<typeof created.kind, string> = {
        replay: "this tool call id already asked for approval in this run.",
        scheduled: "scheduled runs do not wait for approvals, so the call was skipped.",
        inactive: "the run is no longer active.",
        too_many: `the run already asked for ${APPROVALS_MAX_PER_RUN} approvals.`,
        event_cap: "the run has reached its event limit.",
      };
      return deny(why[created.kind]);
    }
    recordApprovalAsked();
    const askedAt = new Date();
    onPending({ approvalId: created.id, expiresAt: created.expiresAt.toISOString() });
    const row = await this.#wait(req.teamId, created.id, created.expiresAt, req.signal);
    if (row === "aborted" || row === undefined) {
      // Expired by the connection's close (KOBE-854: asked = answered + expired).
      recordApprovalSettled({ status: "expired", createdAt: askedAt, decidedAt: new Date() });
      return deny("the run's connection closed.");
    }
    recordApprovalSettled(row);
    if (row.status === "allowed" && req.signal.aborted) {
      // Decided as the connection closed: the allow can't be delivered, so it must not stay usable.
      await expireAborted(this.#ctx, req.teamId, created.id).catch((err: unknown) =>
        this.#ctx.log.warn({ err, approval_id: created.id }, "could not void an undelivered allow"),
      );
      return deny("the run's connection closed.");
    }
    if (row.status === "allowed") {
      // The signed token stays server-side (approval.ts: "neither the key nor the token ever
      // enters a sandbox"); the MCP proxy finds it by (run, tool_call_id). For built-in and kaiju
      // tools this allow is itself the authorisation.
      if (!tokenOf(row)) return deny("the approval could not be verified.");
      return {
        decision: "allow",
        reasons: [{ code: "approval_granted", stage: "prompt", message: "Approved by you." }],
      };
    }
    return {
      decision: "deny",
      reasons: denyReasons(row, req.decision.reasons),
      message: `${DENY_PREFIX}${denyMessage(row)}`,
    };
  }

  /**
   * `#create` rolls back entirely when it fails, so a lock timeout (55P03: another transaction held
   * the thread or run row past APPEND_LOCK_TIMEOUT, e.g. ingest or a sweep under load) or a deadlock
   * (40P01) is retried a couple of times before it turns the call into a "Policy could not be
   * evaluated" deny (KOBE-242, KOBE-266). Each retry is logged; the last failure still denies.
   */
  async #createWithRetry(req: ApprovalRequest, canonical: string) {
    for (let attempt = 1; ; attempt += 1) {
      // Throttle takes of this attempt's audit rows: given back if the transaction rolls back.
      const taken: (() => void)[] = [];
      try {
        return await this.#create(req, canonical, taken);
      } catch (err) {
        for (const undo of taken) undo();
        const code = retryableLockConflict(err);
        if (!code || attempt >= CREATE_ATTEMPTS || req.signal.aborted) throw err;
        this.#ctx.log.warn(
          { err, code, attempt, run_id: req.runId, tool: req.tool },
          code === "40P01"
            ? "approval create deadlock; retrying"
            : "approval create lock timeout; retrying",
        );
      }
    }
  }

  async #create(
    req: ApprovalRequest,
    canonical: string,
    taken: (() => void)[],
  ): Promise<
    | { readonly kind: "created"; readonly id: string; readonly expiresAt: Date }
    | { readonly kind: "inactive" | "replay" | "too_many" | "event_cap" | "scheduled" }
  > {
    const { teamId } = req;
    const expiresAt = new Date(this.#ctx.now().getTime() + this.#ctx.ttlMs);
    return withAppendTx(this.#ctx.db, teamId, async (tx) => {
      const thread = await lockThreadRow(tx, teamId, req.threadId);
      const run = await lockRunRow(tx, teamId, req.runId);
      if (
        !thread ||
        !run ||
        run.threadId !== thread.id ||
        thread.ownerUserId !== req.userId ||
        !isActiveRunStatus(run.status)
      ) {
        return { kind: "inactive" as const };
      }
      // D32: nobody answers a scheduled run, so it never gets an approval row (the engine denies
      // such calls before they get here; this is the last line of defence).
      if (run.trigger === "schedule") return { kind: "scheduled" as const };
      const limits = await tx.execute<{ last_seq: number; approvals: number }>(sql`
        SELECT r.last_seq,
               (SELECT count(*)::int FROM approvals a
                 WHERE a.team_id = r.team_id AND a.run_id = r.id) AS approvals
          FROM runs r WHERE r.team_id = ${teamId} AND r.id = ${run.id}`);
      const limit = limits.rows[0];
      // Room for this request, its resolution and the run's terminal event (as the ingest keeps).
      if (!limit || limit.last_seq + 3 > this.#ctx.runMaxEvents) {
        await this.#reject(tx, req, "run_event_cap", taken);
        return { kind: "event_cap" as const };
      }
      if (limit.approvals >= APPROVALS_MAX_PER_RUN) {
        await this.#reject(tx, req, "too_many_approvals", taken);
        return { kind: "too_many" as const };
      }
      const id = await insertPendingApproval(tx, {
        teamId,
        runId: run.id,
        threadId: thread.id,
        userId: req.userId,
        connectionId: req.connectionId,
        toolCallId: req.toolCallId,
        tool: req.tool,
        inputCanonical: canonical,
        risk: req.decision.risk,
        reasons: req.decision.reasons,
        expiresAt,
      });
      if (id === undefined) {
        // A tampering signal: Pi never reuses a tool call id within a run (KOBE-36 blocks repeats).
        await this.#reject(tx, req, "replayed_tool_call_id", taken);
        return { kind: "replay" as const };
      }
      const input = parseCanonicalInput({ inputCanonical: canonical });
      // KOBE-623: a Kaiju admin write's card says what changes, by name, and where.
      const admin = isKaijuAdminAsk(req.decision.reasons)
        ? await kaijuAdminApprovalCard(tx, teamId, req.tool, input)
        : undefined;
      // KOBE-762: a git host write's card names host, organization, repository and the text.
      const git =
        admin === undefined
          ? await kaijuGitApprovalCard(tx, {
              teamId,
              userId: req.userId,
              threadId: thread.id,
              publicUrl: this.#ctx.publicUrl ?? "",
              piName: req.tool,
              input,
            })
          : undefined;
      const event: NewRunEvent = {
        type: "approval.requested",
        payload: {
          approval_id: id,
          tool_call_id: req.toolCallId,
          tool: req.tool,
          input,
          risk: req.decision.risk,
          reasons: [...req.decision.reasons],
          expires_at: expiresAt.toISOString(),
          ...(admin === undefined ? {} : { admin }),
          ...(git === undefined ? {} : { git }),
        },
      };
      if (run.status === "running") {
        await applyTransition(tx, thread, run, "waiting_approval", "approval_requested", event);
      } else {
        await appendRunEventsInTx(tx, teamId, run.id, [event]);
      }
      await recordAudit(tx, {
        action: "approval.requested",
        actor: SYSTEM_ACTOR,
        teamId,
        target: {
          approvalId: id,
          runId: run.id,
          threadId: thread.id,
          toolCallId: req.toolCallId,
          tool: req.tool,
          risk: req.decision.risk,
          userId: req.userId,
        },
      });
      return { kind: "created" as const, id, expiresAt };
    });
  }

  /**
   * `approval.rejected` (server), throttled per tool call and reason; last write of `tx`. The
   * throttle take is handed to `taken`: if `tx` rolls back, the take is undone, so a retry still
   * writes the row (KOBE-266).
   */
  async #reject(
    tx: KaijuTx,
    req: ApprovalRequest,
    reason: "replayed_tool_call_id" | "too_many_approvals" | "run_event_cap",
    taken: (() => void)[],
  ): Promise<void> {
    const reserved = this.#ctx.throttle.reserve(
      `${req.teamId}:${req.runId}:${req.toolCallId}:${reason}`,
    );
    taken.push(reserved.undo);
    const decision = reserved.decision;
    if (!decision.record) return;
    await recordAudit(tx, {
      action: "approval.rejected",
      actor: SYSTEM_ACTOR,
      teamId: req.teamId,
      target: {
        runId: req.runId,
        toolCallId: req.toolCallId,
        tool: req.tool,
        reason,
        enforcementPoint: "server",
        ...(decision.suppressed > 0 ? { suppressed: decision.suppressed } : {}),
      },
    });
  }

  /**
   * Resolves with the row once it leaves `pending` (or undefined when it vanished with its run),
   * `"aborted"` when the connection closed first. Never rejects: read errors are logged and the
   * next poll tries again.
   */
  #wait(
    teamId: string,
    approvalId: string,
    expiresAt: Date,
    signal: AbortSignal,
  ): Promise<ApprovalRow | "aborted" | undefined> {
    const ctx = this.#ctx;
    return new Promise((resolve) => {
      let done = false;
      let busy = false;
      let again = false;
      const timers: NodeJS.Timeout[] = [];
      const finish = (value: ApprovalRow | "aborted" | undefined) => {
        if (done) return;
        done = true;
        for (const t of timers) clearTimeout(t);
        this.#waiters.delete(approvalId);
        this.#finishers.delete(stop);
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const stop = () => finish("aborted");
      this.#finishers.add(stop);
      const check = (): void => {
        if (done || this.#closed) return;
        if (busy) {
          again = true;
          return;
        }
        busy = true;
        void (async () => {
          try {
            const row = await withTeam(ctx.db, teamId, (tx) =>
              loadApproval(tx, teamId, approvalId),
            );
            if (row?.status !== "pending") {
              finish(row);
              return;
            }
            if (ctx.now() >= row.expiresAt && (await expireByTtl(ctx, teamId, approvalId))) {
              again = true;
            }
          } catch (err) {
            ctx.log.warn({ err, approval_id: approvalId }, "approval check failed; retrying");
          } finally {
            busy = false;
            if (again && !done) {
              again = false;
              check();
            }
          }
        })();
      };
      const onAbort = () => {
        if (done) return;
        // The sandbox already denied the call itself; record that the approval can't be used.
        const expiring = expireAborted(ctx, teamId, approvalId)
          .catch((err: unknown) =>
            ctx.log.warn({ err, approval_id: approvalId }, "could not expire an aborted approval"),
          )
          .finally(() => {
            this.#aborting.delete(expiring);
            finish("aborted");
          });
        this.#aborting.add(expiring);
      };
      this.#waiters.set(approvalId, check);
      signal.addEventListener("abort", onAbort, { once: true });
      const poll = setInterval(check, this.#tuning.pollMs);
      poll.unref();
      timers.push(poll);
      const due = setTimeout(check, Math.max(0, expiresAt.getTime() - ctx.now().getTime()) + 25);
      due.unref();
      timers.push(due);
      if (signal.aborted) onAbort();
      else check();
    });
  }
}
