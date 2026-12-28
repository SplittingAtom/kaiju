import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { applyDrizzleBeginFix } from "./drizzle-begin-fix.js";
import * as schema from "./schema/index.js";
import { bindPoolContext, currentWriteScope, isReadStatement } from "./write-tracking.js";

// A failed BEGIN must not leak its pooled connection (KOBE-967); see drizzle-begin-fix.ts.
applyDrizzleBeginFix();

export type KaijuDb = NodePgDatabase<typeof schema>;
export type KaijuTx = Parameters<Parameters<KaijuDb["transaction"]>[0]>[0];

export interface KaijuDatabase {
  readonly db: KaijuDb;
  readonly pool: pg.Pool;
  close(): Promise<void>;
}

/**
 * Default `statement_timeout` of app-role connections (KOBE-732). Generous: no request needs
 * this long; jobs that legitimately run longer (retention purge and compaction batches) raise it
 * for their own transaction with `SET LOCAL statement_timeout` ({@link JOB_STATEMENT_TIMEOUT}).
 */
export const APP_STATEMENT_TIMEOUT_MS = 120_000;
/**
 * Default `idle_in_transaction_session_timeout` of app-role connections (KOBE-732): a transaction
 * that waits this long on something other than Postgres (an object store or Kubernetes call that
 * hangs) is ended by Postgres, releasing its locks. The calls Kaiju makes inside a transaction are
 * bounded well below this (object deletes 30 s + 10 s, Kubernetes 10 s per call).
 */
export const APP_IDLE_IN_TRANSACTION_TIMEOUT_MS = 300_000;
/** `SET LOCAL statement_timeout` value for a job's batch transaction that may run long. */
export const JOB_STATEMENT_TIMEOUT = "10min";

/** SQLSTATE of a session Postgres ended for idling in a transaction. */
export const IDLE_IN_TRANSACTION_SQLSTATE = "25P03";

/**
 * The connection was lost under a transaction (KOBE-732): every later query on it, the caller's
 * and drizzle's ROLLBACK alike, fails with this error, `cause` being Postgres' FATAL error.
 */
export class DatabaseConnectionLostError extends Error {
  readonly code: string | undefined;
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = "DatabaseConnectionLostError";
    const code = (cause as { code?: unknown } | null)?.code;
    this.code = typeof code === "string" ? code : undefined;
  }
}

/**
 * Postgres ended the session because its transaction sat idle longer than
 * `idle_in_transaction_session_timeout` (SQLSTATE 25P03): the transaction's locks are released and
 * its work is rolled back; nothing retries it automatically.
 */
export class IdleInTransactionTimeoutError extends DatabaseConnectionLostError {
  constructor(cause: unknown) {
    super(
      "the transaction sat idle longer than idle_in_transaction_session_timeout; Postgres ended it",
      cause,
    );
    this.name = "IdleInTransactionTimeoutError";
  }
}

/**
 * The connection was lost while its COMMIT was in flight (KOBE-967, a switchover or failover):
 * the transaction may or may not have committed. Never retried automatically
 * (`isTransientDbError` is false for it): the caller must find out from the data, or the work
 * must be idempotent by its own keys.
 */
export class CommitOutcomeUnknownError extends DatabaseConnectionLostError {
  constructor(cause: unknown) {
    super("the database connection was lost during COMMIT; the outcome is unknown", cause);
    this.name = "CommitOutcomeUnknownError";
  }
}

/** SQLSTATE of a write on a read-only connection: a standby, during a switchover (KOBE-967). */
export const READ_ONLY_SQLSTATE = "25006";

/** A failure that means the connection itself is gone (not the statement's own error). */
function connectionGone(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    return code.startsWith("08") || code.startsWith("57P") || /^E[A-Z]+$/.test(code);
  }
  const message = err instanceof Error ? err.message : "";
  return /^(Connection terminated|Client has encountered a connection error|Client was closed)/.test(
    message,
  );
}

function queryText(arg: unknown): string {
  if (typeof arg === "string") return arg;
  const text = (arg as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : "";
}

const COMMIT = /^\s*(commit|end)\b/i;
const BEGIN = /^\s*(begin|start\s+transaction)\b/i;
/** A whole-transaction ROLLBACK (not `ROLLBACK TO SAVEPOINT`). */
const ROLLBACK = /^\s*(rollback|abort)\b(?!\s+to\b)/i;

type StatementKind = "begin" | "commit" | "rollback" | "read" | "write";

function kindOf(text: string): StatementKind {
  if (BEGIN.test(text)) return "begin";
  if (COMMIT.test(text)) return "commit";
  if (ROLLBACK.test(text)) return "rollback";
  return isReadStatement(text) ? "read" : "write";
}

/** Answers whether the session is on a standby; overridable for tests only. */
const STANDBY_PROBE = "SELECT pg_is_in_recovery() AS standby";

/** Called with an error Postgres sent on a connection outside any query (e.g. a FATAL cut). */
export type ConnectionErrorLog = (err: unknown, sqlstate: string | undefined) => void;

const defaultConnectionErrorLog: ConnectionErrorLog = (err, sqlstate) => {
  console.warn(`database connection lost${sqlstate ? ` (${sqlstate})` : ""}: ${String(err)}`);
};

export interface AppSessionOptions {
  /** `statement_timeout` of every connection (default {@link APP_STATEMENT_TIMEOUT_MS}; 0: none). */
  readonly statementTimeoutMs?: number;
  /**
   * `idle_in_transaction_session_timeout` of every connection (default
   * {@link APP_IDLE_IN_TRANSACTION_TIMEOUT_MS}; 0: none).
   */
  readonly idleInTransactionTimeoutMs?: number;
  /** Where a lost connection's error goes (default: a console warning with its SQLSTATE). */
  readonly onConnectionError?: ConnectionErrorLog;
  /** Tests only: the query answering `standby` (a demoted instance cannot be staged). */
  readonly standbyProbeSql?: string;
}

export interface CreateDbOptions extends AppSessionOptions {
  /** Pool size (default {@link DEFAULT_POOL_MAX}). */
  readonly max?: number;
  /**
   * Connections kept open while idle (default 0: pg-pool closes each idle one after 10 s). Not
   * opened ahead: the pool keeps them once a query has opened them (KOBE-1152).
   */
  readonly min?: number;
  /**
   * `application_name` of the pool's sessions (KOBE-736), so `pg_stat_activity` attributes each
   * connection to its service (e.g. `kaiju-server`, `kaiju-gateway`).
   */
  readonly applicationName?: string;
  /** How long to wait for a free pooled connection before failing (default 10 s). */
  readonly acquireTimeoutMs?: number;
}

/**
 * The `onConnect` hook of every app-role pool (KOBE-732): sets the session timeouts with `SET`
 * (not as startup parameters, which PgBouncer refuses), so they hold whatever the role's own
 * defaults are; `SET LOCAL` in a transaction still overrides.
 *
 * Postgres ends a session idle in a transaction with a FATAL error while the client is checked
 * out, when pg-pool has no listener on it: without one of its own the client's 'error' event would
 * crash the process. The hook logs that error with its SQLSTATE, keeps it on the client, and makes
 * every later query on the client fail with {@link IdleInTransactionTimeoutError} (or
 * {@link DatabaseConnectionLostError}) caused by it, instead of pg's "not queryable"; the pool then
 * drops the client.
 *
 * Switchover and failover (KOBE-967): a COMMIT that fails because the connection went away turns
 * into {@link CommitOutcomeUnknownError} (and so does every later query on the client, the
 * ROLLBACK included), so nobody retries work that may have committed. A write refused as
 * read-only (25006: the connection reached a standby) closes the client, so the pool never hands
 * the standby connection out again.
 */
export function appSessionHook(
  options: AppSessionOptions = {},
): (client: pg.ClientBase) => Promise<void> {
  const statementTimeout = timeoutMs(options.statementTimeoutMs, APP_STATEMENT_TIMEOUT_MS);
  const idleTimeout = timeoutMs(
    options.idleInTransactionTimeoutMs,
    APP_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  );
  const log = options.onConnectionError ?? defaultConnectionErrorLog;
  return async (client) => {
    let lost: DatabaseConnectionLostError | undefined;
    /**
     * From now on every query fails with `error`. Ending the client marks it `_ending` at once, so
     * the pool drops it on release even before its socket's close is processed: a client released
     * right after the failure (drizzle's ROLLBACK fails at once) is never handed out again.
     */
    const markLost = (error: DatabaseConnectionLostError) => {
      lost = error;
      (client as pg.Client).end().catch(() => undefined);
    };
    client.on("error", (err: unknown) => {
      // The first error is the cause (a FATAL with its SQLSTATE); the socket's close follows.
      if (lost !== undefined) return;
      const sqlstate = (err as { code?: unknown } | null)?.code;
      const code = typeof sqlstate === "string" ? sqlstate : undefined;
      log(err, code);
      markLost(
        code === IDLE_IN_TRANSACTION_SQLSTATE
          ? new IdleInTransactionTimeoutError(err)
          : new DatabaseConnectionLostError("the database connection was lost", err),
      );
    });
    // Looked up on each call, not bound once: a later patch of the prototype (instrumentation,
    // the query-capturing plan tests) still applies.
    const proto = Object.getPrototypeOf(client) as { query: (...args: unknown[]) => unknown };
    // Transaction state of this session as seen from the statements sent (KOBE-967 review).
    let inTx = false;
    let txWrote = false;
    /**
     * Before a statement is sent: whether it commits a write if it succeeds (a COMMIT of a
     * transaction that wrote, an autocommit statement that may write).
     */
    const commitsWrite = (kind: StatementKind): boolean => {
      switch (kind) {
        case "begin":
          inTx = true;
          txWrote = false;
          return false;
        case "commit": {
          const wrote = inTx && txWrote;
          inTx = false;
          txWrote = false;
          return wrote;
        }
        case "rollback":
          inTx = false;
          txWrote = false;
          return false;
        case "write":
          if (inTx) txWrote = true;
          return !inTx;
        default:
          return false;
      }
    };
    /** Classifies a failed query: a lost commit of a write, a standby; returns the error to report. */
    const failed = (
      err: unknown,
      commits: boolean,
      scope: { record(): void } | undefined,
    ): unknown => {
      if (commits && connectionGone(err)) {
        // The COMMIT (or the autocommit write) may have been applied before the cut.
        scope?.record();
        const unknown = new CommitOutcomeUnknownError(err);
        markLost(unknown);
        return unknown;
      }
      if (lost === undefined && connectionGone(err)) {
        // A FATAL answering this query: pg does not always emit 'error' for it as well.
        log(err, (err as { code?: string }).code);
        markLost(new DatabaseConnectionLostError("the database connection was lost", err));
      } else if (
        lost === undefined &&
        (err as { code?: unknown } | null)?.code === READ_ONLY_SQLSTATE
      ) {
        log(err, READ_ONLY_SQLSTATE);
        markLost(
          new DatabaseConnectionLostError("the connection reached a read-only standby", err),
        );
      }
      return err;
    };
    (client as { query: unknown }).query = (...args: unknown[]): unknown => {
      const callback = args.at(-1);
      if (lost !== undefined) {
        if (typeof callback === "function") {
          queueMicrotask(() => (callback as (err: Error) => void)(lost as Error));
          return undefined;
        }
        return Promise.reject(lost);
      }
      const commits = commitsWrite(kindOf(queryText(args[0])));
      const scope = currentWriteScope();
      if (typeof callback === "function") {
        const wrapped = (err: unknown, ...rest: unknown[]) => {
          if (!err && commits) scope?.record();
          return (callback as (...a: unknown[]) => unknown)(
            err ? failed(err, commits, scope) : err,
            ...rest,
          );
        };
        return proto.query.apply(client, [...args.slice(0, -1), wrapped]);
      }
      const result = proto.query.apply(client, args);
      if (result instanceof Promise) {
        return result.then(
          (value: unknown) => {
            if (commits) scope?.record();
            return value;
          },
          (err: unknown) => {
            throw failed(err, commits, scope);
          },
        );
      }
      return result; // a Submittable (cursor, stream): reports its own errors
    };
    const results = (await client.query(
      `SET statement_timeout = ${statementTimeout}; ` +
        `SET idle_in_transaction_session_timeout = ${idleTimeout}; ` +
        (options.standbyProbeSql ?? STANDBY_PROBE),
    )) as unknown as pg.QueryResult<{ standby: boolean }>[];
    // KOBE-967 review: right after a switchover the -rw Service may still lead to the demoted
    // instance. Reads there would see data behind the new primary (a NOTIFY could arrive before
    // its rows): such a connection is never used, the acquire fails as transient (25006).
    if (results.at(-1)?.rows[0]?.standby === true) {
      const standby = Object.assign(
        new Error("connected to a standby (in recovery), not the primary"),
        { code: READ_ONLY_SQLSTATE },
      );
      log(standby, READ_ONLY_SQLSTATE);
      (client as pg.Client).end().catch(() => undefined);
      throw standby;
    }
  };
}

/** TCP keepalive idle time of app connections (Node then probes every 1 s, 10 times). */
export const KEEPALIVE_IDLE_MS = 10_000;

/** Default query pool size of a service (KOBE-736: `KAIJU_DB_POOL_MAX` overrides it). */
export const DEFAULT_POOL_MAX = 10;

/** Connects as the app role. Team data is reachable only through `withTeam()`. */
export function createDb(connectionString: string, options: CreateDbOptions = {}): KaijuDatabase {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? DEFAULT_POOL_MAX,
    ...(options.min === undefined ? {} : { min: options.min }),
    ...(options.applicationName ? { application_name: options.applicationName } : {}),
    connectionTimeoutMillis: options.acquireTimeoutMs ?? 10_000,
    // Awaited by the pool before it hands the connection out (a failure fails the acquire).
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- pg-pool 3.x awaits the hook; @types/pg says void
    onConnect: appSessionHook(options),
    // KOBE-967: detect a peer that vanished (a node lost under the primary) on idle and waiting
    // connections in about 20 s instead of the OS default of hours.
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_IDLE_MS,
  });
  // pg-pool re-emits an idle client's error (FATAL 57P01 when a switchover stops the primary) on
  // the pool; without a listener that throws and ends the process (KOBE-967). The hook above has
  // logged it already; the pool drops the client and opens a new one on the next acquire.
  pool.on("error", () => undefined);
  // Queued statements keep their caller's write-tracking scope (KOBE-967).
  bindPoolContext(pool);
  const db = drizzle({ client: pool, schema, casing: "snake_case" });
  return { db, pool, close: () => pool.end() };
}

/** A non-negative integer of milliseconds (0: no timeout); anything else is a programming error. */
function timeoutMs(value: number | undefined, fallback: number): number {
  const ms = value ?? fallback;
  if (!Number.isInteger(ms) || ms < 0) throw new Error(`invalid timeout: ${String(ms)} ms`);
  return ms;
}
