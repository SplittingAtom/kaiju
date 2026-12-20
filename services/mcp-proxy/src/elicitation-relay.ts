import type { Logger } from "pino";
import type { CallDeadline } from "./call-deadline.js";
import type { ElicitationAnswer, PolicyServer } from "./server-client.js";
import type { InputOutcome } from "./upstream.js";

/**
 * KOBE-986 (MCP-4): the proxy's side of a connector asking the member for input. Each round's
 * `elicitation/create` requests go to the server (never the sandbox) under the call's progress
 * ticket; a pending one is polled until the member, its timeout or the run's end answers. The
 * call's round clock is paused meanwhile; Stop, Pi going away or the run ending ends the wait.
 * What goes back upstream is an MCP `ElicitResult`: `{action, content?}`.
 */

/** Requests one round may carry; more is refused (`unsupported_result`). */
export const MAX_INPUT_REQUESTS = 4;
/** How often a pending request is polled; consecutive failed polls before giving up (declined). */
export const DEFAULT_POLL_MS = 1_000;
const MAX_FAILED_POLLS = 30;

export interface ElicitationRelayDeps {
  readonly server: PolicyServer;
  readonly token: string;
  readonly connectorId: string;
  readonly ticket: string;
  readonly deadline: CallDeadline;
  /** Stop, Pi gone, or the run ended: the wait ends and the call is cancelled. */
  readonly stopped: AbortSignal;
  /** Leaves one upstream round for the retry when telling the server how long it may wait. */
  readonly upstreamTimeoutMs: number;
  readonly pollMs?: number;
  readonly log: Logger;
  /** The run ended (the server said so): the caller cancels the call. */
  readonly onEnded: () => void;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const DECLINE = { action: "decline" } as const;
const ENDED: InputOutcome = { ok: false, result: { ok: false, failure: "timeout" } };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export function elicitationRelay(
  deps: ElicitationRelayDeps,
): (requests: Readonly<Record<string, unknown>>) => Promise<InputOutcome> {
  const waitOn = AbortSignal.any([deps.stopped, deps.deadline.signal]);
  const answerOf = (a: Extract<ElicitationAnswer, { status: "answered" }>) => ({
    action: a.action,
    ...(a.action === "accept" ? { content: a.content ?? {} } : {}),
  });

  /** One request's answer for upstream; `ended`: the server said the run is over; `stopped`: Stop, Pi gone or the call's time ran out. */
  async function one(request: unknown): Promise<Record<string, unknown> | "ended" | "stopped"> {
    if (!isObject(request) || request.method !== "elicitation/create") return DECLINE;
    const create = deps.server.createElicitation?.bind(deps.server);
    const poll = deps.server.pollElicitation?.bind(deps.server);
    if (create === undefined || poll === undefined) return DECLINE;
    const created = await create(deps.token, deps.connectorId, {
      ticket: deps.ticket,
      request,
      max_wait_ms: Math.max(1, deps.deadline.remainingMs() - deps.upstreamTimeoutMs),
    });
    if (created.status === "ended") return "ended";
    if (created.status === "unavailable") return DECLINE;
    if (created.status === "answered") return answerOf(created);
    let failed = 0;
    for (;;) {
      await sleep(deps.pollMs ?? DEFAULT_POLL_MS, waitOn);
      if (waitOn.aborted) {
        // Nobody waits for the answer any more: the server cancels the card (best effort).
        void poll(deps.token, deps.connectorId, created.id, deps.ticket, true).catch(
          () => undefined,
        );
        return "stopped";
      }
      const polled = await poll(deps.token, deps.connectorId, created.id, deps.ticket);
      if (polled.status === "answered") return answerOf(polled);
      if (polled.status === "ended") return "ended";
      if (polled.status === "unavailable") {
        failed += 1;
        if (failed > MAX_FAILED_POLLS) {
          deps.log.warn(
            { connectorId: deps.connectorId },
            "mcp elicitation: server unreachable; declined",
          );
          return DECLINE;
        }
      } else {
        failed = 0;
      }
    }
  }

  return async (requests) => {
    const entries = Object.entries(requests);
    if (entries.length > MAX_INPUT_REQUESTS) {
      return { ok: false, result: { ok: false, failure: "unsupported_result" } };
    }
    deps.deadline.pause();
    try {
      const responses: Record<string, unknown> = {};
      for (const [key, request] of entries) {
        const answer = await one(request);
        if (answer === "ended" || answer === "stopped") {
          if (answer === "ended") deps.onEnded();
          return ENDED;
        }
        responses[key] = answer;
      }
      return { ok: true, responses };
    } finally {
      deps.deadline.resume();
    }
  };
}
