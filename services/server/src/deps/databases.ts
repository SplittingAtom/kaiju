import { createDb, type KaijuDatabase } from "@kaiju/db";
import { observePool } from "@kaiju/telemetry";
import type { DbTimeouts } from "../config.js";
import type { ServerDepsOptions } from "../deps-options.js";
import { loadSiteCredentialFacts } from "../connectors/site-credential-store.js";
import { deferRunHints } from "../event-stream/append.js";
import { createRunHintNotifier, pgHintSender } from "../event-stream/hint-notifier.js";
import { createRunEventHub, type RunEventHub } from "../event-stream/hub.js";
import { createStreamReader, type StreamReader } from "../event-stream/read.js";
import { logger } from "../logger.js";
import { createListenClient, type ListenClient } from "../pg-listen.js";
import {
  HINT_CONNECTIONS,
  SITE_FACTS_POOL_MAX,
  SITE_FACTS_POOL_MIN,
} from "../startup/db-budget.js";

/** App-role session settings shared by every pool (KOBE-732). */
export type DbSession = Partial<DbTimeouts> & {
  readonly onConnectionError: (err: unknown, sqlstate: string | undefined) => void;
};

export interface Databases {
  readonly session: DbSession;
  /** The main query pool. */
  readonly database: KaijuDatabase;
  /** KOBE-934: the small pool members' Site credential facts are read through. */
  readonly siteFactsDatabase: KaijuDatabase;
  readonly siteCredentialFacts: (userId: string) => ReturnType<typeof loadSiteCredentialFacts>;
}

/** The main and Site-facts pools (KOBE-1109: from createServerDeps, unchanged). */
export function createDatabases(options: ServerDepsOptions): Databases {
  // App-role sessions: timeouts and lost-connection logging (KOBE-732), for both pools below.
  const session: DbSession = {
    ...options.dbTimeouts,
    onConnectionError: (err: unknown, sqlstate: string | undefined) =>
      logger.warn({ err, sqlstate }, "database connection lost"),
  };
  const database = createDb(options.databaseUrl, {
    ...session,
    ...(options.dbPool?.max === undefined ? {} : { max: options.dbPool.max }),
    applicationName: options.dbPool?.applicationName ?? "kaiju-server",
  });
  observePool("main", database.pool);
  // KOBE-934: members' Site credential facts read from inside a team transaction (run start,
  // queued app cards) go through their own small pool: a reader never waits on the main pool, so
  // team transactions holding main connections cannot starve each other.
  const siteFactsDatabase = createDb(options.databaseUrl, {
    ...session,
    max: SITE_FACTS_POOL_MAX,
    // KOBE-1152: a warm connection, so a send's run start does not open a session first.
    min: SITE_FACTS_POOL_MIN,
    applicationName: "kaiju-server-site-facts",
  });
  observePool("site-facts", siteFactsDatabase.pool);
  const siteCredentialFacts = (userId: string) =>
    loadSiteCredentialFacts(siteFactsDatabase.db, userId);
  return { session, database, siteFactsDatabase, siteCredentialFacts };
}

export interface EventStreamParts {
  readonly listen: ListenClient;
  readonly hub: RunEventHub;
  readonly reader: StreamReader;
  /** Close steps, called by createServerDeps' close() in their original order. */
  readonly undeferRunHints: () => void;
  readonly closeRunHints: () => Promise<void>;
  readonly hintDatabase: KaijuDatabase;
}

/** The LISTEN connection, event hub, run hints and stream reader (KOBE-704, KOBE-979). */
export function createEventStreamParts(
  options: ServerDepsOptions,
  database: KaijuDatabase,
  session: DbSession,
): EventStreamParts {
  const { applicationName = "kaiju-server-listen", ...listenTuning } = options.listen ?? {};
  const listen = createListenClient({
    ...listenTuning,
    connectionString: options.databaseUrl,
    applicationName,
  });
  const hub = createRunEventHub({ ...options.eventStream?.hub, listen });
  // KOBE-979: run event hints leave the append transactions and go out coalesced after commit, on
  // a connection of their own (a busy query pool never holds them up). createDb's guards apply:
  // a standby is refused (25006), a lost connection is dropped and the next send reconnects.
  const hintDatabase = createDb(options.databaseUrl, {
    ...session,
    max: HINT_CONNECTIONS,
    applicationName: `${options.dbPool?.applicationName ?? "kaiju-server"}-hints`,
  });
  observePool("run-hints", hintDatabase.pool);
  const runHints = createRunHintNotifier({
    send: pgHintSender(hintDatabase.db),
    log: logger,
    ...options.eventStream?.hints,
  });
  const undeferRunHints = deferRunHints(database.db, runHints);
  const reader = createStreamReader({
    connectionString: options.databaseUrl,
    session,
    ...(options.eventStream?.poolMax ? { max: options.eventStream.poolMax } : {}),
  });
  return {
    listen,
    hub,
    reader,
    undeferRunHints,
    closeRunHints: () => runHints.close(),
    hintDatabase,
  };
}
