import type { KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { withAgentScenarios } from "../agents/scenarios/resolver.js";
import type { BackgroundTasks } from "../background.js";
import { DB_RUN_BUDGET_GATE } from "../budgets/run-gate.js";
import { repoCommitWiring } from "../git/repo-commit/wiring.js";
import { logger } from "../logger.js";
import type { MemoryEmbeddings } from "../memory/embeddings/service.js";
import type { ModelTokenDefaults } from "../models/token-limits.js";
import type { ListenClient } from "../pg-listen.js";
import {
  DbRunOrchestrator,
  PINNED_AGENTS,
  createRunWorkspace,
  withDraftTests,
  withSkillEvals,
  type RunWorkspaceSlot,
  type ServerRunOrchestrator,
} from "../runs/index.js";
import type { RunAgentResolver } from "../runs/seams.js";
import { withSiteCredentialFacts } from "../runs/site-facts.js";
import { createSandboxWire, type SandboxWire } from "../sandbox-wire/index.js";
import type { RunPolicyContextSource } from "../sandbox-wire/types.js";
import type { ConnectorNet } from "./connectors.js";
import type { Databases } from "./databases.js";
import type { PolicyParts } from "./policy.js";
import type { ServerCallParts } from "./server-calls.js";
import type { WorkspaceToolParts } from "./workspace-tools.js";

/**
 * The run orchestrator's agent resolver. Workbench test chats (KOBE-323) run their draft alone,
 * whatever resolver runs the rest. Agent scenario executions (KOBE-1032) are eval threads that
 * run the agent as it is.
 */
export function createRunAgents(
  options: ServerDepsOptions,
  siteCredentialFacts: Databases["siteCredentialFacts"],
): RunAgentResolver {
  return withAgentScenarios(
    withSkillEvals(
      withDraftTests(
        withSiteCredentialFacts(options.runs?.agents ?? PINNED_AGENTS, siteCredentialFacts),
        options.blobs,
      ),
    ),
  );
}

export interface RunInputs {
  readonly database: KaijuDatabase;
  readonly background: BackgroundTasks;
  readonly listen: ListenClient;
  readonly policy: PolicyParts;
  readonly serverCalls: ServerCallParts["serverCalls"];
  readonly memoryEmbeddings: MemoryEmbeddings;
  readonly tools: WorkspaceToolParts;
  readonly runContext: RunPolicyContextSource;
  readonly net: ConnectorNet;
  readonly runAgents: RunAgentResolver;
  readonly modelTokenDefaults: ModelTokenDefaults;
}

export interface RunParts {
  readonly sandboxWire: SandboxWire;
  readonly runWorkspace: RunWorkspaceSlot;
  readonly runs: ServerRunOrchestrator;
}

/**
 * The sandbox wire (KOBE-24) and the run orchestrator (KOBE-30), bound to each other and to the
 * approvals and draft tools (KOBE-1109: from createServerDeps, unchanged).
 */
export function createRunParts(options: ServerDepsOptions, inputs: RunInputs): RunParts {
  const { database, background, listen, policy, serverCalls, memoryEmbeddings, tools } = inputs;
  const { approvals } = policy;
  // The wire is created first (the orchestrator needs its router); its run-ended hook reaches the
  // orchestrator through this late binding.
  const late: { runs?: ServerRunOrchestrator } = {};
  const extraHooks = options.sandboxWire?.hooks;
  const sandboxWire = createSandboxWire({
    tools: policy.toolRegistry,
    engine: policy.policyEngine,
    ...options.sandboxWire,
    serverCalls: serverCalls.purposes,
    memoryEmbeddings,
    approvals: options.sandboxWire?.approvals ?? approvals.broker,
    approvalVerifier: options.sandboxWire?.approvalVerifier ?? approvals.verifier,
    background,
    runContext: inputs.runContext,
    ...(options.blobs ? { blobs: options.blobs } : {}),
    ...(options.uploads ? { uploads: options.uploads } : {}),
    projectMounts: tools.projectMounts,
    skillDrafts: tools.skillDraftTool,
    skillDraftAgentTools: tools.skillDraftAgentTools,
    agentDraftAgentTools: tools.agentDraftAgentTools,
    notebooks: tools.notebookFiles,
    fileEditBases: tools.fileEditBases,
    gitSiteHost: new URL(options.publicUrl).hostname,
    // KOBE-767: read on use.
    repoCommit: () =>
      repoCommitWiring({
        database,
        envelope: options.envelope,
        gitHostNet: inputs.net.gitHostNet,
        publicUrl: options.publicUrl,
        blobs: options.blobs,
        log: logger,
      }),
    hooks: {
      async onRunEnded(event) {
        if (event.status === "completed") serverCalls.afterRunCompleted(event);
        try {
          await extraHooks?.onRunEnded?.(event);
        } finally {
          await late.runs?.onRunEnded(event);
        }
      },
    },
    db: database.db,
    databaseUrl: options.databaseUrl,
    listen,
  });
  // Attachments and the viewed file (KOBE-144, KOBE-462); `startup/server.ts` binds the workspace store.
  const runWorkspace = createRunWorkspace();
  const runs: ServerRunOrchestrator = new DbRunOrchestrator({
    ...options.runs,
    isolation: options.isolation,
    notebooks: tools.notebookFiles,
    workspace: runWorkspace,
    modelTokenDefaults: inputs.modelTokenDefaults,
    agents: inputs.runAgents,
    budget: options.runs?.budget ?? DB_RUN_BUDGET_GATE,
    db: database.db,
    router: sandboxWire.router,
    // KOBE-409 review M1: the query embedding starts as the run's start is sent.
    prefetchQuery: (query) => memoryEmbeddings.prefetchQuery(query),
  });
  late.runs = runs;
  tools.skillDraftAgentTools.use({
    submit: (actor, command) => runs.submitMessage(actor, command),
  });
  tools.agentDraftAgentTools.use({
    submit: (actor, command) => runs.submitMessage(actor, command),
  });
  approvals.bind({
    router: sandboxWire.router,
    onRunEnded: (event) => runs.onRunEnded(event),
  });
  return { sandboxWire, runWorkspace, runs };
}
