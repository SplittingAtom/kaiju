import type { Envelope, KaijuDatabase, SecretBox } from "@kaiju/db";
import type { GitHostNet } from "../git-hosts/http.js";
import type { AppCaller } from "../apps/app-caller.js";
import type { AppIconStore } from "../apps/app-icon.js";
import type { AppResultsDeps } from "../apps/results.js";
import type { TaskCaller } from "../mcp/tasks/caller.js";
import type { NotebookFiles } from "../notebooks/files.js";
import type { FileEditBases } from "../sandbox-wire/file-edit-bases.js";
import type { ForwardDestination } from "../audit/forward/types.js";
import type { ApprovalService, ApprovalKeyring } from "../approvals/index.js";
import type { AuditAnchorLogger } from "../audit/anchor.js";
import type { AuthAttemptAudit } from "../audit/attempts.js";
import type { BackgroundTasks } from "../background.js";
import type { KaijuAuth } from "../auth/auth.js";
import type { ClientIpWatch } from "../auth/client-ip-watch.js";
import type { SignInThrottle } from "../auth/sign-in-throttle.js";
import type { RunEventHub } from "../event-stream/hub.js";
import type { StreamReader } from "../event-stream/read.js";
import type { StreamTimings } from "../event-stream/stream.js";
import { DEFAULT_VERSION_LIMITS } from "../agents/versions.js";
import type { Mailer } from "../mail/mailer.js";
import type { RateLimitRule } from "../rate-limit.js";
import type { ModelDiscovery } from "../models/discovery.js";
import type { ModelTokenDefaults } from "../models/token-limits.js";
import type { SandboxWire } from "../sandbox-wire/index.js";
import type { RunWorkspaceSlot, ServerRunOrchestrator } from "../runs/index.js";
import type { RunAgentResolver } from "../runs/seams.js";
import type { Offboarding } from "../offboarding/index.js";
import type { WorkspaceRebuild } from "../sandbox-lifecycle/rebuild.js";
import type { TeamHibernator } from "../workspace-deletion/hibernate.js";
import type { UserLifecycle } from "../users/lifecycle.js";
import type { ConnectorUrlPolicy } from "../connectors/url-policy.js";
import type { ConnectorProbe } from "../connectors/probe.js";
import type { McpService } from "../mcp/service.js";
import type { KaijuMcpService } from "../kaiju-mcp/service.js";
import type { GitMcpService } from "../git-tools/mcp-service.js";
import type { BudgetMonitor } from "../budgets/monitor.js";
import type { BlobStore } from "../retention/blobs.js";
import type { ProjectMounts } from "../projects/mounts.js";
import type { SkillDraftTool } from "../skills/drafts/tool.js";
import type { SkillDraftAgentTools } from "../skills/drafts/agent-tools/index.js";
import type { AgentDraftAgentTools } from "../agents/drafts/agent-tools/index.js";
import type { SmartStarters } from "../smart-starters/refresh.js";
import type { TranscriptionClient } from "../dictation/client.js";
import type { VectorBackfill } from "../memory/embeddings/backfill.js";
import type { MemoryEmbeddings } from "../memory/embeddings/service.js";
import type { SkillManifestGenerator } from "../skills/manifest/index.js";
import type { TriggerTester } from "../skills/trigger-test/tester.js";
import type { ContextStarters } from "../context-starters/service.js";
import type { LearningPasses } from "../memory/learn/run.js";
import type { SkillEvalJudge } from "../skills/evals/judge.js";
import type { UploadSettings } from "../uploads/settings.js";
import type { FeedbackScores } from "../feedback/scores.js";
import type { BrandingDefaults } from "../branding/defaults-config.js";
import type { SsoNet } from "../sso/net.js";
import type { ProviderStore } from "../sso/providers.js";
import type { SsoSettings } from "../sso/settings.js";
import type { ListenClient } from "../pg-listen.js";

/** The shape of `createServerDeps`' result (KOBE-1109: split out of deps.ts unchanged). */

/** Limits on publishing agent versions (KOBE-46 review M3). */
export interface AgentLimits {
  /** Versions per agent (config `KAIJU_AGENT_MAX_VERSIONS`). */
  readonly maxVersions: number;
  /** Publishes + rollbacks per user, across agents. */
  readonly publishRate: RateLimitRule;
}

export const AGENT_LIMIT_DEFAULTS: AgentLimits = {
  maxVersions: DEFAULT_VERSION_LIMITS.maxVersions,
  publishRate: { windowMs: 10 * 60_000, max: 30 },
};

export interface NewUser {
  readonly email: string;
  readonly name: string;
  readonly password: string;
}

export interface ServerDeps {
  readonly database: KaijuDatabase;
  readonly auth: KaijuAuth;
  readonly publicUrl: string;
  /** The nightly retention pass, offboarding purges and workspace GC are paused (KOBE-243). */
  readonly retentionPaused: boolean;
  /** Months per-call usage is kept (KOBE-741); null: for ever. */
  readonly usageRetentionMonths: number | null;
  /** KOBE-1119 (CR-6): the chart's ceiling on one connector resource read, MiB. */
  readonly mcpResourceReadCeilingMib: number;
  /** Chart-seeded branding defaults (KOBE-503); empty when none is configured. */
  readonly brandingDefaults: BrandingDefaults;
  /**
   * The process's one LISTEN connection (KOBE-704): the event hub, the sandbox bus, budgets, skill
   * eval progress, the egress relay and the gateway sync subscribe to their channels on it.
   */
  readonly listen: ListenClient;
  /** Kaiju Event Stream fan-out (on the shared LISTEN connection) and SSE timings (KOBE-31). */
  readonly eventStream: {
    readonly hub: RunEventHub;
    readonly reader: StreamReader;
    readonly timings: StreamTimings;
  };
  readonly mailer: Mailer;
  readonly agentLimits: AgentLimits;
  /** Off-request-path work (emails, attempt audit); drained by close(). */
  readonly background: BackgroundTasks;
  /** Logs and attests the audit chain head (started by startup/server.ts, not in tests). */
  readonly auditAnchor: AuditAnchorLogger;
  /** Destinations audit events are forwarded to (empty: forwarding off). */
  readonly auditForwardingDestinations: readonly ForwardDestination[];
  /** Configured forwarding credentials redacted from errors on read (KOBE-182). */
  readonly auditForwardingSecrets: readonly string[];
  /** Aggregated audit of unauthenticated auth attempts (flushed on close). */
  readonly authAttempts: AuthAttemptAudit;
  /** Per-account throttle of failed password and second-factor attempts (KOBE-812). */
  readonly signInThrottle: SignInThrottle;
  /** Reports requests without a resolvable client IP (KOBE-812). */
  readonly clientIps: ClientIpWatch;
  /** Downstream steps of deactivation/reactivation (sandboxes, grants, schedules, audit). */
  readonly lifecycle: UserLifecycle;
  /**
   * Offboarding (KOBE-28, D12): destroys a departed member's sandbox, retains the volume 30 days,
   * exports it for team admins and deletes it afterwards. The sandbox provider is set later.
   */
  readonly offboarding: Offboarding;
  /**
   * Rebuilding a workspace whose volume was lost with its node (KOBE-739): member-confirmed, from
   * the last sync. The sandbox provider is set later (index.ts), like offboarding's.
   */
  readonly workspaceRebuild: WorkspaceRebuild;
  /**
   * Hibernates every sandbox of a Workspace whose deletion was approved (KOBE-790). The sandbox
   * lifecycle is set later (startup/server.ts), like offboarding's provider.
   */
  readonly teamHibernator: TeamHibernator;
  /**
   * Sandbox connection registry and routing (KOBE-24): `router` sends commands to any (user, team)
   * sandbox from any replica; `attach` serves the WebSocket on the sandbox listener only.
   */
  readonly sandboxWire: SandboxWire;
  /**
   * Run orchestrator (KOBE-30): messages, queue, steer, stop, retry. Reaches sandboxes through
   * `sandboxWire.router`; the wire calls back when it ends a run.
   */
  readonly runs: ServerRunOrchestrator;
  /** The run orchestrator's agent resolver (KOBE-44: the thread API asks it for the agent's model pin). */
  readonly runAgents: RunAgentResolver;
  /**
   * The skill eval judge (KOBE-326): server calls through the model gateway; undefined when server
   * calls are not configured (a `judge` check then fails `judge_failed`).
   */
  readonly skillEvalJudge: SkillEvalJudge | undefined;
  /**
   * Create kaiju.skill.yaml with a model (KOBE-564): a run-less server call through the model
   * gateway; undefined when server calls are not configured (the routes answer 503).
   */
  readonly skillManifests: SkillManifestGenerator | undefined;
  /**
   * The skill builder's trigger test (KOBE-964): run-less `skill_trigger_test` server calls;
   * undefined when server calls are not configured (the routes answer 503).
   */
  readonly skillTriggerTests: TriggerTester | undefined;
  /** Learn from this chat (KOBE-393): starts learning passes; refuses without a gateway. */
  readonly learningPasses: LearningPasses;
  /**
   * Smart Starters refreshes (KOBE-894): nightly and on demand; a refresh with topics to reword
   * fails `unavailable` (previous starters kept) when server calls are not configured.
   */
  readonly smartStarters: SmartStarters;
  /**
   * Context-aware starters (KOBE-1001): chips for a new conversation's attachments, template
   * stage free, model stage a run-less `context_starters` call on the member's budget (template
   * chips when server calls are not configured).
   */
  readonly contextStarters: ContextStarters;
  /** Memory embeddings (KOBE-409): embed on save, query vectors, the Site console's state. */
  readonly memoryEmbeddings: MemoryEmbeddings;
  /**
   * Composer dictation through the Site's transcription model (KOBE-1070): a server call too,
   * purpose dictation; undefined without server calls (dictation stays in the browser).
   */
  readonly dictation: TranscriptionClient | undefined;
  /** Build vectors / re-embed, started by a Site admin (KOBE-409). */
  readonly memoryVectors: VectorBackfill;
  /** Model gateway admin (KOBE-40): seals provider API keys; undefined when not configured. */
  readonly models:
    | {
        readonly providerKeys: SecretBox;
        readonly allowUnsafeEndpoints: boolean;
        readonly discovery: ModelDiscovery | undefined;
      }
    | undefined;
  /**
   * The MCP proxy's policy re-check (KOBE-58): exposed tools and a decision per call, served on
   * the internal listener only (`routes/internal.ts`).
   */
  readonly mcp: McpService;
  /**
   * The built-in Kaiju MCP server (KOBE-619): its tools listed and decided-and-executed on the
   * internal listener; `createApp` binds the public API router it dispatches admin tools to.
   */
  readonly kaijuMcp: KaijuMcpService;
  readonly gitMcp: GitMcpService;
  /** The address policy registered connector URLs must pass (KOBE-100). */
  readonly connectorUrlPolicy: ConnectorUrlPolicy;
  /** Outbound requests to Workspace git hosts (KOBE-760): the connector policy, every call. */
  readonly gitHostNet: GitHostNet;
  /** Fetches a connector's live `tools/list` through the MCP proxy, to pin it (KOBE-101). */
  readonly connectorProbe: ConnectorProbe;
  /** Sends MCP Apps' decided calls to the MCP proxy (KOBE-436). */
  readonly appCaller: AppCaller;
  /** Apps' icons from their connectors' Icon URLs, checked by the logo rules (KOBE-1134). */
  readonly appIcons: AppIconStore;
  /** Polls and cancels parked connector tasks through the MCP proxy (KOBE-987); unset: none. */
  readonly taskCaller?: TaskCaller;
  /**
   * Approvals (KOBE-37, D29): the wire's broker, `POST /v1/approvals/{id}`, the TTL sweep, and the
   * signed-approval verifier the MCP proxy (KOBE-58) calls.
   */
  readonly approvals: ApprovalService;
  /** The site's approval key (KOBE-37); To review signs project Notes changes with a derived key (KOBE-398). */
  readonly approvalKeys: ApprovalKeyring | undefined;
  /** Seals team-injected egress header values (KOBE-39); undefined when not configured. */
  readonly egressHeaders: SecretBox | undefined;
  /** Envelope encryption for connector credentials and other per-record secrets (KOBE-107). */
  readonly envelope: Envelope | undefined;
  /**
   * Single sign-on (KOBE-626): `settings.enabled` is the kill switch (`auth.sso.enabled`); `net`
   * is the SSRF-guarded outbound policy; `providers` the provider store.
   */
  readonly sso: {
    readonly settings: SsoSettings;
    readonly net: SsoNet;
    readonly providers: ProviderStore;
  };
  /**
   * Budgets (KOBE-42, D30): watches spend, records and emails warnings, budget-stops runs.
   * `startup/server.ts` starts it (LISTEN + sweep); tests call `evaluate()` / `sweep()` directly.
   */
  readonly budgets: BudgetMonitor;
  /** Object storage for thread blobs (KOBE-18 export and retention); undefined when not set. */
  readonly blobs: BlobStore | undefined;
  /** Upload limits (KOBE-143); undefined: the contract defaults. */
  readonly uploads: UploadSettings | undefined;
  /** MCP Apps results captured by mcp-proxy (KOBE-438): ticket key and storage. */
  readonly appResults: AppResultsDeps;
  /** Output limit and context window of models without their own (KOBE-259). */
  readonly modelTokenDefaults: ModelTokenDefaults;
  /** Keeps members' `projects/` workspace area equal to their projects' files (KOBE-162). */
  readonly projectMounts: ProjectMounts;
  /** `save_skill_draft` (KOBE-442); `startup/server.ts` binds the workspace store later. */
  readonly skillDraftTool: SkillDraftTool;
  /** The agent's skill draft tools (KOBE-962); test prompts submit through `runs`. */
  readonly skillDraftAgentTools: SkillDraftAgentTools;
  /** The agent draft tools (KOBE-1034); test prompts submit through `runs`. */
  readonly agentDraftAgentTools: AgentDraftAgentTools;
  /** Notebook cells and outputs in members' workspaces (KOBE-464); bound like `skillDraftTool`. */
  readonly notebookFiles: NotebookFiles;
  /** Base versions `propose_file_edit` edit lists apply to (KOBE-879); bound like `notebookFiles`. */
  readonly fileEditBases: FileEditBases;
  /** A run's attachments and viewed file (KOBE-144, KOBE-462); bound like `skillDraftTool`. */
  readonly runWorkspace: RunWorkspaceSlot;
  /** Exports answer ratings as Langfuse scores (KOBE-275); undefined when tracing has no scores. */
  readonly feedbackScores: FeedbackScores | undefined;
  /** Creates an email+password user (and optional site role) atomically, without sign-up. */
  createUserWithPassword(
    input: NewUser,
    options?: { siteRole?: "owner" | "admin"; recordSetup?: boolean },
  ): Promise<{ id: string }>;
  /** Deletes every session of a user; the next request with any of their cookies is rejected. */
  revokeAllSessions(userId: string): Promise<void>;
  /** Constant-time comparison against the site's setup token. */
  isSetupToken(candidate: unknown): boolean;
  close(): Promise<void>;
}
