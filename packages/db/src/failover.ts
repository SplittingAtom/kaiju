import { setTimeout as delay } from "node:timers/promises";
import {
  CommitOutcomeUnknownError,
  DatabaseConnectionLostError,
  IDLE_IN_TRANSACTION_SQLSTATE,
} from "./client.js";

/**
 * Failures a Postgres switchover or failover causes (KOBE-967): the old primary ends every session
 * (57P01), the new one refuses connections while it is promoted (57P03) or while every pool
 * reconnects at once (53300), and a connection made in the moment the `-rw` Service still points
 * at a demoted instance reaches a standby (25006). None of them means the statement was wrong.
 */
const TRANSIENT_SQLSTATES = new Set([
  "57P01",
  "57P02",
  "57P03",
  "53300",
  "25006",
  // Class 08: connection exceptions.
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
]);
const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EPIPE",
]);
/** node-postgres' own messages for a lost connection and its connect timeouts (no code). */
const LOST_MESSAGES = new Set([
  "Connection terminated unexpectedly",
  "Connection terminated",
  "Client has encountered a connection error and is not queryable",
  "Client was closed and is not queryable",
  "timeout expired",
  "timeout exceeded when trying to connect",
]);

/** The error and its causes (drizzle wraps the driver's error as `cause`). */
function causes(err: unknown): unknown[] {
  const out: unknown[] = [];
  let e = err;
  for (let i = 0; i < 8 && typeof e === "object" && e !== null; i++) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

function transientOne(e: unknown): boolean {
  if (e instanceof DatabaseConnectionLostError) return e.code !== IDLE_IN_TRANSACTION_SQLSTATE;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" && (TRANSIENT_SQLSTATES.has(code) || NETWORK_CODES.has(code)))
    return true;
  return e instanceof Error && LOST_MESSAGES.has(e.message);
}

/**
 * Whether `err` (or one of its causes) is a lost or misrouted connection that a later attempt can
 * get past, and nothing was committed: a COMMIT whose connection was lost
 * ({@link CommitOutcomeUnknownError}) may have committed, so it is never transient. An
 * idle-in-transaction cut (25P03) is the caller's own doing and not transient either.
 */
export function isTransientDbError(err: unknown): boolean {
  const all = causes(err);
  if (all.some((e) => e instanceof CommitOutcomeUnknownError)) return false;
  // Idle-in-transaction cuts surface wrapped; any 25P03 in the chain decides.
  if (all.some((e) => (e as { code?: unknown }).code === IDLE_IN_TRANSACTION_SQLSTATE))
    return false;
  return all.some(transientOne);
}

/** Whether `err` (or one of its causes) is a commit or autocommit write cut mid-flight. */
export function isCommitOutcomeUnknown(err: unknown): boolean {
  return causes(err).some((e) => e instanceof CommitOutcomeUnknownError);
}

/**
 * How to answer a request that failed on the database (KOBE-967 review): `retry` only when the
 * failure is transient and nothing in the request may have committed (`mayHaveCommitted` of its
 * write-tracking scope is false); `unknown` when a write may have been applied (a retry could
 * write twice); `other` for every other failure.
 */
export function dbFailureKind(
  err: unknown,
  mayHaveCommitted: boolean | undefined,
): "retry" | "unknown" | "other" {
  if (isCommitOutcomeUnknown(err)) return "unknown";
  if (!isTransientDbError(err)) return "other";
  return mayHaveCommitted === false ? "retry" : "unknown";
}

export interface RetryTransientOptions {
  /** Waits between attempts (default about 5 s in all: a CloudNativePG switchover's usual gap). */
  readonly delaysMs?: readonly number[];
  readonly onRetry?: (err: unknown, attempt: number) => void;
  /** Tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** 0.2 s, 0.8 s, 1.5 s, 2.5 s: about 5 s, with up to ±20 % jitter so pods do not retry in step. */
const DEFAULT_DELAYS_MS = [200, 800, 1_500, 2_500] as const;

/**
 * Runs `fn` again after a transient failure ({@link isTransientDbError}), for a switchover.
 *
 * Only for work that is safe to run twice when it failed: a transaction whose callback touches
 * nothing but the database (a failure before COMMIT rolled it back; a lost COMMIT is never
 * retried), or a read. Never wrap a single autocommit write (its own statement is its commit) or
 * a callback with side effects outside Postgres (object storage, Kubernetes, notifications sent
 * by the process).
 */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  options: RetryTransientOptions = {},
): Promise<T> {
  const delays = options.delaysMs ?? DEFAULT_DELAYS_MS;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const wait = delays[attempt];
      if (wait === undefined || !isTransientDbError(err)) throw err;
      options.onRetry?.(err, attempt + 1);
      const jitter = options.delaysMs || options.sleep ? 1 : 0.8 + Math.random() * 0.4;
      await sleep(Math.round(wait * jitter));
    }
  }
}
