import { PROVIDER_KEY_PURPOSE, SecretBox, headerBox } from "@kaiju/db";
import { NO_APP_CALLER } from "./apps/app-caller.js";
import { createAppIconStore, guardedIconFetch } from "./apps/app-icon.js";
import { captureKey } from "./apps/capture-ticket.js";
import { AuditAnchorLogger } from "./audit/anchor.js";
import { BackgroundTasks } from "./background.js";
import { BudgetMonitor } from "./budgets/monitor.js";
import { NO_PROBE } from "./connectors/probe.js";
import type { ServerDepsOptions } from "./deps-options.js";
import { STREAM_DEFAULTS } from "./event-stream/stream.js";
import { FeedbackScores } from "./feedback/scores.js";
import { logger } from "./logger.js";
import { configureTagFingerprintKey } from "./memory/items/tag-fingerprint.js";
import { MODEL_TOKEN_DEFAULTS } from "./models/token-limits.js";
import { createDbRunContextSource } from "./sandbox-wire/index.js";
import { configureUsageKey } from "./skills/usage-snapshot.js";
import { DEFAULT_UPLOAD_SETTINGS } from "./uploads/settings.js";
import { createAccountHelpers, createAuthParts } from "./deps/auth.js";
import { createConnectorNet } from "./deps/connectors.js";
import { createDatabases, createEventStreamParts } from "./deps/databases.js";
import { createLifecycleParts } from "./deps/lifecycle.js";
import { createMcpParts } from "./deps/mcp.js";
import { createMemoryParts } from "./deps/memory.js";
import { createPolicyParts } from "./deps/policy.js";
import { createRunAgents, createRunParts } from "./deps/runs.js";
import { createServerCallParts } from "./deps/server-calls.js";
import { AGENT_LIMIT_DEFAULTS, type ServerDeps } from "./deps/types.js";
import { createWorkspaceToolParts } from "./deps/workspace-tools.js";

export type { ServerDepsOptions } from "./deps-options.js";
export {
  AGENT_LIMIT_DEFAULTS,
  type AgentLimits,
  type NewUser,
  type ServerDeps,
} from "./deps/types.js";

/**
 * How long the deps' close waits for the run orchestrator's background tasks (KOBE-1176). They
 * are short once the router has stopped every command still waiting; this stays well inside the
 * entry point's hard exit (the drain timeout + 1 s) and the pod's termination grace period.
 */
export const RUN_DRAIN_TIMEOUT_MS = 2_000;

/**
 * Builds the server's dependencies. KOBE-1109 split the area builders into `deps/<area>.ts`; this
 * function wires them in their original order and assembles ServerDeps.
 */
export function createServerDeps(options: ServerDepsOptions): ServerDeps {
  // Catalog usage member keys are an HMAC under this secret (KOBE-339, review-341 L1).
  configureUsageKey(options.authSecret);
  // Tag fingerprints in the held Site item audit (KOBE-647, review P2-L3).
  configureTagFingerprintKey(options.authSecret);
  const { session, database, siteFactsDatabase, siteCredentialFacts } = createDatabases(options);
  const db = database.db;
  const publicOrigin = new URL(options.publicUrl).origin;
  const background = options.background ?? new BackgroundTasks();
  // SSO access mappings and context starters' app-call checks need the finished deps (bound below).
  const built: { deps?: ServerDeps } = {};
  const finished = () => built.deps;
  const authParts = createAuthParts(options, db, background, finished);
  const { auth, authAttempts } = authParts;
  const accountHelpers = createAccountHelpers(auth, db, options.setupToken);
  const stream = createEventStreamParts(options, database, session);
  const { listen } = stream;

  const policy = createPolicyParts(options, db);
  const { approvals } = policy;
  const runContext = options.sandboxWire?.runContext ?? createDbRunContextSource();
  const runAgents = createRunAgents(options, siteCredentialFacts);
  const calls = createServerCallParts(options, db, background, runAgents, finished);
  const { memoryEmbeddings, memoryVectors } = createMemoryParts(
    options,
    database,
    background,
    listen,
  );
  const tools = createWorkspaceToolParts(options, db, policy, calls.serverCallClient);
  const net = createConnectorNet(options);
  const modelTokenDefaults = options.modelTokenDefaults ?? MODEL_TOKEN_DEFAULTS;
  const { sandboxWire, runWorkspace, runs } = createRunParts(options, {
    database,
    background,
    listen,
    policy,
    serverCalls: calls.serverCalls,
    memoryEmbeddings,
    tools,
    runContext,
    net,
    runAgents,
    modelTokenDefaults,
  });
  const resourceReadCeilingMib = options.mcpResourceReadCeilingMib ?? 16;
  const mcpParts = createMcpParts(options, {
    db,
    listen,
    policy,
    runContext,
    net,
    resourceReadCeilingMib,
  });
  const budgets = new BudgetMonitor({
    db,
    listen,
    runs,
    mailer: options.mailer,
    publicUrl: publicOrigin,
    logger: logger.child({ component: "budgets" }),
  });
  const lifecycleParts = createLifecycleParts(options, {
    db,
    runs,
    projectMounts: tools.projectMounts,
    sandboxWire,
  });

  const feedbackScores = options.feedbackScores
    ? new FeedbackScores({ db, ...options.feedbackScores })
    : undefined;
  const deps: ServerDeps = {
    database,
    models: options.models
      ? {
          providerKeys: new SecretBox(options.models.providerKeySecrets, PROVIDER_KEY_PURPOSE),
          allowUnsafeEndpoints: options.models.allowUnsafeEndpoints ?? false,
          discovery: options.models.discovery,
        }
      : undefined,
    ...authParts,
    publicUrl: publicOrigin,
    retentionPaused: options.retentionPaused ?? false,
    usageRetentionMonths: options.usageRetentionMonths ?? null,
    mcpResourceReadCeilingMib: resourceReadCeilingMib,
    brandingDefaults: options.brandingDefaults ?? {},
    listen,
    eventStream: {
      hub: stream.hub,
      reader: stream.reader,
      timings: { ...STREAM_DEFAULTS, ...options.eventStream?.timings },
    },
    mailer: options.mailer,
    agentLimits: { ...AGENT_LIMIT_DEFAULTS, ...options.agents },
    background,
    auditAnchor: new AuditAnchorLogger(db, options.authSecret),
    auditForwardingDestinations: options.auditForwardingDestinations ?? [],
    auditForwardingSecrets: options.auditForwardingSecrets ?? [],
    ...lifecycleParts,
    sandboxWire,
    runs,
    runAgents,
    skillEvalJudge: calls.skillEvalJudge,
    skillManifests: calls.skillManifests,
    skillTriggerTests: calls.skillTriggerTests,
    learningPasses: calls.learningPasses,
    smartStarters: calls.smartStarters,
    contextStarters: calls.contextStarters,
    memoryEmbeddings,
    dictation: calls.dictation,
    memoryVectors,
    ...mcpParts,
    ...net,
    connectorProbe: options.connectorProbe ?? NO_PROBE,
    appCaller: options.appCaller ?? NO_APP_CALLER,
    appIcons: createAppIconStore({
      fetch: options.appIconFetch ?? guardedIconFetch(net.connectorUrlPolicy),
    }),
    ...(options.taskCaller ? { taskCaller: options.taskCaller } : {}),
    approvals,
    approvalKeys: options.approvalKeys,
    envelope: options.envelope,
    egressHeaders: options.egressHeaderSecrets ? headerBox(options.egressHeaderSecrets) : undefined,
    budgets,
    blobs: options.blobs,
    uploads: options.uploads,
    appResults: {
      key: captureKey(options.authSecret),
      store: {
        db,
        blobs: options.blobs,
        defaultQuotaBytes: (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
      },
    },
    modelTokenDefaults,
    ...tools,
    runWorkspace,
    feedbackScores,
    ...accountHelpers,
    close() {
      // Memoised: a second caller waits for the same close (the pools end once).
      closing ??= closeDeps();
      return closing;
    },
  };
  let closing: Promise<void> | undefined;
  const closeDeps = async () => {
    await approvals.stop();
    await budgets.close();
    runs.close();
    // Also waits for run-ended hooks in flight (KOBE-1175): they use the pools ended below. Its
    // router stops every command still waiting (a run start waiting for its sandbox, KOBE-1176).
    await sandboxWire.close();
    // The orchestrator's own tasks (starts, stops, sweeps) end before the pools, within a bound.
    await runs.shutdown(RUN_DRAIN_TIMEOUT_MS);
    await approvals.broker.close();
    // In-flight emails and audit writes finish before the mailer and database go away.
    await background.idle();
    await feedbackScores?.idle();
    stream.undeferRunHints();
    await stream.closeRunHints();
    await stream.hub.close();
    await listen.close();
    await stream.reader.close();
    options.mailer.close();
    await authAttempts.stop();
    await siteFactsDatabase.close();
    await stream.hintDatabase.close();
    await database.close();
  };
  built.deps = deps;
  return deps;
}
