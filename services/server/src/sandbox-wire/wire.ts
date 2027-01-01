import { QuestionWaiters } from "../agent-questions/waiters.js";
import type { RepoCommitWiring } from "../git/repo-commit/dispatch.js";
import type { SessionSigningKey } from "@kaiju/session-token";
import type { QueryEmbedder } from "../memory/embeddings/service.js";
import { randomUUID } from "node:crypto";
import type { NotebookFiles } from "../notebooks/files.js";
import { countUpgradeRefusal } from "./refusals.js";
import type { FileEditBases } from "./file-edit-bases.js";
import type { Server } from "node:http";
import {
  MAX_RUN_TOKEN_TTL_SECONDS,
  type PolicyEngine,
  type ServerCallPurpose,
  type ToolRegistry,
  type WorkspaceSyncStatus,
} from "@kaiju/protocol";
import { z } from "zod";
import {
  countBackgroundFailure,
  recordRunRootSpan,
  spanRelay,
  telemetryState,
} from "@kaiju/telemetry";
import { SYSTEM_ACTOR, eq, getMembership, users, withTeam, type KaijuDb } from "@kaiju/db";
import { logger as rootLogger } from "../logger.js";
import { recordAudit, type ServerAuditEvent } from "../audit/record.js";
import { BackgroundTasks } from "../background.js";
import type { ApprovalVerifier } from "../approvals/verify.js";
import type { BlobStore } from "../retention/blobs.js";
import {
  DEFAULT_TEAM_MAX_OBJECTS,
  DEFAULT_UPLOAD_SETTINGS,
  type UploadSettings,
} from "../uploads/settings.js";
import type { ProjectMounts } from "../projects/mounts.js";
import { createPolicyEngine } from "../policy/engine.js";
import { createToolRegistry } from "../policy/registry.js";
import { createDbRuleSource, createDbSettingsSource } from "../policy/rule-store.js";
import { createSandboxBus, type BusHint } from "./bus.js";
import type { ListenClient } from "../pg-listen.js";
import { SandboxConnection } from "./connection.js";
import { WIRE_DEFAULTS, type WireTuning } from "./constants.js";
import { newMetrics, type LeaseViolation, type WireContext, type WireMetrics } from "./context.js";
import { attachSandboxGateway } from "./gateway.js";
import { DENY_APPROVALS } from "./policy-check.js";
import { ConnectionRegistry } from "./registry.js";
import { syncNowRequests, type SyncNowTarget } from "./sync-now.js";
import type { SkillDraftTool } from "../skills/drafts/tool.js";
import type { SkillDraftAgentTools } from "../skills/drafts/agent-tools/index.js";
import type { AgentDraftAgentTools } from "../agents/drafts/agent-tools/index.js";
import { CommandRouter } from "./router.js";
import { RelayBudget } from "./trace-budget.js";
import { TraceIntake } from "./trace-intake.js";
import { sweepOnce, type SweepResult } from "./sweeper.js";
import { startJitteredLoop } from "../loops.js";
import type {
  ApprovalBroker,
  RunLifecycleHooks,
  RunPolicyContextSource,
  SandboxLiveness,
  SandboxRouter,
  SandboxTarget,
  SandboxWaker,
  SessionTokenVerifier,
  UiBroker,
} from "./types.js";

export interface SandboxWireOptions {
  readonly db: KaijuDb;
  /**
   * App-role URL for a LISTEN connection of the wire's own, used only without `listen` (the
   * operator CLI's router-only replica). Direct or session-mode pooler.
   */
  readonly databaseUrl: string;
  /** The process's shared LISTEN connection (KOBE-704). */
  readonly listen?: ListenClient;
  readonly engine?: PolicyEngine;
  readonly tools?: ToolRegistry;
  readonly approvals?: ApprovalBroker;
  /** Verifies and consumes signed approvals (project `remember`, KOBE-156); unset: none verifies. */
  readonly approvalVerifier?: ApprovalVerifier;
  readonly ui?: UiBroker;
  readonly hooks?: RunLifecycleHooks;
  /** Run policy inputs incl. the approval-mode floor (`createDbRunContextSource()` in production). */
  readonly runContext: RunPolicyContextSource;
  readonly waker?: SandboxWaker;
  /** Object storage for `artifact.put` (KOBE-129); unset: artifacts answer `storage_failed`. */
  readonly blobs?: BlobStore;
  /** Upload limits and storage quota default, applied to `file.share` too (KOBE-150). */
  readonly uploads?: UploadSettings;
  /** Project file mounts: refreshed at run start (KOBE-162). */
  readonly projectMounts?: ProjectMounts;
  /** `skill.draft_save` (KOBE-442); unset: refused as storage unavailable. */
  readonly skillDrafts?: SkillDraftTool;
  /** The agent skill draft tools (KOBE-962); unset: refused as unavailable. */
  readonly skillDraftAgentTools?: SkillDraftAgentTools;
  /** The agent draft tools (KOBE-1034); unset: refused as unavailable. */
  readonly agentDraftAgentTools?: AgentDraftAgentTools;
  /** Notebook files (KOBE-464): `run_python` reads cells and saves outputs through them. */
  readonly notebooks?: NotebookFiles;
  /** Base versions edit-list proposals apply to (KOBE-879); unset: such proposals are refused. */
  readonly fileEditBases?: FileEditBases;
  /** The Site's host for the git no-reply commit email (KOBE-764); absent: no `run.start.git`. */
  readonly gitSiteHost?: string;
  /**
   * KOBE-767: what an agent's `commit_project` on a Repo needs to reach the git host (read on use);
   * absent: a Repo refuses Kaiju commits as before.
   */
  readonly repoCommit?: () => RepoCommitWiring;
  readonly tuning?: Partial<WireTuning>;
  /** The model-gateway Ed25519 signing key (KOBE-118/521); unset: `run.start` carries no run token. */
  readonly runTokenKey?: SessionSigningKey;
  /** `k_trace` (KOBE-274); unset: sandboxes get no trace context and send no spans. */
  readonly traceSpanKey?: Uint8Array;
  /** Server calls a completed run may announce (KOBE-234/219); unset: none. */
  readonly serverCalls?: readonly ServerCallPurpose[];
  /** The selector's query embedding (KOBE-409); unset: memory search is keyword-only. */
  readonly memoryEmbeddings?: QueryEmbedder;
  /** Connections one replica accepts. */
  readonly maxConnections?: number;
  /** Run the lost-sandbox sweep on a timer (default true; tests call `sweep()`). */
  readonly sweep?: boolean;
  /** Off-path work (audit rows of refused tokens and violations); the server's shared tracker. */
  readonly background?: BackgroundTasks;
}

export interface SandboxWire {
  readonly replicaId: string;
  readonly router: SandboxRouter;
  /**
   * Serves `/v1/sandbox/connect` on `server` — the sandbox listener (KOBE-22 port 8081), never the
   * user API. `verify` and `liveness` come from the sandbox provider. Returns a detach function.
   */
  attach(
    server: Server,
    auth: { readonly verify: SessionTokenVerifier; readonly liveness: SandboxLiveness },
  ): () => void;
  /** Closes every connection of a user on every replica (deactivation, KOBE-13 lifecycle hook). */
  /**
   * Re-checks every connection of a user on every replica (account active, still a member of the
   * connection's team, sandbox live) and closes those no longer allowed: deactivation (KOBE-13
   * lifecycle hook) and team member removal call it.
   */
  revalidateUser(userId: string): Promise<void>;
  /**
   * Called on every replica when a user must be re-checked (deactivation, team removal): other
   * caches of "this sandbox's user may act" (workspace sync, KOBE-27) drop their entries.
   */
  onUserRevalidate(listener: (userId: string) => void): () => void;
  /**
   * Refresh in the Files panel (KOBE-599): ask the member's running sandbox to push now and wait
   * for it, at most `timeoutMs` (`sync-now.ts`). Never rejects for sandbox-side problems. With
   * `projectId` (KOBE-1201), `synced` also means the member's checkout of that project then held
   * nothing the server does not have.
   */
  syncWorkspace(
    target: SyncNowTarget,
    timeoutMs: number,
    projectId?: string,
  ): Promise<WorkspaceSyncStatus>;
  /** One lost-sandbox sweep + command expiry now. */
  sweep(): Promise<SweepResult>;
  metrics(): WireMetrics & { readonly connections: number; readonly waiting: number };
  /**
   * Resolves once no run-ended hook is in flight, including ones started while waiting
   * (KOBE-1175); `close()` waits for them too.
   */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/** Kaiju v1 has no UI for Pi extension dialogs: dialogs are cancelled, notifications ignored. */
export const CANCEL_DIALOGS: UiBroker = {
  handle({ request }) {
    const dialog = ["select", "confirm", "input", "editor"].includes(request.method);
    return Promise.resolve(
      dialog ? { type: "extension_ui_response", id: request.id, cancelled: true } : undefined,
    );
  },
};

/** Fails fast at startup: an out-of-range TTL would fail every run.start in the lease transaction. */
function assertRunTokenTtl(ttl: number): void {
  const parsed = z.number().int().min(60).max(MAX_RUN_TOKEN_TTL_SECONDS).safeParse(ttl);
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration: runTokenTtlSeconds must be an integer between 60 and ${MAX_RUN_TOKEN_TTL_SECONDS}`,
    );
  }
}

const NO_WAKE: SandboxWaker = { wake: () => Promise.resolve() };
const NOT_LIVE: SandboxLiveness = { isLive: () => Promise.resolve(false) };
const VIOLATION_AUDIT_EVERY_MS = 5 * 60_000;

export function createSandboxWire(options: SandboxWireOptions): SandboxWire {
  const replicaId = randomUUID();
  const log = rootLogger.child({ component: "sandbox-wire", replica: replicaId.slice(0, 8) });
  const tuning: WireTuning = { ...WIRE_DEFAULTS, ...options.tuning };
  assertRunTokenTtl(tuning.runTokenTtlSeconds);
  const db = options.db;
  const metrics = newMetrics();
  const background = options.background ?? new BackgroundTasks();
  const tools = options.tools ?? createToolRegistry();
  const engine =
    options.engine ??
    createPolicyEngine({
      rules: createDbRuleSource(db),
      settings: createDbSettingsSource(db),
      registry: tools,
      onError: (err) => log.error({ err }, "policy engine error (denied)"),
    });
  const approvals = options.approvals ?? DENY_APPROVALS;
  let liveness: SandboxLiveness = NOT_LIVE;
  let verifyToken: SessionTokenVerifier = () => {
    throw new Error("sandbox listener not attached");
  };
  const userListeners = new Set<(userId: string) => void>();
  const violationAudits = new Map<string, number>();
  /** Polls held on agent questions (KOBE-1169), woken by `ask:<id>` hints. */
  const questions = new QuestionWaiters();

  const onHint = (hint: BusHint) => {
    switch (hint.kind) {
      case "cmd":
        registry.get(hint.id)?.pokeCommands();
        return;
      case "res":
        router.onResult(hint.id);
        return;
      case "kick":
        registry.get(hint.id)?.close("replaced", "replaced by a newer connection");
        return;
      case "user":
        for (const c of registry.forUser(hint.id)) c.revalidate();
        for (const listener of userListeners) listener(hint.id);
        return;
      case "hib":
        registry.get(hint.id)?.close("hibernating", "sandbox hibernating");
        return;
      case "apr":
        approvals.onHint?.(hint.id);
        return;
      case "ask":
        questions.onHint(hint.id);
        return;
      case "mv":
        registry.get(hint.id)?.workspaceMoved();
        return;
      case "sync":
        registry.get(hint.id)?.workspaceSyncNow(hint.request);
        return;
      case "syncp":
        registry.get(hint.id)?.workspaceSyncNow(hint.request, hint.project);
        return;
      case "synced":
      case "unsynced":
        syncNow.answered(hint.id, hint.kind === "synced");
        return;
    }
  };
  const bus = createSandboxBus({
    ...(options.listen ? { listen: options.listen } : { connectionString: options.databaseUrl }),
    onHint,
    onResync: () => {
      router.resync();
      approvals.onResync?.();
      questions.onResync();
      for (const c of registry.all()) c.pokeCommands();
    },
    reconnectMinMs: tuning.reconnectMinMs,
    reconnectMaxMs: tuning.reconnectMaxMs,
  });
  // Hints and resyncs only arrive after bus.start() below, when both exist.
  const registry = new ConnectionRegistry(db, bus, replicaId);
  const syncNow = syncNowRequests(db, bus, tuning.staleConnectionMs);
  // KOBE-643: tracing can be switched on and off while the process runs, so the intake exists
  // whenever spans could be relayed and reads the setting in force on every frame.
  const traceRelay = options.traceSpanKey
    ? {
        runs: new TraceIntake({
          key: options.traceSpanKey,
          budget: new RelayBudget(),
          captureContent: () => telemetryState().captureContent,
          counters: metrics,
          offer: (spans) => spanRelay()?.offer(spans) ?? 0,
          recordRoot: recordRunRootSpan,
        }),
      }
    : undefined;
  const router = new CommandRouter({
    db,
    bus,
    tuning,
    replicaId,
    registry,
    waker: options.waker ?? NO_WAKE,
    log,
    // Any replica may request a start (the scheduler too); the delivering one strips the context
    // when it does not relay spans or the agent cannot take it.
    traceRuns: () => telemetryState().enabled,
  });
  bus.start();

  /** Run-ended hooks in flight (bind the prompt entry, advance the thread's queue). */
  const runEnds = new Set<Promise<void>>();
  const runEndsIdle = async (): Promise<void> => {
    while (runEnds.size > 0) await Promise.allSettled([...runEnds]);
  };

  const principalAllowed = async (target: SandboxTarget): Promise<boolean> => {
    const [account] = await db
      .select({ deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(eq(users.id, target.userId));
    if (!account || account.deactivatedAt !== null) return false;
    return (await getMembership(db, target.teamId, target.userId)) !== null;
  };

  /** One audit row per key per 5 minutes per replica: a looping sandbox can't flood the log. */
  const throttledAudit = (key: string, teamId: string, event: ServerAuditEvent) => {
    const last = violationAudits.get(key) ?? 0;
    if (Date.now() - last < VIOLATION_AUDIT_EVERY_MS) return;
    if (violationAudits.size > 10_000) violationAudits.clear();
    violationAudits.set(key, Date.now());
    // Off the frame path, but tracked: shutdown (and tests) wait for it.
    background.run(
      "could not record a sandbox audit event",
      () => withTeam(db, teamId, (tx) => recordAudit(tx, event)),
      { component: "sandbox-wire", action: event.action },
    );
  };
  const auditTokenRejected = (
    claims: { sandboxId: string; teamId: string; userId: string },
    reason: "not_live" | "not_allowed" | "sandbox_mismatch",
  ) =>
    throttledAudit(`${claims.teamId}:${claims.userId}:token:${reason}`, claims.teamId, {
      action: "sandbox.token_rejected",
      actor: SYSTEM_ACTOR,
      teamId: claims.teamId,
      target: { sandboxId: claims.sandboxId, userId: claims.userId, reason },
    });

  const hooks = options.hooks ?? {};
  const ctx: WireContext = {
    db,
    bus,
    questions,
    tuning,
    replicaId,
    ...(options.runTokenKey ? { runTokenKey: options.runTokenKey } : {}),
    ...(traceRelay ? { traceRelay } : {}),
    serverCalls: options.serverCalls ?? [],
    ...(options.memoryEmbeddings ? { memoryEmbeddings: options.memoryEmbeddings } : {}),
    tools,
    policy: {
      db,
      engine,
      registry: tools,
      approvals,
      runContext: options.runContext,
      runMaxEvents: tuning.runMaxEvents,
    },
    artifacts: { db, blobs: options.blobs, runMaxEvents: tuning.runMaxEvents },
    fileShare: {
      db,
      blobs: options.blobs,
      settings: options.uploads ?? DEFAULT_UPLOAD_SETTINGS,
      runMaxEvents: tuning.runMaxEvents,
    },
    memory: {
      db,
      blobs: options.blobs,
      runMaxEvents: tuning.runMaxEvents,
      approvals,
      verifier: options.approvalVerifier,
      log,
      ...(options.memoryEmbeddings ? { embeddings: options.memoryEmbeddings } : {}),
    },
    ...(options.projectMounts ? { projectMounts: options.projectMounts } : {}),
    projectCommits: {
      commit: {
        db,
        blobs: options.blobs,
        mounts: options.projectMounts,
        limits: {
          quotaDefaultBytes: (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
          maxObjectsDefault:
            (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultMaxObjects ??
            DEFAULT_TEAM_MAX_OBJECTS,
          maxFileBytes: (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).maxFileBytes,
        },
        log,
      },
      approvals,
      verifier: options.approvalVerifier,
      runMaxEvents: tuning.runMaxEvents,
      log,
      ...(options.repoCommit ? { repo: options.repoCommit } : {}),
    },
    ...(options.skillDrafts ? { skillDrafts: options.skillDrafts } : {}),
    ...(options.skillDraftAgentTools ? { skillDraftAgentTools: options.skillDraftAgentTools } : {}),
    ...(options.agentDraftAgentTools ? { agentDraftAgentTools: options.agentDraftAgentTools } : {}),
    ...(options.notebooks ? { notebooks: options.notebooks } : {}),
    ...(options.fileEditBases ? { fileEditBases: options.fileEditBases } : {}),
    ...(options.gitSiteHost ? { gitSiteHost: options.gitSiteHost } : {}),
    ui: options.ui ?? CANCEL_DIALOGS,
    hooks,
    get liveness() {
      return liveness;
    },
    get verifyToken() {
      return verifyToken;
    },
    metrics,
    log,
    auditViolation(target, sandboxId, violation: LeaseViolation, frameType) {
      throttledAudit(`${target.teamId}:${target.userId}:${violation}`, target.teamId, {
        action: "sandbox.lease_violation",
        actor: SYSTEM_ACTOR,
        teamId: target.teamId,
        target: { sandboxId, userId: target.userId, violation, frameType },
      });
    },
    auditLimit(target, sandboxId, limit, runId) {
      throttledAudit(`${target.teamId}:${target.userId}:${limit}`, target.teamId, {
        action: "sandbox.limit_exceeded",
        actor: SYSTEM_ACTOR,
        teamId: target.teamId,
        target: { sandboxId, userId: target.userId, limit, ...(runId ? { runId } : {}) },
      });
    },
    auditEditor(target, event) {
      const ids = {
        userId: target.userId,
        threadId: event.threadId,
        runId: event.runId,
        toolCallId: event.toolCallId,
      };
      const row: ServerAuditEvent =
        event.action === "run.editor_run"
          ? {
              action: event.action,
              actor: SYSTEM_ACTOR,
              teamId: target.teamId,
              target: { ...ids, status: event.status },
            }
          : {
              action: event.action,
              actor: SYSTEM_ACTOR,
              teamId: target.teamId,
              target: { ...ids, what: event.what, outcome: event.outcome },
            };
      background.run(
        `could not record ${event.action}`,
        () => withTeam(db, target.teamId, (tx) => recordAudit(tx, row)),
        { component: "sandbox-wire", action: event.action },
      );
    },
    auditArtifactRefused(target, sandboxId, refusal) {
      throttledAudit(
        `${target.teamId}:${target.userId}:artifact:${refusal.reason}`,
        target.teamId,
        {
          action: "sandbox.artifact_refused",
          actor: SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            reason: refusal.reason,
            tool: refusal.tool,
            runId: refusal.runId,
            toolCallId: refusal.toolCallId,
          },
        },
      );
    },
    auditFileShareRefused(target, sandboxId, refusal) {
      throttledAudit(
        `${target.teamId}:${target.userId}:file_share:${refusal.reason}`,
        target.teamId,
        {
          action: "sandbox.file_share_refused",
          actor: SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            reason: refusal.reason,
            runId: refusal.runId,
            toolCallId: refusal.toolCallId,
          },
        },
      );
    },
    auditAgentDraftRefused(target, sandboxId, refusal) {
      throttledAudit(
        `${target.teamId}:${target.userId}:agent_draft:${refusal.reason}`,
        target.teamId,
        {
          action: "sandbox.agent_draft_refused",
          actor: SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            reason: refusal.reason,
            runId: refusal.runId,
            toolCallId: refusal.toolCallId,
          },
        },
      );
    },
    auditSkillDraftRefused(target, sandboxId, refusal) {
      throttledAudit(
        `${target.teamId}:${target.userId}:skill_draft:${refusal.reason}`,
        target.teamId,
        {
          action: "sandbox.skill_draft_refused",
          actor: SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            reason: refusal.reason,
            runId: refusal.runId,
            toolCallId: refusal.toolCallId,
          },
        },
      );
    },
    auditMemoryRefused(target, sandboxId, refusal) {
      throttledAudit(
        `${target.teamId}:${target.userId}:memory:${refusal.op}:${refusal.reason}`,
        target.teamId,
        {
          action: "sandbox.memory_refused",
          actor: SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            op: refusal.op,
            reason: refusal.reason,
            ...(refusal.scope ? { scope: refusal.scope } : {}),
            runId: refusal.runId,
            ...(refusal.toolCallId ? { toolCallId: refusal.toolCallId } : {}),
          },
        },
      );
    },
    auditTokenRejected,
    localResult: (id) => router.onResult(id),
    runEnded(event) {
      // KOBE-1175: tracked, so close() (before the deps end the pools) and idle() wait for it.
      const task: Promise<void> = Promise.resolve()
        .then(() => hooks.onRunEnded?.(event))
        .then(
          () => undefined,
          (err: unknown) => {
            countBackgroundFailure("run-ended");
            log.error({ err, run_id: event.runId }, "run-ended hook failed");
          },
        )
        .finally(() => runEnds.delete(task));
      runEnds.add(task);
    },
    principalAllowed,
  };

  const sweep = async (): Promise<SweepResult> => {
    const result = await sweepOnce(db, bus, tuning, log);
    for (const run of result.interrupted) {
      metrics.runsInterrupted += 1;
      ctx.runEnded({ ...run, status: "interrupted" });
    }
    if (result.interrupted.length > 0) {
      log.warn({ runs: result.interrupted.length }, "interrupted runs of lost sandboxes");
    }
    return result;
  };
  // KOBE-1156: close() waits for a sweep in flight (the deps end the pools right after it).
  const stopSweep =
    options.sweep === false
      ? undefined
      : startJitteredLoop(tuning.sweepMs, sweep, (err: unknown) => {
          countBackgroundFailure("sandbox-wire-sweep");
          log.error({ err }, "sandbox sweep failed");
        });

  const detachers: (() => void)[] = [];
  let sockets = 0;
  let closed = false;

  return {
    replicaId,
    router,
    attach(server, auth) {
      liveness = auth.liveness;
      verifyToken = auth.verify;
      const detach = attachSandboxGateway(server, {
        verify: auth.verify,
        liveness: auth.liveness,
        principalAllowed,
        onTokenRejected: auditTokenRejected,
        log,
        maxConnections: options.maxConnections ?? 5_000,
        connections: () => sockets,
        attemptBurst: tuning.upgradeBurst,
        attemptsPerSec: tuning.upgradeRatePerSec,
        onRefused: (status, reason) => {
          metrics.upgradesRefused += 1;
          countUpgradeRefusal(reason);
          log.info({ status, reason }, "sandbox upgrade refused");
        },
        accept: (socket, claims) => {
          if (closed) {
            socket.close(1001, "server shutting down");
            return;
          }
          sockets += 1;
          socket.once("close", () => {
            sockets -= 1;
          });
          new SandboxConnection(
            ctx,
            socket,
            {
              sandboxId: claims.sub,
              teamId: claims.team_id,
              userId: claims.user_id,
              ...(claims.eval_thread === undefined ? {} : { evalThreadId: claims.eval_thread }),
              exp: claims.exp,
            },
            registry,
          ).start();
        },
      });
      detachers.push(detach);
      return detach;
    },
    async revalidateUser(userId) {
      for (const c of registry.forUser(userId)) c.revalidate();
      for (const listener of userListeners) listener(userId);
      await bus.notify(db, { kind: "user", id: userId });
    },
    onUserRevalidate(listener) {
      userListeners.add(listener);
      return () => userListeners.delete(listener);
    },
    syncWorkspace: (target, timeoutMs, projectId) =>
      closed ? Promise.resolve("not_synced") : syncNow.request(target, timeoutMs, projectId),
    sweep,
    metrics() {
      return { ...metrics, connections: registry.size, waiting: router.waiting };
    },
    idle: runEndsIdle,
    async close() {
      if (closed) return;
      closed = true;
      const swept = stopSweep?.();
      for (const detach of detachers) detach();
      router.close();
      syncNow.close();
      // Sandboxes reconnect to another replica and resume from their durable cursors.
      for (const c of registry.all()) c.close("internal", "server shutting down");
      // Ended runs' roots now (their grace timers would outlive the replica).
      traceRelay?.runs.close();
      await swept;
      // Run ends the sweep or the last frames reported (KOBE-1175).
      await runEndsIdle();
      await bus.close();
    },
  };
}
