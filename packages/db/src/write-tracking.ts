import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";

/**
 * Whether a unit of work (an HTTP request) may already have committed a write (KOBE-967). A
 * request cut by a switchover may be answered "retry" (503 + Retry-After) only when nothing it did
 * can have committed; otherwise a retry could write twice. `appSessionHook` records every COMMIT
 * of a transaction that wrote, every autocommit statement that may write, and every commit whose
 * outcome is unknown, in the scope of the code that sent it.
 */
interface WriteScope {
  possibleCommit: boolean;
}

const scope = new AsyncLocalStorage<WriteScope>();

/** Runs `fn` with its own record of possible commits. */
export function withDbWriteTracking<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run({ possibleCommit: false }, fn);
}

/**
 * Whether something in the current scope may have committed: `undefined` outside any
 * {@link withDbWriteTracking} scope (callers treat that as "may have").
 */
export function mayHaveCommitted(): boolean | undefined {
  return scope.getStore()?.possibleCommit;
}

/** Records a possible commit in the current scope (no-op outside one). */
export function recordPossibleCommit(): void {
  const s = scope.getStore();
  if (s) s.possibleCommit = true;
}

/** The current scope, captured when a query is sent (its callbacks may run elsewhere). */
export function currentWriteScope(): { record(): void } | undefined {
  const s = scope.getStore();
  return s ? { record: () => void (s.possibleCommit = true) } : undefined;
}

const READ_START =
  /^\s*(select|with|show|set|reset|begin|start\s+transaction|commit|end|rollback|savepoint|release|values|explain|listen|unlisten|discard)\b/i;
/** Writes hidden in a read-looking statement: data-modifying CTEs, sequences, NOTIFY. */
const WRITE_HINT =
  /\b(insert\s+into|update\s+(only\s+)?[\w."]+(\s+(as\s+)?(?!set\b)\w+)?\s+set\b|delete\s+from|merge\s+into|nextval\s*\(|setval\s*\(|pg_notify\s*\()/i;
/**
 * Calls of Kaiju's own SQL functions (both prefixes, the old one kept from before the rename):
 * each counts as a possible write unless it is on {@link READ_ONLY_FUNCTIONS}.
 */
const OWN_FUNCTION_CALL = /\b((?:kobe|kaiju)_\w+)\s*\(/gi;
/** Kaiju SQL functions known to only read (checked against their migrations). */
const READ_ONLY_FUNCTIONS = new Set(["kobe_team_deleting", "kobe_entry_search_text"]);

function callsWritingFunction(text: string): boolean {
  for (const m of text.matchAll(OWN_FUNCTION_CALL)) {
    if (!READ_ONLY_FUNCTIONS.has((m[1] ?? "").toLowerCase())) return true;
  }
  return false;
}

/**
 * Whether a statement only reads (conservative: anything not recognised counts as a write). A
 * `SELECT` that calls one of Kaiju's own writing functions (e.g. the budget reservation) or
 * `pg_notify` counts as a write.
 */
export function isReadStatement(text: string): boolean {
  return READ_START.test(text) && !WRITE_HINT.test(text) && !callsWritingFunction(text);
}

type Connect = (callback?: (...args: unknown[]) => void) => unknown;

/**
 * Binds a pool's connect callbacks to the caller's async context (KOBE-967 re-review). pg-pool
 * runs a queued `pool.query` from inside another caller's release when the pool is full, so
 * without this the statement, and the possible commit it records, would belong to that other
 * request. Promise-style `connect()` needs nothing: `await` resumes in the caller's context.
 */
export function bindPoolContext(pool: { connect: unknown }): void {
  const original = (pool.connect as Connect).bind(pool);
  pool.connect = ((callback?: (...args: unknown[]) => void) =>
    callback === undefined ? original() : original(AsyncResource.bind(callback))) as Connect;
}
