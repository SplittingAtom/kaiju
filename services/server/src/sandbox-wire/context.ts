import type { QuestionWaiters } from "../agent-questions/waiters.js";
import type { EditorAudit } from "./editor-audit.js";
import type { SessionSigningKey } from "@kaiju/session-token";
import type { QueryEmbedder } from "../memory/embeddings/service.js";
import type { ServerCallPurpose, ToolRegistry } from "@kaiju/protocol";
import type { NotebookFiles } from "../notebooks/files.js";
import type { FileEditBases } from "./file-edit-bases.js";
import type {
  ARTIFACT_PUT_REFUSALS,
  FILE_SHARE_REFUSALS,
  MEMORY_REFUSALS,
  SKILL_DRAFT_REFUSALS,
  AGENT_DRAFT_REFUSALS,
  KaijuDb,
} from "@kaiju/db";
import type { Logger } from "pino";
import type { SandboxBus } from "./bus.js";
import type { WireTuning } from "./constants.js";
import type { TraceIntake } from "./trace-intake.js";
import type { ArtifactPutDeps } from "../artifacts/put.js";
import type { FileShareDeps } from "../files/share.js";
import type { MemoryAgentDeps } from "../memory/agent.js";
import type { ProjectMounts } from "../projects/mounts.js";
import type { ProjectCommitDeps } from "./project-commit.js";
import type { SkillDraftTool } from "../skills/drafts/tool.js";
import type { SkillDraftAgentTools } from "../skills/drafts/agent-tools/index.js";
import type { AgentDraftAgentTools } from "../agents/drafts/agent-tools/index.js";
import type { PolicyCheckDeps } from "./policy-check.js";
import type {
  RunLifecycleHooks,
  SandboxLiveness,
  SandboxTarget,
  SessionTokenVerifier,
  UiBroker,
} from "./types.js";

/** In-process counters (no metrics backend yet); logged and exposed by `SandboxWire.metrics()`. */
export interface WireMetrics {
  connectionsOpened: number;
  connectionsClosed: number;
  upgradesRefused: number;
  framesIn: number;
  framesAccepted: number;
  framesDuplicate: number;
  gaps: number;
  writes: number;
  malformedFrames: number;
  leaseViolations: number;
  lateFrames: number;
  policyChecks: number;
  commandsDelivered: number;
  runsInterrupted: number;
  runsCompleted: number;
  /** Translated events dropped for failing their protocol schema or size bound. */
  eventsDropped: number;
  /** Relayed sandbox spans (KOBE-274): exported, dropped, and frames dropped whole. */
  traceSpansRelayed: number;
  traceSpansDropped: number;
  traceFramesDropped: number;
  /** `notebook.output` frames not stored (late, out of order, over a cap; KOBE-464). */
  notebookOutputsDropped: number;
}

export function newMetrics(): WireMetrics {
  return {
    connectionsOpened: 0,
    connectionsClosed: 0,
    upgradesRefused: 0,
    framesIn: 0,
    framesAccepted: 0,
    framesDuplicate: 0,
    gaps: 0,
    writes: 0,
    malformedFrames: 0,
    leaseViolations: 0,
    lateFrames: 0,
    policyChecks: 0,
    commandsDelivered: 0,
    runsInterrupted: 0,
    runsCompleted: 0,
    eventsDropped: 0,
    traceSpansRelayed: 0,
    traceSpansDropped: 0,
    traceFramesDropped: 0,
    notebookOutputsDropped: 0,
  };
}

export type SandboxLimit =
  "frame_rate" | "byte_rate" | "frame_size" | "run_events" | "run_bytes" | "thread_entries";

export type LeaseViolation = "unknown_run" | "unknown_thread" | "unknown_command";

/** What every connection of a replica shares for relayed sandbox spans (KOBE-274). */
export interface TraceRelayContext {
  /** Per-run relay state of this replica (cap, seen-set, command spans; survives reconnects). */
  readonly runs: TraceIntake;
}

/** Everything a connection shares with its replica. */
export interface WireContext {
  readonly db: KaijuDb;
  readonly bus: SandboxBus;
  readonly tuning: WireTuning;
  readonly replicaId: string;
  /** Run token signing key (KOBE-118; Ed25519, KOBE-521); unset: no run tokens are minted. */
  readonly runTokenKey?: SessionSigningKey;
  /** Relayed sandbox spans (KOBE-274); unset (tracing off or no key): no trace context, no intake. */
  readonly traceRelay?: TraceRelayContext;
  /** Server calls a completed run may announce (KOBE-234/219); empty: none configured. */
  readonly serverCalls: readonly ServerCallPurpose[];
  /** The selector's query embedding (KOBE-409); unset: memory search is keyword-only. */
  readonly memoryEmbeddings?: QueryEmbedder;
  readonly tools: ToolRegistry;
  readonly policy: PolicyCheckDeps;
  /** Storage for `artifact.put` (KOBE-129). */
  readonly artifacts: ArtifactPutDeps;
  /** Storage for `file.share` (KOBE-150). */
  readonly fileShare: FileShareDeps;
  /** Storage, approvals and membership for `memory.put` / `memory.read` / `run.start.memory` (KOBE-156). */
  readonly memory: MemoryAgentDeps;
  /** Project file mounts (KOBE-162): refreshed at run start. Undefined in tests that don't need it. */
  readonly projectMounts?: ProjectMounts;
  /** Commits, approvals and limits for `project.commit` (KOBE-579). */
  readonly projectCommits: ProjectCommitDeps;
  /** `skill.draft_save` (KOBE-442); absent: refused as storage unavailable. */
  readonly skillDrafts?: SkillDraftTool;
  /** The agent skill draft tools (KOBE-962, `skill.draft_tool`); absent: refused as unavailable. */
  readonly skillDraftAgentTools?: SkillDraftAgentTools;
  /** The agent draft tools (KOBE-1034, `agent.draft_tool`); absent: refused as unavailable. */
  readonly agentDraftAgentTools?: AgentDraftAgentTools;
  /** Notebook files (KOBE-464, `run_python`); absent: `notebook.run` is refused. */
  readonly notebooks?: NotebookFiles;
  /** Base versions edit-list proposals apply to (KOBE-879); absent: such proposals are refused. */
  readonly fileEditBases?: FileEditBases;
  /**
   * The Site's host (`KAIJU_PUBLIC_URL`) for the git no-reply commit email (KOBE-764, GQ10); absent
   * (operator CLI, tests): `run.start` carries no git context.
   */
  readonly gitSiteHost?: string;
  /** KOBE-1169: polls held on agent questions, woken by the bus hint `ask:<id>`. */
  readonly questions?: QuestionWaiters;
  readonly ui: UiBroker;
  readonly hooks: RunLifecycleHooks;
  readonly liveness: SandboxLiveness;
  /** Verifies a `session.renew` token like an upgrade token (KOBE-483). */
  readonly verifyToken: SessionTokenVerifier;
  readonly metrics: WireMetrics;
  readonly log: Logger;
  /** Records `sandbox.lease_violation` (throttled per sandbox and violation). */
  auditViolation(
    target: SandboxTarget,
    sandboxId: string,
    violation: LeaseViolation,
    frameType: string,
  ): void;
  /** Records `sandbox.artifact_refused` (throttled per user and reason); never carries content. */
  auditArtifactRefused(
    target: SandboxTarget,
    sandboxId: string,
    refusal: {
      reason: (typeof ARTIFACT_PUT_REFUSALS)[number];
      tool: "create_artifact" | "update_artifact";
      runId: string;
      toolCallId: string;
    },
  ): void;
  /** Records `sandbox.file_share_refused` (throttled per user and reason); never carries content. */
  auditFileShareRefused(
    target: SandboxTarget,
    sandboxId: string,
    refusal: {
      reason: (typeof FILE_SHARE_REFUSALS)[number];
      runId: string;
      toolCallId: string;
    },
  ): void;
  /** Records `sandbox.agent_draft_refused` (KOBE-1034, throttled per user and reason); no names or content. */
  auditAgentDraftRefused(
    target: SandboxTarget,
    sandboxId: string,
    refusal: {
      reason: (typeof AGENT_DRAFT_REFUSALS)[number];
      runId: string;
      toolCallId: string;
    },
  ): void;
  /** Records `sandbox.skill_draft_refused` (throttled per user and reason); never carries names or content. */
  auditSkillDraftRefused(
    target: SandboxTarget,
    sandboxId: string,
    refusal: {
      reason: (typeof SKILL_DRAFT_REFUSALS)[number];
      runId: string;
      toolCallId: string;
    },
  ): void;
  /** Records `sandbox.memory_refused` (throttled per user, op and reason); never carries content. */
  auditMemoryRefused(
    target: SandboxTarget,
    sandboxId: string,
    refusal: {
      op: "put" | "read";
      reason: (typeof MEMORY_REFUSALS)[number];
      scope?: "user" | "project";
      runId: string;
      toolCallId?: string;
    },
  ): void;
  /** Records `sandbox.token_rejected` (throttled): a signed token refused after verification. */
  auditTokenRejected(
    claims: { sandboxId: string; teamId: string; userId: string },
    reason: "not_live" | "not_allowed" | "sandbox_mismatch",
  ): void;
  /** Records `sandbox.limit_exceeded` (throttled per sandbox and limit). */
  auditLimit(target: SandboxTarget, sandboxId: string, limit: SandboxLimit, runId?: string): void;
  /** Records a `run.editor_*` row (KOBE-848), every outcome; never throttled, never content. */
  auditEditor(target: SandboxTarget, event: EditorAudit): void;
  /** A command requested on this replica has a result (skip waiting for the NOTIFY round trip). */
  localResult(commandId: string): void;
  /** Tells KOBE-30 (hooks) that the wire ended a run; never throws. */
  runEnded(event: {
    teamId: string;
    runId: string;
    threadId: string;
    status: "completed" | "failed" | "interrupted";
  }): void;
  /** Whether (team, user) still may run a sandbox: account active and team member. */
  principalAllowed(target: SandboxTarget): Promise<boolean>;
}
