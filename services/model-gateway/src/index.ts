import { createHash } from "node:crypto";
import {
  MODELS_ENSURE_PREFIX,
  MODELS_RESYNC,
  MODELS_SPEND_PREFIX,
  loadGatewayPrices,
  loadMemberBudgetState,
  withTeam,
  SecretBox,
  VIRTUAL_KEY_PURPOSE,
  createDb,
  isActiveRunLeasedTo,
  isRunTokenActive,
  loadEvalCaseFile,
  loadGatewayPrincipal,
  notifyModels,
  runSessionOf,
  runThinkingLevelOf,
  serverCallPassRunning,
  serverCallRunMatches,
  type RunSession,
  recordModelUsage,
} from "@kaiju/db";
import { adoptLegacyEnv } from "@kaiju/protocol/legacy-env";
import { deriveTraceSpanKey } from "@kaiju/protocol/node";
import type { ThinkingLevel } from "@kaiju/protocol";
import { verifySessionToken } from "@kaiju/session-token";
import {
  loadMetricsConfig,
  observePool,
  startMetrics,
  startTelemetry,
} from "@kaiju/telemetry";
import { loadConfig } from "./config.js";
import { createModelGateway } from "./gateway.js";
import { TtlCache } from "./cache.js";
import { ByteBudget, CallLimiter, RequestRate } from "./limits.js";
import { ModelsListener } from "./listener.js";
import { logger } from "./logger.js";
import { PrincipalCache } from "./principals.js";
import { SERVER_CALL_LIMIT_DEFAULTS as SC, ServerCallReplay } from "./server-call.js";
import { BudgetGate } from "./budget-gate.js";
import { DbMemberRate, MEMBER_RATE_DB } from "./member-rate.js";
import { DbReservations } from "./reservations-db.js";
import { DbUsageSink } from "./usage/sink.js";

/** Open calls get this long to finish on shutdown; stays under k8s' 30 s grace period. */
const DRAIN_TIMEOUT_MS = 20_000;
/** At most one resync request per this period (Bifrost restarts affect every key at once). */
const RESYNC_EVERY_MS = 5_000;

// KOBE-748: old KOBE_* names move to KAIJU_* before anything reads process.env (one release).
adoptLegacyEnv(process.env);
const config = loadConfig(process.env);
// Tracing from the Helm values, then the Site console's setting from the server (KOBE-643).
const telemetry = startTelemetry(process.env, "model-gateway", { log: logger });
// Prometheus metrics (KOBE-854) on their own port; a port in use stops the start.
const metricsServer = startMetrics(loadMetricsConfig(process.env, "model-gateway"), {
  onError: (err) => logger.warn({ err }, "metrics scrape failed"),
}).catch((err: unknown) => {
  logger.error({ err }, "metrics listener failed to start");
  process.exit(1);
});
const database = createDb(config.databaseUrl, {
  max: config.dbPoolMax,
  applicationName: "kaiju-gateway",
});
observePool("main", database.pool);
const db = database.db;
/** The member rate limiter's own small pool: fails within about 2 s (KOBE-810). */
const rateDatabase = createDb(config.databaseUrl, {
  ...MEMBER_RATE_DB,
  max: config.ratePoolMax,
  applicationName: "kaiju-gateway-rate",
});
observePool("rate", rateDatabase.pool);

const principals = new PrincipalCache(
  {
    load: (teamId, userId, sandboxId) => loadGatewayPrincipal(db, teamId, userId, sandboxId),
    requestKey: (teamId, userId) => notifyModels(db, `${MODELS_ENSURE_PREFIX}${teamId}:${userId}`),
  },
  new SecretBox(config.virtualKeySecret, VIRTUAL_KEY_PURPOSE),
  { ttlMs: config.cacheTtlMs },
);
/** Budgets and per-user rate limits (KOBE-42), enforced before Bifrost. */
const budgets = new BudgetGate(
  {
    load: (teamId, userId) =>
      withTeam(db, teamId, (tx) => loadMemberBudgetState(tx, teamId, userId)),
    prices: () => loadGatewayPrices(db),
  },
  {
    ttlMs: config.budgetCacheTtlMs,
    // Shared by all replicas, with an expiry (KOBE-120).
    reservations: new DbReservations(db, {
      ttlMs: config.reservationTtlMs,
      // Hashes the site-wide keys; the same on every replica (from the trace-span secret, which
      // authorises nothing; KOBE-521).
      salt: createHash("sha256")
        .update(`kobe.budget-reservations:${config.traceSpanSecret}`)
        .digest("hex"),
    }),
    // Settled reservations end at once: the reservation reads the spend itself (KOBE-286). A
    // running call extends its hold, so the TTL need not exceed the longest call.
    heartbeatMs: Math.floor(config.reservationTtlMs / 2),
    // The member per-minute rate, counted in Postgres across replicas (KOBE-810).
    rate: new DbMemberRate(rateDatabase.db, {
      onError: (err) => logger.warn({ err }, "member rate give-back or prune failed"),
    }),
    onError: (err) => logger.warn({ err }, "budget reservation or rate call failed"),
  },
);
const listener = new ModelsListener({
  connectionString: config.databaseUrl,
  cache: principals,
  budgets,
  logger,
});
listener.start();

/** Run lease answers, positive and negative, cached like principals (single-flight). */
const leases = new TtlCache<boolean>({ ttlMs: Math.max(config.cacheTtlMs, 1_000) });

/**
 * Run token record answers (KOBE-118). A short fixed cache (at most 2 s, whatever the principal
 * cache TTL is) bounds how long an "active" answer outlives revocation; no NOTIFY hint is used.
 */
const tokenRecords = new TtlCache<boolean>({
  ttlMs: Math.min(Math.max(config.cacheTtlMs, 1_000), 2_000),
});

/** A run's thread and owner never change: cached long, bounded (KOBE-274 sessions). */
const runSessions = new TtlCache<RunSession | undefined>({
  ttlMs: 10 * 60_000,
  maxEntries: 10_000,
  keep: (value) => value !== undefined,
});

/** A run's thinking level is fixed when it starts (KOBE-260): cached long, bounded. */
// `null`: the run has no level (cached too, review N2: the record never changes).
const runThinking = new TtlCache<ThinkingLevel | null>({
  ttlMs: 10 * 60_000,
  maxEntries: 10_000,
});

/** The run_usage ledger (KOBE-43): one row per forwarded model call, written in batches. */
const usage = new DbUsageSink({
  write: (records) => recordModelUsage(db, records),
  logger,
  onWritten: (teamId, callIds) => {
    // Drop the cached spend first, then end the calls' reservations: the next check reloads the
    // spend including these rows.
    budgets.invalidateTeam(teamId);
    budgets.settle(teamId, callIds);
    notifyModels(db, `${MODELS_SPEND_PREFIX}${teamId}`).catch((err: unknown) =>
      logger.warn({ err }, "spend hint failed"),
    );
  },
});

let lastResync = 0;
let draining = false;
const server = createModelGateway({
  verify: (token) => verifySessionToken(token, "kobe.model-gateway", config.sessionVerifyKeys),
  principals,
  // Shared eval cases for a running Orbit eval Job (KOBE-276): read from Postgres on request.
  evalCases: { load: (teamId, userId, evalId) => loadEvalCaseFile(db, teamId, userId, evalId) },
  isRunLeased: (teamId, runId, sandboxId) =>
    leases.get(`${teamId}:${runId}:${sandboxId}`, () =>
      isActiveRunLeasedTo(db, teamId, runId, sandboxId),
    ),
  runTokens: {
    // Ed25519 (KOBE-521): the public key(s) of the model-gateway pair; only the server signs.
    keys: config.sessionVerifyKeys,
    isActive: (s) => tokenRecords.get(`${s.teamId}:${s.jti}`, () => isRunTokenActive(db, s)),
    require: config.requireRunToken,
  },
  // KOBE-260: the level the server recorded when the run started.
  runThinking: (teamId, runId) =>
    runThinking.get(
      `${teamId}:${runId}`,
      async () => (await runThinkingLevelOf(db, teamId, runId)) ?? null,
    ),
  // Run traces (KOBE-274): sandbox span ids remap with the server's `k_trace` (same secret).
  tracing: {
    spanKey: deriveTraceSpanKey(new TextEncoder().encode(config.traceSpanSecret)),
    runSession: (teamId, runId) =>
      runSessions.get(`${teamId}:${runId}`, () => runSessionOf(db, teamId, runId)),
  },
  // Server-originated calls (KOBE-234): verified with the same public key(s) (KOBE-521).
  serverCalls: {
    keys: config.sessionVerifyKeys,
    replay: new ServerCallReplay(),
    runMatches: (claim) => serverCallRunMatches(db, claim),
    passRunning: (claim) => serverCallPassRunning(db, claim),
    limiter: new CallLimiter({ perSandbox: SC.concurrentPerTeam, total: SC.concurrentTotal }),
    rate: new RequestRate({ burst: SC.burstPerTeam, perSecond: SC.perSecondPerTeam }),
  },
  bifrostUrl: config.bifrostUrl,
  limiter: new CallLimiter({ perSandbox: config.maxCallsPerSandbox, total: config.maxCalls }),
  bytes: new ByteBudget({
    perSandbox: config.inflightBytesPerSandbox,
    total: config.inflightBytes,
  }),
  rate: new RequestRate({ burst: config.rateBurst, perSecond: config.ratePerSecond }),
  gate: budgets,
  sink: usage,
  onBifrostForgotKey: () => {
    if (Date.now() - lastResync < RESYNC_EVERY_MS) return;
    lastResync = Date.now();
    logger.warn("bifrost refused a known virtual key: requesting a resync");
    notifyModels(db, MODELS_RESYNC).catch((err: unknown) =>
      logger.error({ err }, "resync request failed"),
    );
  },
  logger,
  settings: { maxBodyBytes: config.maxBodyBytes, idleTimeoutMs: config.idleTimeoutMs },
  ready: () => !draining,
});
server.listen(config.port, () => {
  logger.info({ port: config.port }, "model gateway listening");
});

async function shutdown(signal: string): Promise<void> {
  if (draining) return;
  draining = true;
  logger.info({ signal }, "shutting down");
  const force = setTimeout(() => server.closeAllConnections(), DRAIN_TIMEOUT_MS);
  force.unref();
  server.closeIdleConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearTimeout(force);
  await listener.close();
  await usage.close();
  await database.close();
  await rateDatabase.close();
  await telemetry.shutdown();
  await (await metricsServer)?.close();
  process.exit(0);
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    shutdown(signal).catch((err: unknown) => {
      logger.error({ err }, "shutdown error");
      process.exit(1);
    });
  });
}
