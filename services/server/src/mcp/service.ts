import {
  decideResourceOp,
  type ResourceDecision,
  type ResourceRequest,
} from "./resources/decide.js";
import { type CallCancelRegistry, type CallRef } from "./call-cancel.js";
import { reportProgress, type ProgressOutcome, type ProgressReportBody } from "./progress.js";
import {
  createElicitation,
  pollElicitation,
  type ElicitationCreateBody,
  type ProxyAnswer,
} from "./elicitation/service.js";
import { reportTask, type TaskReportBody, type TaskReportOutcome } from "./tasks/report.js";
import { withTeam, type Envelope, type KaijuDb, type PinnedTool } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import { RefreshGate } from "../connectors/oauth/refresh-gate.js";
import { issuerCache, type IssuerLookup } from "../connectors/oauth/issuer-cache.js";
import { recordStepUp } from "../connectors/step-up.js";
import type { OauthIo } from "../connectors/oauth/http.js";
import { revealCredential, type RefreshSupport, type RevealOutcome } from "../connectors/grants.js";
import { createRateLimiter } from "../sandbox/rate-limit.js";
import type { RunPolicyContextSource } from "../sandbox-wire/types.js";
import { DENY_UNVERIFIED_APPROVALS, type McpApprovalVerifier } from "./approvals.js";
import { exposedTools, loadTeamConnector } from "./catalog.js";
import { loadActiveRuns, runHasConnector } from "./run-context.js";
import { loadResourceConnectors } from "./resources/state.js";
import type { PolicySources } from "./fan-out.js";
import {
  decideMcpCall,
  type McpCallDecision,
  type McpCallRequest,
  type McpPrincipal,
} from "./decide.js";

/** Denied calls audited per sandbox: a burst of 20, then one per 3 s (the rest are logged). */
export const DENIED_AUDIT_RATE = { capacity: 20, refillPerSecond: 1 / 3 } as const;

/** What the MCP proxy asks the server (KOBE-58): the exposed tools, and a decision per call. */
export interface McpService {
  /** Pinned tools of an enabled connector the team exposes; undefined = not available. */
  listTools(
    principal: McpPrincipal,
    connectorId: string,
  ): Promise<
    | {
        connector: { id: string; name: string };
        tools: PinnedTool[];
        /** KOBE-1120 (RS-2): resources are on for it here (CR-1 + CR-3); the proxy declares them. */
        resources?: true;
      }
    | undefined
  >;
  decide(principal: McpPrincipal, request: McpCallRequest): Promise<McpCallDecision>;
  /**
   * KOBE-1119 (RS-1): a decision before an upstream `resources/list`, `resources/templates/list`
   * or `resources/read` (mcp/resources/decide.ts); RS-2's proxy asks it.
   */
  decideResource(principal: McpPrincipal, request: ResourceRequest): Promise<ResourceDecision>;
  /**
   * The principal's own decrypted credential (API key, or OAuth access token) for an enabled
   * `api_key` / `oauth` connector (KOBE-108, KOBE-109). The user
   * is the principal's, taken from the verified sandbox token: there is no way to ask for
   * another user's. Only the internal API (internal key) calls this; the key goes to the proxy.
   */
  revealCredential(
    principal: McpPrincipal,
    connectorId: string,
    /** `force`: the upstream refused the token; refresh it now (KOBE-778, rate limited per grant). */
    options?: { readonly force?: boolean },
  ): Promise<RevealOutcome>;
  /**
   * The same for a member's browser principal (KOBE-436: an MCP App's own call). The server
   * reveals it only after deciding the call; it goes to the proxy, never to the browser.
   */
  revealForMember(teamId: string, userId: string, connectorId: string): Promise<RevealOutcome>;
  /**
   * OAuth step-up (KOBE-1014): the upstream refused a call with 403 `insufficient_scope` naming
   * `scope`; kept on the principal's own credential (`source`: the one the proxy used) for the
   * next reconnect. False when there is no such OAuth credential or the connector is in no run.
   */
  recordStepUp(
    principal: McpPrincipal,
    connectorId: string,
    source: "member" | "member_site",
    scope: string,
  ): Promise<boolean>;
  /**
   * This process's OAuth refresh support (one gate shared with the reveals above), for the
   * connector probes that use a site admin's own OAuth grant (KOBE-784); unset without `oauthIo`.
   */
  readonly oauthRefresh?: RefreshSupport;
  /**
   * KOBE-985: a running call's progress report or run check (progress.ts); unset without a
   * progress key.
   */
  reportProgress?(
    principal: McpPrincipal,
    connectorId: string,
    report: ProgressReportBody,
  ): Promise<ProgressOutcome>;
  /** KOBE-1023: Pi abandoned one call; the replica holding it hears it with its next report. */
  cancelCall?(principal: McpPrincipal, connectorId: string, call: CallRef): Promise<void>;
  /** KOBE-986: a connector's request for the member's input during a call (elicitation/). */
  createElicitation?(
    principal: McpPrincipal,
    connectorId: string,
    body: ElicitationCreateBody,
  ): Promise<ProxyAnswer>;
  /** KOBE-986: how a pending request was answered. */
  pollElicitation?(
    principal: McpPrincipal,
    connectorId: string,
    id: string,
    ticket: string,
    cancel?: boolean,
  ): Promise<ProxyAnswer>;
  /**
   * KOBE-987: a connector answered an allowed call with a task (tasks/report.ts); unset unless
   * tasks are parked (`parkTasks`).
   */
  reportTask?(
    principal: McpPrincipal,
    connectorId: string,
    report: TaskReportBody,
  ): Promise<TaskReportOutcome>;
}

export interface McpServiceOptions {
  readonly db: KaijuDb;
  /** The policy engine's inputs (rules, settings, registry with the MCP catalog, connector state). */
  readonly policy: PolicySources;
  readonly runContext: RunPolicyContextSource;
  /** KOBE-37 seam; deny-by-default until approvals are wired. */
  readonly approvals?: McpApprovalVerifier;
  /** Site envelope (KOBE-107) that opens users' sealed keys; unset: no credential is served. */
  readonly envelope?: Envelope;
  readonly now?: () => Date;
  /** Pinned-address client for OAuth token refresh (KOBE-110); unset: expired tokens are not refreshed. */
  readonly oauthIo?: OauthIo;
  /** Which issuer a connector names now, for the refresh's issuer check (default: the process cache). */
  readonly issuers?: IssuerLookup;
  /** MCP Apps capture tickets (KOBE-438); unset: results are never captured. */
  readonly captureKey?: Buffer;
  /** Progress tickets (KOBE-985); unset: no progress is relayed and no run check answered. */
  readonly progressKey?: Buffer;
  /** KOBE-1023: per-call cancels fanned out between replicas; unset: only run-level checks. */
  readonly callCancel?: CallCancelRegistry;
  /**
   * KOBE-987: park calls a connector answers with a task (the poller runs where the proxy's
   * task route is configured); needs `progressKey`.
   */
  readonly parkTasks?: boolean;
  /** KOBE-1119 (CR-6): the chart's ceiling on one connector resource read, MiB (default 16). */
  readonly resourceReadCeilingMib?: number;
}

/** A `tools/list` for a connector the team has not enabled: audited, throttled like denied calls. */
async function auditListRefused(
  db: KaijuDb,
  principal: McpPrincipal,
  connectorId: string,
  limiter: ReturnType<typeof createRateLimiter>,
  reason: "connector_not_enabled" | "connector_not_in_run" = "connector_not_enabled",
): Promise<void> {
  if (limiter.take(principal.sandboxId) !== 0) return;
  try {
    await withTeam(db, principal.teamId, (tx) =>
      recordAudit(tx, {
        action: "mcp.list_refused",
        teamId: principal.teamId,
        actor: { kind: "user", id: principal.userId },
        target: {
          sandboxId: principal.sandboxId,
          userId: principal.userId,
          connectorId,
          reason,
        },
      }),
    );
  } catch (err) {
    logger.error({ err }, "mcp: refused tools/list could not be audited");
  }
}

export function createMcpService(options: McpServiceOptions): McpService {
  const refresh = options.oauthIo && {
    io: options.oauthIo,
    gate: new RefreshGate(),
    issuers: options.issuers ?? issuerCache,
  };
  const callCancel = options.callCancel;
  const deniedAudits = createRateLimiter(DENIED_AUDIT_RATE);
  const deps = {
    db: options.db,
    policy: options.policy,
    runContext: options.runContext,
    approvals: options.approvals ?? DENY_UNVERIFIED_APPROVALS,
    mayAuditDenied: (sandboxId: string) => deniedAudits.take(sandboxId) === 0,
    ...(options.now ? { now: options.now } : {}),
    ...(options.captureKey ? { captureKey: options.captureKey } : {}),
    ...(options.progressKey ? { progressKey: options.progressKey } : {}),
    ...(options.parkTasks === true && options.progressKey ? { parkTasks: true } : {}),
  };
  const reveal = (
    teamId: string,
    userId: string,
    connectorId: string,
    force = false,
  ): Promise<RevealOutcome> =>
    options.envelope
      ? revealCredential(
          options.db,
          options.envelope,
          { teamId, userId, connectorId },
          undefined,
          refresh,
          { force },
        )
      : Promise.resolve({ ok: false, failure: "unavailable" });
  /**
   * KOBE-451 review HIGH-1: a tools/list or a grant reveal is for a connector of some active run
   * of this sandbox's user (its `run.start.mcp`); the call itself is then decided for the run it
   * names. Fails closed when the runs can't be read.
   */
  const inSomeRun = async (principal: McpPrincipal, connectorId: string): Promise<boolean> => {
    const loaded = await loadActiveRuns(options.db, options.runContext, principal);
    return loaded.ok && loaded.runs.some((r) => runHasConnector(r, connectorId));
  };
  return {
    async listTools(principal, connectorId) {
      const connector = await loadTeamConnector(options.db, principal.teamId, connectorId);
      if (!connector) {
        await auditListRefused(options.db, principal, connectorId, deniedAudits);
        return undefined;
      }
      if (!(await inSomeRun(principal, connector.id))) {
        await auditListRefused(
          options.db,
          principal,
          connectorId,
          deniedAudits,
          "connector_not_in_run",
        );
        return undefined;
      }
      const withResources = await loadResourceConnectors(
        options.db,
        principal.teamId,
        connector.id,
      );
      return {
        connector: { id: connector.id, name: connector.name },
        tools: exposedTools(connector),
        ...(withResources.length > 0 ? { resources: true as const } : {}),
      };
    },
    decide: (principal, request) => decideMcpCall(deps, principal, request),
    decideResource: (principal, request) =>
      decideResourceOp(
        { ...deps, resourceReadCeilingMib: options.resourceReadCeilingMib ?? 16 },
        principal,
        request,
      ),
    async revealCredential(principal, connectorId, revealOptions) {
      if (!options.envelope) return { ok: false, failure: "unavailable" };
      if (!(await inSomeRun(principal, connectorId))) {
        logger.info(
          { sandboxId: principal.sandboxId, teamId: principal.teamId, connectorId },
          "mcp: grant refused, connector in no active run",
        );
        return { ok: false, failure: "not_available" };
      }
      return reveal(principal.teamId, principal.userId, connectorId, revealOptions?.force === true);
    },
    revealForMember: (teamId, userId, connectorId) => reveal(teamId, userId, connectorId),
    async recordStepUp(principal, connectorId, source, scope) {
      if (!(await inSomeRun(principal, connectorId))) return false;
      return recordStepUp(
        options.db,
        { teamId: principal.teamId, userId: principal.userId, connectorId },
        source,
        scope,
      );
    },
    ...(options.progressKey
      ? {
          reportProgress: (principal, connectorId, report) =>
            reportProgress(
              {
                db: options.db,
                key: options.progressKey as Buffer,
                ...(options.callCancel ? { callCancel: options.callCancel } : {}),
                ...(options.now ? { now: options.now } : {}),
              },
              principal,
              connectorId,
              report,
            ),
          createElicitation: (principal, connectorId, body) =>
            createElicitation(
              {
                db: options.db,
                key: options.progressKey as Buffer,
                ...(options.now ? { now: options.now } : {}),
              },
              principal,
              connectorId,
              body,
            ),
          pollElicitation: (principal, connectorId, id, ticket, cancel) =>
            pollElicitation(
              {
                db: options.db,
                key: options.progressKey as Buffer,
                ...(options.now ? { now: options.now } : {}),
              },
              principal,
              connectorId,
              id,
              ticket,
              cancel,
            ),
        }
      : {}),
    ...(callCancel
      ? {
          cancelCall: (principal, connectorId, call) =>
            callCancel.cancel(principal.sandboxId, connectorId, call),
        }
      : {}),
    ...(options.parkTasks === true && options.progressKey
      ? {
          reportTask: (principal, connectorId, report) =>
            reportTask(
              {
                db: options.db,
                key: options.progressKey as Buffer,
                ...(options.now ? { now: options.now } : {}),
              },
              principal,
              connectorId,
              report,
            ),
        }
      : {}),
    ...(refresh ? { oauthRefresh: refresh } : {}),
  };
}
