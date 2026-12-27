import { sql, type KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { REFRESH_TIMEOUT_MS } from "../connectors/grant-refresh.js";
import { createGitMcpService, type GitMcpService } from "../git-tools/mcp-service.js";
import { createKaijuMcpService, type KaijuMcpService } from "../kaiju-mcp/service.js";
import { logger } from "../logger.js";
import { captureKey } from "../apps/capture-ticket.js";
import { approvalVerifierForMcp } from "../mcp/approvals.js";
import { createCallCancelRegistry } from "../mcp/call-cancel.js";
import { progressKey } from "../mcp/progress-ticket.js";
import { createMcpService, DENIED_AUDIT_RATE, type McpService } from "../mcp/service.js";
import type { ListenClient } from "../pg-listen.js";
import type { RunPolicyContextSource } from "../sandbox-wire/types.js";
import { createRateLimiter } from "../sandbox/rate-limit.js";
import type { ConnectorNet } from "./connectors.js";
import type { PolicyParts } from "./policy.js";

export interface McpParts {
  readonly mcp: McpService;
  readonly kaijuMcp: KaijuMcpService;
  readonly gitMcp: GitMcpService;
}

export interface McpInputs {
  readonly db: KaijuDatabase["db"];
  readonly listen: ListenClient;
  readonly policy: Pick<PolicyParts, "policySources" | "approvals">;
  readonly runContext: RunPolicyContextSource;
  readonly net: ConnectorNet;
  /** The chart's ceiling on one connector resource read, MiB (KOBE-1119). */
  readonly resourceReadCeilingMib: number;
}

/** One denied-call audit limiter per service (each its own, as before). */
function deniedAuditGate(): (sandboxId: string) => boolean {
  const limiter = createRateLimiter(DENIED_AUDIT_RATE);
  return (sandboxId: string) => limiter.take(sandboxId) === 0;
}

/**
 * The MCP proxy's re-check (KOBE-58), the built-in Kaiju MCP server (KOBE-619) and the built-in
 * git connector (KOBE-762), all on the same decision path. KOBE-1109: from createServerDeps,
 * unchanged.
 */
export function createMcpParts(options: ServerDepsOptions, inputs: McpInputs): McpParts {
  const { db, listen, policy, runContext, net } = inputs;
  const { policySources, approvals } = policy;
  const mcp = createMcpService({
    resourceReadCeilingMib: inputs.resourceReadCeilingMib,
    // Refreshes only: a shorter deadline than the connect flow's, so the proxy's grant call
    // outlasts a refresh (KOBE-778, P2-29).
    oauthIo: { policy: net.connectorUrlPolicy, timeoutMs: REFRESH_TIMEOUT_MS },
    db,
    policy: policySources,
    runContext,
    // Gate 2: KOBE-37's verifier (finds, verifies and consumes the signed approval).
    approvals: approvalVerifierForMcp(db, approvals.verifier),
    ...(options.envelope ? { envelope: options.envelope } : {}),
    ...(options.mcp?.now ? { now: options.mcp.now } : {}),
    captureKey: captureKey(options.authSecret),
    progressKey: progressKey(options.authSecret),
    // KOBE-1023: a per-call cancel that reached another mcp-proxy replica's server reaches this one.
    callCancel: createCallCancelRegistry({
      listen,
      send: async (channel, payload) => {
        await db.execute(sql`SELECT pg_notify(${channel}, ${payload})`);
      },
      log: logger,
    }),
    // KOBE-987: tasks are parked only where they can be polled.
    parkTasks: options.taskCaller !== undefined,
  });
  const kaijuMcp = createKaijuMcpService({
    db,
    publicUrl: new URL(options.publicUrl).origin,
    policy: policySources,
    runContext,
    approvals: approvalVerifierForMcp(db, approvals.verifier),
    mayAuditDenied: deniedAuditGate(),
    ...(options.mcp?.now ? { now: options.mcp.now } : {}),
  });
  // KOBE-762: the built-in git connector, on the same decision path as the Kaiju connector.
  const gitMcp = createGitMcpService({
    db,
    publicUrl: new URL(options.publicUrl).origin,
    envelope: options.envelope,
    net: net.gitHostNet,
    policy: policySources,
    runContext,
    approvals: approvalVerifierForMcp(db, approvals.verifier),
    mayAuditDenied: deniedAuditGate(),
    ...(options.mcp?.now ? { now: options.mcp.now } : {}),
  });
  return { mcp, kaijuMcp, gitMcp };
}
