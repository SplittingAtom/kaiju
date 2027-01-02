import { Hono } from "hono";
import { annotate, honoMetrics, honoTracing } from "@kaiju/telemetry";
import { AuditBusyError, dbFailureKind, mayHaveCommitted, withDbWriteTracking } from "@kaiju/db";
import { auditRequestContext, auditUserContext } from "./audit/context.js";
import { requireSession, type AuthVariables } from "./auth/session.js";
import { MEMBER_WRITE_AREAS, memberWritesOnly } from "./authz/delegated-writes.js";
import { delegationOf } from "./kaiju-mcp/delegation.js";
import type { ServerDeps } from "./deps.js";
import { logger } from "./logger.js";
import type { IngressRateLimitSource } from "./config.js";
import type { IsolationGate } from "./isolation/gate.js";
import type { EvalRunner } from "./agents/eval/service.js";
import { siteAgentRosterRoutes, teamAgentRosterRoutes } from "./routes/agent-roster.js";
import { agentRoutes } from "./routes/agents.js";
import { teamEvalSettingsRoutes } from "./routes/team-eval-settings.js";
import { teamSettingsRoutes } from "./routes/team-settings.js";
import { smartStartersRoutes } from "./routes/smart-starters.js";
import {
  contextStarterChipsRoutes,
  contextStartersSettingsRoutes,
} from "./routes/context-starters.js";
import { workspaceRailRoutes } from "./routes/workspace-rail.js";
import { teamDefaultAgentRoutes } from "./routes/team-default-agent.js";
import { siteBudgetRoutes, teamBudgetsRoutes } from "./routes/budgets.js";
import { artifactRoutes } from "./routes/artifacts.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { notificationRoutes } from "./routes/notifications.js";
import { fileRoutes } from "./routes/files.js";
import { memoryRoutes } from "./routes/memory.js";
import { threadLearnRoutes } from "./routes/thread-learn.js";
import { memoryItemRoutes } from "./routes/memory-items.js";
import { memoryTransferRoutes } from "./routes/memory-transfer.js";
import { memoryReviewRoutes } from "./routes/memory-review.js";
import { memoryProposalRoutes } from "./routes/memory-proposals.js";
import {
  memorySiteProposalRoutes,
  siteMemoryProposalRoutes,
} from "./routes/memory-site-proposals.js";
import { memorySuggestionRoutes } from "./routes/memory-suggestions.js";
import { memorySettingsRoutes } from "./routes/memory-settings.js";
import { memoryVectorRoutes } from "./routes/memory-vectors.js";
import {
  memoryWorkbenchRoutes,
  siteMemoryWorkbenchRoutes,
  teamMemoryWorkbenchRoutes,
} from "./routes/memory-workbench.js";
import { memoryQualityRoutes, siteMemoryQualityRoutes } from "./routes/memory-quality.js";
import { siteMemoryStewardRoutes, teamMemoryStewardRoutes } from "./routes/memory-stewards.js";
import { uploadRoutes } from "./routes/uploads.js";
import { approvalRoutes } from "./routes/approvals.js";
import { elicitationRoutes } from "./routes/elicitations.js";
import { agentQuestionRoutes } from "./routes/agent-questions.js";
import { egressRequestRoutes } from "./routes/egress-requests.js";
import { siteAuditRoutes } from "./routes/site-audit.js";
import { siteEgressRoutes } from "./routes/site-egress.js";
import { siteBreakGlassRoutes } from "./routes/site-break-glass.js";
import { sitePortableBreakGlassRoutes } from "./routes/site-portable-break-glass.js";
import { siteGalleryRoutes } from "./routes/site-gallery.js";
import { siteInvitesRoutes } from "./routes/site-invites.js";
import { siteSsoRoutes } from "./routes/site-sso.js";
import { siteSsoLinkRoutes } from "./routes/site-sso-links.js";
import { meSsoLinkRoutes } from "./routes/me-sso-links.js";
import { siteScimTokenRoutes } from "./routes/site-scim-tokens.js";
import { scimRoutes } from "./routes/scim.js";
import { siteAttentionRoutes, teamAttentionRoutes } from "./routes/admin-attention.js";
import { siteSummaryRoutes, teamSummaryRoutes } from "./routes/admin-summary.js";
import { siteHealthRoutes } from "./routes/site-health.js";
import { siteSystemHealthRoutes } from "./routes/site-system-health.js";
import { SystemHealthHandle } from "./system-health/handle.js";
import { siteIsolationRoutes } from "./routes/site-isolation.js";
import { siteTracingRoutes } from "./routes/site-tracing.js";
import type { TracingSync } from "./tracing/runtime.js";
import type { TracingHelm } from "./tracing/settings.js";
import type { Resolve } from "@kaiju/telemetry";
import { siteModelsRoutes } from "./routes/site-models.js";
import type { PriceListFetcher } from "./models/price-list-store.js";
import { modelLogoFileRoutes, siteModelLogoRoutes } from "./routes/site-model-logos.js";
import { siteLegalHoldRoutes } from "./routes/site-legal-hold.js";
import { siteWideLegalHoldRoutes } from "./routes/site-wide-legal-hold.js";
import { sitePolicyRoutes } from "./routes/site-policy.js";
import { siteRetentionRoutes } from "./routes/site-retention.js";
import { connectorGrantRoutes } from "./routes/connector-grants.js";
import { siteCredentialRoutes } from "./routes/site-credentials.js";
import {
  OAUTH_CALLBACK_PATH,
  connectorOauthRoutes,
  oauthCallbackRefusals,
} from "./routes/connector-oauth.js";
import { clientMetadataDocument, kaijuOrigin } from "./connectors/oauth/client.js";
import { siteConnectorsRoutes } from "./routes/site-connectors.js";
import { siteSkillBlocklistRoutes } from "./routes/site-skill-blocklist.js";
import { siteSkillRescanRoutes } from "./routes/site-skill-rescans.js";
import { siteSkillRegistryRoutes } from "./routes/site-skill-registry.js";
import type { SkillMirrorHandle } from "./routes/site-skill-mirror.js";
import { siteSkillRepoRoutes, type SkillRepoCheckHandle } from "./routes/site-skill-repos.js";
import type { ImportDeps } from "./skills/import/service.js";
import { catalogMaintainerRoutes } from "./routes/catalog-maintainers.js";
import { skillCatalogRoutes } from "./routes/skill-catalog.js";
import {
  skillPromotionRoutes,
  teamSkillPromotionRoutes,
  type ExternalScanStarter,
} from "./routes/skill-promotions.js";
import { siteSkillTagRoutes } from "./routes/site-skill-tags.js";
import { siteSkillRetireRoutes } from "./routes/site-skill-retire.js";
import { siteSkillQuickSetupRoutes } from "./routes/site-skill-quick-setup.js";
import { siteSkillCatalogEditRoutes } from "./routes/site-skill-catalog-edit.js";
import { siteRolesRoutes } from "./routes/site-roles.js";
import { siteSsoMappingRoutes } from "./routes/site-sso-mappings.js";
import { siteBrandingPublicRoutes, siteBrandingRoutes } from "./routes/site-branding.js";
import { siteSettingsRoutes } from "./routes/site-settings.js";
import { dictationRoutes } from "./routes/dictation.js";
import { threadFileLinkRoutes, workspaceFileThreadRoutes } from "./routes/thread-file-links.js";
import { siteTeamsRoutes } from "./routes/site-teams.js";
import { siteUsersRoutes } from "./routes/site-users.js";
import { meRoutes } from "./routes/me.js";
import { meConnectorNoticesRoutes } from "./routes/me-connector-notices.js";
import { myInvitesRoutes } from "./routes/my-invites.js";
import { meApprovalsRoutes } from "./routes/me-approvals.js";
import { myTeamsRoutes } from "./routes/my-teams.js";
import { workspaceFileRoutes, type WorkspaceFilesOptions } from "./routes/workspace-files.js";
import { workspaceProposalFrameRoutes } from "./routes/workspace-proposal-frame.js";
import { teamWorkspaceRebuildRoutes, workspaceRebuildRoutes } from "./routes/workspace-rebuild.js";
import { runEventsRoutes } from "./routes/run-events.js";
import { runRoutes, threadRunRoutes } from "./routes/runs.js";
import { setupRoutes } from "./routes/setup.js";
import { skillRoutes } from "./routes/skills.js";
import { skillDraftRoutes } from "./routes/skill-drafts.js";
import { threadFileEditRoutes } from "./routes/thread-file-edits.js";
import {
  threadSyncConflictRoutes,
  workspaceSyncConflictRoutes,
} from "./routes/thread-sync-conflicts.js";
import { threadNotebookRoutes } from "./routes/thread-notebooks.js";
import { skillEvalRoutes, type SkillEvalRouteOptions } from "./routes/skill-evals.js";
import { skillReachRoutes } from "./routes/skill-reach.js";
import { deletedTeamSkillRoutes, teamSkillLifecycleRoutes } from "./routes/team-skill-lifecycle.js";
import { meSkillEnablementRoutes } from "./routes/me-skill-enablements.js";
import { meAgentSuggestionRoutes } from "./routes/me-agent-suggestions.js";
import { teamAuditRoutes } from "./routes/team-audit.js";
import { teamEgressRoutes } from "./routes/team-egress.js";
import { teamGitRoutes } from "./routes/team-git.js";
import { teamSkillBackupRoutes } from "./routes/team-skill-backup.js";
import { teamBreakGlassRoutes } from "./routes/team-break-glass.js";
import { teamInvitesRoutes } from "./routes/team-invites.js";
import { teamAppsRoutes } from "./routes/team-apps.js";
import { teamConnectorsRoutes } from "./routes/team-connectors.js";
import { connectorPromptsRoutes } from "./routes/connector-prompts.js";
import { connectorResourcesRoutes } from "./routes/connector-resources.js";
import { teamModelsRoutes } from "./routes/team-models.js";
import { teamPolicyRoutes } from "./routes/team-policy.js";
import { teamOffboardedRoutes } from "./routes/team-offboarded.js";
import { siteSessionRoutes, teamSessionRoutes } from "./routes/session-usage.js";
import type { SessionUsageSource } from "./session-usage/report.js";
import { teamRetentionRoutes } from "./routes/team-retention.js";
import { teamSkillReviewRoutes } from "./routes/team-skill-review.js";
import { teamSkillInstallRoutes } from "./routes/team-skill-installs.js";
import { teamSkillBlockRoutes } from "./routes/team-skill-blocks.js";
import { skillUsageRoutes, teamSkillUsageRoutes } from "./routes/skill-usage.js";
import { teamRoutes } from "./routes/team.js";
import { projectRoutes } from "./routes/projects.js";
import { projectRepoRoutes } from "./routes/project-repo.js";
import { projectRepoCommitRoutes } from "./routes/project-repo-commits.js";
import { projectRepoMirrorRoutes } from "./routes/project-repo-mirror.js";
import { projectFromFolderRoutes } from "./routes/project-from-folder.js";
import {
  myCheckoutRoutes,
  projectCommitRoutes,
  teamStorageRoutes,
} from "./routes/project-commits.js";
import { threadPendingRoutes } from "./routes/thread-pending.js";
import { threadCompactRoutes } from "./routes/thread-compact.js";
import { threadBranchSummaryRoutes } from "./routes/thread-branch-summary.js";
import { threadContextRoutes } from "./routes/thread-context.js";
import { threadStatsRoutes } from "./routes/thread-stats.js";
import { threadMarkerRoutes } from "./routes/thread-markers.js";
import { threadAppResultRoutes } from "./routes/thread-app-results.js";
import { connectorTaskRoutes } from "./routes/connector-tasks.js";
import { threadAppCardRoutes } from "./routes/thread-app-cards.js";
import { threadRetentionRoutes } from "./routes/thread-retention.js";
import { webVitalsRoutes } from "./routes/web-vitals.js";
import { requestFailureRoutes } from "./routes/request-failures.js";
import { isDraining } from "./startup/draining.js";
import { threadRoutes } from "./routes/threads.js";
import { threadFolderRoutes } from "./routes/thread-folders.js";
import { threadConnectorRoutes } from "./routes/thread-connectors.js";
import { threadSkillRoutes } from "./routes/thread-skills.js";
import { runFeedbackRoutes, threadFeedbackRoutes } from "./routes/feedback.js";
import { evalCaseRoutes, runEvalCaseRoutes } from "./eval-cases/routes.js";
import {
  siteUsageRoutes,
  runUsageRoutes,
  teamUsageRoutes,
  threadUsageRoutes,
} from "./routes/usage.js";

import { securityHeaders } from "./security-headers.js";

const SERVICE = "server";

export interface AppOptions {
  /** Isolation gate (spec D4): its state is shown in the site admin console only. */
  readonly isolation?: IsolationGate;
  /** Runs the pre-publish Orbit evals (KOBE-93); unset, an enabled gate blocks publishing. */
  readonly evals?: EvalRunner;
  /** Workspace file browser (KOBE-148); unset (no object storage), its routes answer 503. */
  readonly workspaceFiles?: WorkspaceFilesOptions;
  /** Skill evals (KOBE-325): the event hub and the runner's kick. */
  readonly skillEvals?: SkillEvalRouteOptions;
  /** The optional external skill scanner (KOBE-341): scans each new Registry submission. */
  readonly externalScan?: ExternalScanStarter;
  /** The optional git mirror of the catalog (KOBE-343): kicked on approvals, status in the console. */
  readonly skillMirror?: SkillMirrorHandle;
  /** The Skills Repo checks (KOBE-1188); unset (no egress proxy or object storage): no Check now. */
  readonly skillRepos?: SkillRepoCheckHandle;
  /** Governed skill import's fetcher (KOBE-344): through the egress proxy. */
  readonly skillImport?: ImportDeps;
  /** The models.dev price list's fetcher (KOBE-977): through the egress proxy. */
  readonly modelPriceFetcher?: PriceListFetcher;
  /** HSTS `includeSubDomains` (KOBE-695); HSTS itself follows the public URL's scheme. */
  readonly hstsIncludeSubDomains?: boolean;
  /** Who limits requests at the ingress (KOBE-811), for the Site health view; unset: unknown. */
  readonly ingressRateLimit?: IngressRateLimitSource;
  /** Sandbox CPU/memory for the console homes (KOBE-851); unset: "not available". */
  readonly sessionUsage?: SessionUsageSource;
  /** Site console → System → System health (KOBE-931): this process's runner handle. */
  readonly systemHealth?: SystemHealthHandle;
  /** Site console → System → Observability (KOBE-643): the Helm values and this replica's sync. */
  readonly tracing?: {
    readonly helm: TracingHelm;
    readonly sync?: TracingSync;
    /** Tests: the DNS answers. */
    readonly resolve?: Resolve;
  };
}

/** Health endpoints always; auth and the /v1 API when dependencies are provided. */
export function createApp(deps?: ServerDeps, options: AppOptions = {}): Hono {
  const { isolation } = options;
  const app = new Hono();
  // Never the caller's trace (KOBE-274): run trace ids are predictable, so joining would let anyone
  // who knows a run id write into that run's trace. Every request starts its own trace.
  app.use("*", honoTracing({ joinCallerTrace: false }));
  app.use("*", honoMetrics());
  // What the request may have committed, so a switchover's error never invites a retry that
  // could write twice (KOBE-967 review).
  app.use("*", (_c, next) => withDbWriteTracking(next));
  // HSTS on an https install, nosniff and X-Frame-Options DENY unless a frame route set its own
  // (KOBE-695): /v1 and /api/auth reach the server straight from the ingress.
  app.use(
    "*",
    securityHeaders({
      publicUrl: deps?.publicUrl,
      includeSubDomains: options.hstsIncludeSubDomains ?? false,
    }),
  );
  // An audited action that couldn't get the audit chain lock in time rolled back: retryable.
  app.onError((err, c) => {
    if (err instanceof AuditBusyError) {
      return c.json({ code: err.code, message: err.message }, 503);
    }
    // A Postgres switchover or failover cut the request's connection (KOBE-967). Only when
    // nothing in the request may have committed is it safe to invite a retry.
    const db = dbFailureKind(err, mayHaveCommitted());
    if (db === "retry") {
      logger.warn({ err }, "request failed: database switching over");
      c.header("retry-after", "2");
      return c.json(
        {
          code: "database_unavailable",
          message: "The database is switching over; try again in a few seconds.",
        },
        503,
      );
    }
    if (db === "unknown") {
      logger.error({ err }, "request failed: database connection lost after a possible commit");
      return c.json(
        {
          code: "database_outcome_unknown",
          message:
            "The database connection was lost after part of this request may have been saved. Check before trying again.",
        },
        500,
      );
    }
    // Hono's default handling for everything else.
    if ("getResponse" in err && typeof err.getResponse === "function") {
      return err.getResponse() as Response;
    }
    logger.error({ err }, "unhandled error");
    return c.text("Internal Server Error", 500);
  });
  app.get("/healthz", (c) => c.json({ status: "ok", service: SERVICE }));
  app.get("/readyz", (c) => {
    // Shutting down (KOBE-1155): out of the endpoints while open requests and streams finish.
    if (isDraining()) return c.json({ status: "draining", service: SERVICE }, 503);
    if (!isolation) return c.json({ status: "ready", service: SERVICE });
    // Ready once the startup check has an answer; a missing runtime keeps serving (D4). The
    // answer itself is not disclosed here (unauthenticated): see /v1/site/isolation and logs.
    return isolation.status().state === "checking"
      ? c.json({ status: "starting", service: SERVICE }, 503)
      : c.json({ status: "ready", service: SERVICE });
  });
  if (!deps) return app;

  // Request metadata (client IP, user agent) for audit events of unauthenticated routes (KOBE-15).
  app.use("/api/auth/*", auditRequestContext(deps));
  app.use("/v1/setup/*", auditRequestContext(deps));
  app.on(["GET", "POST"], "/api/auth/*", (c) => deps.auth.handler(c.req.raw));
  app.route("/v1/setup", setupRoutes(deps));
  // Site branding (TH6): public reads, before the session check; request context only.
  app.route("/v1/site/branding", siteBrandingPublicRoutes(deps));

  // Kaiju's OAuth Client ID Metadata Document (KOBE-109): public, fetched by authorization servers.
  app.get("/v1/oauth/client-metadata.json", (c) => {
    c.header("Cache-Control", "public, max-age=3600");
    return c.json(clientMetadataDocument(kaijuOrigin(deps.publicUrl)));
  });

  // The OAuth callback's refusals become pages a browser can use (KOBE-835); wraps the route below.
  app.use(OAUTH_CALLBACK_PATH, oauthCallbackRefusals(deps));

  // SCIM provisioning (KOBE-631): bearer-token only, outside the session API (no cookies, no CSRF).
  app.route("/v1/scim/v2", scimRoutes(deps));

  const api = new Hono<{ Variables: AuthVariables }>();
  // CSRF: state-changing API calls must come from the site's own origin.
  api.use(async (c, next) => {
    if (
      !["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
      c.req.header("origin") !== deps.publicUrl &&
      // A Kaiju MCP delegation (KOBE-619) is an in-process call, never a browser's.
      delegationOf(c) === undefined
    ) {
      return c.json({ code: "forbidden_origin", message: "Cross-origin request rejected." }, 403);
    }
    await next();
  });
  api.use(requireSession(deps));
  // The signed-in user is the actor of everything audited in the request (KOBE-15).
  api.use(auditUserContext(deps));
  api.use(async (c, next) => {
    annotate({ userId: c.get("user").id });
    await next();
  });
  // KOBE-1214: an agent changes nothing with its member's rights where the member decides or works.
  for (const area of MEMBER_WRITE_AREAS) api.use(`${area}/*`, memberWritesOnly());
  api.route("/telemetry", webVitalsRoutes());
  // KOBE-1155: requests the browser got no answer to, so "Kaiju is unreachable" is diagnosable.
  api.route("/telemetry", requestFailureRoutes());
  api.route("/me/teams", myTeamsRoutes(deps));
  api.route("/me/invites", myInvitesRoutes(deps));
  api.route("/me/connector-notices", meConnectorNoticesRoutes(deps));
  api.route("/me/skills", meSkillEnablementRoutes(deps));
  // Agent suggestions from the member's own memory (KOBE-1036, Agent builder 5.13).
  api.route("/me/agent-suggestions", meAgentSuggestionRoutes(deps));
  api.route("/me/checkouts", myCheckoutRoutes(deps));
  api.route("/me/sso", meSsoLinkRoutes(deps));
  api.route("/me/approvals", meApprovalsRoutes(deps));
  api.route("/me", meRoutes(deps));
  api.route("/team/policy", teamPolicyRoutes(deps));
  api.route("/team/invites", teamInvitesRoutes(deps));
  api.route("/team/audit", teamAuditRoutes(deps));
  api.route("/team/egress", teamEgressRoutes(deps));
  api.route("/team/git", teamGitRoutes(deps));
  api.route("/team/skill-backup", teamSkillBackupRoutes(deps));
  api.route("/team/models", teamModelsRoutes(deps));
  api.route("/model-logos", modelLogoFileRoutes(deps));
  api.route("/team/connectors", teamConnectorsRoutes(deps));
  // KOBE-988: connector prompts as slash commands (members expand, Workspace admins enable).
  api.route("/connector-prompts", connectorPromptsRoutes(deps));
  api.route("/connector-resources", connectorResourcesRoutes(deps));
  api.route("/team/apps", teamAppsRoutes(deps));
  api.route("/team/usage", teamUsageRoutes(deps));
  api.route("/team/budgets", teamBudgetsRoutes(deps));
  api.route("/team/break-glass", teamBreakGlassRoutes(deps));
  api.route("/team/retention", teamRetentionRoutes(deps));
  api.route("/team/eval-settings", teamEvalSettingsRoutes(deps));
  api.route("/team/settings", teamSettingsRoutes(deps));
  api.route("/team/smart-starters", smartStartersRoutes(deps));
  api.route("/team/context-starters", contextStartersSettingsRoutes(deps));
  api.route("/context-starters", contextStarterChipsRoutes(deps));
  api.route("/dictation", dictationRoutes(deps));
  // The member's own Workspace Rail sections per Workspace (KOBE-1129, WR-3).
  api.route("/team/workspace-rail", workspaceRailRoutes(deps));
  api.route("/team/storage", teamStorageRoutes(deps));
  api.route("/team/default-agent", teamDefaultAgentRoutes(deps));
  api.route("/team/skill-review", teamSkillReviewRoutes(deps));
  api.route("/team/skills", teamSkillInstallRoutes(deps));
  api.route("/team/skills", teamSkillBlockRoutes(deps));
  api.route("/team/skills", teamSkillUsageRoutes(deps));
  api.route("/team/offboarded", teamOffboardedRoutes(deps));
  api.route("/team/sessions", teamSessionRoutes(deps, options.sessionUsage));
  api.route("/team/workspaces", teamWorkspaceRebuildRoutes(deps));
  api.route("/team/agent-roster", teamAgentRosterRoutes(deps, options.evals));
  api.route("/team/memory/stewards", teamMemoryStewardRoutes(deps));
  api.route("/team/memory/workbench", teamMemoryWorkbenchRoutes(deps));
  // The console homes' "Needs your attention" (KOBE-850).
  api.route("/team/attention", teamAttentionRoutes(deps));
  // The console homes' summary tiles (KOBE-852).
  api.route("/team/summary", teamSummaryRoutes(deps));
  api.route("/team", teamRoutes(deps));
  api.route("/runs", runEventsRoutes(deps));
  api.route("/runs", runRoutes(deps));
  api.route("/runs", runUsageRoutes(deps));
  api.route("/runs", runFeedbackRoutes(deps));
  api.route("/runs", runEvalCaseRoutes(deps));
  api.route("/eval-cases", evalCaseRoutes(deps));
  api.route("/projects", projectRoutes(deps, options.workspaceFiles?.sync));
  api.route("/projects", projectCommitRoutes(deps, options.workspaceFiles?.sync));
  api.route("/projects", projectRepoRoutes(deps));
  api.route("/projects", projectRepoCommitRoutes(deps));
  api.route("/projects", projectRepoMirrorRoutes(deps));
  api.route("/projects", projectFromFolderRoutes(deps, options.workspaceFiles?.sync));
  // Before the `/:id` routes: `/threads/file-links` is not a thread id (KOBE-611).
  api.route("/threads", threadFileLinkRoutes(deps));
  api.route("/threads", threadRunRoutes(deps));
  api.route("/threads", threadPendingRoutes(deps));
  api.route("/threads", threadCompactRoutes(deps));
  api.route("/threads", threadBranchSummaryRoutes(deps));
  api.route("/threads", threadContextRoutes(deps));
  api.route("/threads", threadStatsRoutes(deps));
  api.route("/threads", threadMarkerRoutes(deps));
  api.route("/threads", threadAppResultRoutes(deps));
  // Parked connector tasks of a conversation (KOBE-987).
  api.route("/threads", connectorTaskRoutes(deps));
  api.route("/threads", threadAppCardRoutes(deps));
  api.route("/threads", threadUsageRoutes(deps));
  api.route("/threads", threadLearnRoutes(deps));
  api.route("/threads", threadFeedbackRoutes(deps));
  api.route("/threads", threadFileEditRoutes(deps));
  api.route("/threads", threadSyncConflictRoutes(deps));
  api.route("/threads", threadNotebookRoutes(deps));
  api.route("/threads", threadRetentionRoutes(deps));
  api.route("/threads", threadConnectorRoutes(deps));
  api.route("/threads", threadSkillRoutes(deps));
  api.route("/threads", threadRoutes(deps));
  api.route("/thread-folders", threadFolderRoutes(deps));
  api.route("/artifacts", artifactRoutes(deps, options.workspaceFiles?.sync));
  api.route("/schedules", scheduleRoutes(deps));
  api.route("/notifications", notificationRoutes(deps));
  api.route("/memory/settings", memorySettingsRoutes(deps));
  api.route("/memory/vectors", memoryVectorRoutes(deps));
  api.route("/memory/workbench", memoryWorkbenchRoutes(deps));
  api.route("/memory/semantic/items", memoryItemRoutes(deps));
  api.route("/memory/semantic", memoryTransferRoutes(deps));
  api.route("/memory/review", memoryReviewRoutes(deps));
  api.route("/memory/proposals", memoryProposalRoutes(deps));
  api.route("/memory/site-proposals", memorySiteProposalRoutes(deps));
  api.route("/memory/suggestions", memorySuggestionRoutes(deps));
  api.route("/memory/quality", memoryQualityRoutes(deps));
  api.route("/memory", memoryRoutes(deps));
  api.route("/uploads", uploadRoutes(deps));
  api.route("/files", fileRoutes(deps));
  api.route("/connector-grants", connectorOauthRoutes(deps));
  api.route("/connector-grants", connectorGrantRoutes(deps));
  // KOBE-934: a member's own credentials for every Workspace.
  api.route("/site-credentials", siteCredentialRoutes(deps));
  // Before the file routes, whose guard answers 503 without workspace storage (KOBE-492).
  api.route("/workspace", workspaceFileThreadRoutes(deps));
  api.route("/workspace/rebuild", workspaceRebuildRoutes(deps));
  api.route("/workspace", workspaceSyncConflictRoutes(deps));
  api.route("/workspace", workspaceProposalFrameRoutes(deps, options.workspaceFiles?.sync));
  api.route("/workspace", workspaceFileRoutes(deps, options.workspaceFiles));
  api.route("/agents", agentRoutes(deps, options.evals ? { runner: options.evals } : {}));
  // Skill evals (KOBE-325): full paths under /skills and /skill-evals, before /skills' `/:id`.
  api.route("/", skillEvalRoutes(deps, options.skillEvals));
  // Before /skills: its `/:id` would otherwise answer for `/skills/drafts`.
  api.route(
    "/skills/drafts",
    skillDraftRoutes(deps, options.workspaceFiles?.sync, options.skillImport),
  );
  api.route("/skills/catalog", catalogMaintainerRoutes(deps));
  api.route("/skills/catalog", skillUsageRoutes(deps));
  api.route("/skills/catalog", skillCatalogRoutes(deps));
  api.route("/skills/promotions", skillPromotionRoutes(deps, options.externalScan));
  api.route("/skills/deleted", deletedTeamSkillRoutes(deps));
  api.route("/team/skill-promotions", teamSkillPromotionRoutes(deps, options.externalScan));
  api.route("/skills", skillRoutes(deps));
  api.route("/skills", skillReachRoutes(deps));
  api.route("/skills", teamSkillLifecycleRoutes(deps));
  api.route("/approvals", approvalRoutes(deps));
  api.route("/elicitations", elicitationRoutes(deps));
  api.route("/agent-questions", agentQuestionRoutes(deps));
  api.route("/egress/requests", egressRequestRoutes(deps));
  api.route("/site/agent-roster", siteAgentRosterRoutes(deps, options.evals));
  api.route("/site/attention", siteAttentionRoutes(deps));
  // The system health tile reads the runner's record (KOBE-928, process-jobs.ts).
  api.route("/site/summary", siteSummaryRoutes(deps));
  api.route("/site/settings", siteSettingsRoutes(deps));
  api.route("/site/branding", siteBrandingRoutes(deps));
  api.route("/site/teams", siteTeamsRoutes(deps));
  api.route("/site/roles", siteRolesRoutes(deps));
  api.route("/site/memory/stewards", siteMemoryStewardRoutes(deps));
  api.route("/site/memory/proposals", siteMemoryProposalRoutes(deps));
  api.route("/site/memory/quality", siteMemoryQualityRoutes(deps));
  api.route("/site/memory/workbench", siteMemoryWorkbenchRoutes(deps));
  api.route("/site/sso", siteSsoMappingRoutes(deps));
  api.route("/site/policy", sitePolicyRoutes(deps));
  api.route("/site/users", siteUsersRoutes(deps));
  api.route("/site/invites", siteInvitesRoutes(deps));
  api.route("/site/sso", siteSsoRoutes(deps));
  api.route("/site/sso", siteScimTokenRoutes(deps));
  api.route("/site/sso", siteSsoLinkRoutes(deps));
  api.route(
    "/site/gallery/agents",
    siteGalleryRoutes(deps, options.evals ? { runner: options.evals } : {}),
  );
  api.route("/site/audit", siteAuditRoutes(deps));
  api.route("/site/egress-ceiling", siteEgressRoutes(deps));
  api.route("/site/models/logos", siteModelLogoRoutes(deps));
  api.route("/site/models", siteModelsRoutes(deps, options.modelPriceFetcher));
  api.route("/site/usage", siteUsageRoutes(deps));
  api.route("/site/budget", siteBudgetRoutes(deps));
  api.route("/site/break-glass", siteBreakGlassRoutes(deps));
  api.route("/site/portable-break-glass", sitePortableBreakGlassRoutes(deps));
  api.route("/site/legal-hold", siteLegalHoldRoutes(deps));
  api.route("/site/site-legal-hold", siteWideLegalHoldRoutes(deps));
  api.route("/site/retention", siteRetentionRoutes(deps));
  api.route("/site/connectors", siteConnectorsRoutes(deps));
  api.route("/site/skill-blocklist", siteSkillBlocklistRoutes(deps));
  api.route("/site/skill-rescans", siteSkillRescanRoutes(deps));
  api.route("/site/skill-repos", siteSkillRepoRoutes(deps, options.skillRepos));
  api.route("/site/skills/registry", siteSkillRegistryRoutes(deps, options.skillMirror));
  // Before the tag routes: their Site-admin gate covers `/catalog/*`, and maintainers deprecate.
  api.route("/site/skills/catalog-skills", siteSkillCatalogEditRoutes(deps));
  // Skills QuickSetup (KOBE-993): Site admins, while Setup mode is on.
  api.route("/site/skills/quick-setup", siteSkillQuickSetupRoutes(deps));
  api.route("/site/skills", siteSkillRetireRoutes(deps, options.skillMirror));
  api.route("/site/skills", siteSkillTagRoutes(deps));
  if (isolation) api.route("/site/isolation", siteIsolationRoutes(isolation));
  if (options.tracing) {
    api.route(
      "/site/tracing",
      siteTracingRoutes({
        db: deps.database.db,
        envelope: deps.envelope,
        helm: options.tracing.helm,
        ...(options.tracing.sync ? { sync: options.tracing.sync } : {}),
        ...(options.tracing.resolve ? { resolve: options.tracing.resolve } : {}),
      }),
    );
  }
  api.route("/site/sessions", siteSessionRoutes(deps, options.sessionUsage));
  // KOBE-931: the System health page, Refresh and the test-only override.
  api.route(
    "/site/system-health",
    siteSystemHealthRoutes(
      deps.database.db,
      options.systemHealth ?? new SystemHealthHandle({ db: deps.database.db }),
    ),
  );
  api.route(
    "/site/health",
    siteHealthRoutes({ ingressRateLimit: options.ingressRateLimit ?? "unknown" }),
  );
  app.route("/v1", api);
  // Kaiju MCP admin tools (KOBE-619) run their console routes in process through this router.
  deps.kaijuMcp.bindApi(app);
  return app;
}
