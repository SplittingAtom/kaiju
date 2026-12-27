import { randomUUID } from "node:crypto";
import {
  PI_RESOURCE_TOOLS,
  RESOURCE_URI_FAULTS,
  resourceUriFacts,
  resourceUriFault,
  withTeam,
  type ConnectorResourceOp,
  type ConnectorResourceTemplateDefinition,
} from "@kaiju/db";
import {
  builtinToolDescriptor,
  type JsonObject,
  type PolicyReasonCode,
  type ToolDescriptor,
} from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import { approvedTemplates } from "../../connectors/resource-store.js";
import { MIB, readResourceReadMaxMib } from "../../connectors/resource-settings.js";
import { logger } from "../../logger.js";
import type { McpApprovalFailure } from "../approvals.js";
import { credentialFor, loadTeamConnector } from "../catalog.js";
import { decideAcrossRuns, policyInputFor } from "../decide-policy.js";
import { inputDigest } from "../decide-records.js";
import type { McpDecideDeps, McpPrincipal, McpUpstreamTarget } from "../decide-types.js";
import { engineForCall } from "../fan-out.js";
import { loadActiveRuns, runHasConnector, type ActiveRunContext } from "../run-context.js";
import { loadResourceConnectors, sendsUriAsHeader } from "./state.js";

/**
 * The MCP proxy's decision before every upstream `resources/list`, `resources/templates/list` and
 * `resources/read` (KOBE-1119, RS-1; spec connector-resources §4.3 "two decisions per read"). The
 * proxy names the connector, the operation and (for a read) the URI; the thread and tool call id
 * are claims it must prove. The server decides from its own state only:
 *
 * 1. the connector is enabled in the token's team with resources on (Site CR-1, Workspace CR-3);
 * 2. a read's URI passes CR-5 (`ui://`, malformed, over 2 KiB, not header-safe on 2026-07-28);
 * 3. the thread is the token user's, with an active run in this sandbox that has the connector;
 * 4. the engine decides Pi's tool (`list_mcp_resources`, `list_mcp_resource_templates`,
 *    `read_mcp_resource`) with input `{server, uri?}` under every active run (combined as for
 *    tools); an ask needs the signed approval of exactly that call in the named run;
 * 5. the decision is audited (`mcp.resource_read` / `mcp.resource_list`; the URI only as SHA-256
 *    and scheme, CR-9) before the allow is returned: no audit row, no upstream call.
 *
 * An allowed read carries `max_bytes` (CR-6: the Site setting within the chart's ceiling), checked
 * by the proxy on the decoded answer; an allowed template listing carries the approved templates
 * (CR-2), the only ones the proxy may pass on. Every error is a deny.
 */

export interface ResourceRequest {
  readonly connectorId: string;
  readonly op: ConnectorResourceOp;
  /** `resource_read` only. */
  readonly uri?: string;
  readonly threadId?: string;
  readonly toolCallId?: string;
}

export type ResourceDecision =
  | {
      readonly decision: "allow";
      readonly op: ConnectorResourceOp;
      readonly connector: McpUpstreamTarget;
      /** Pi's tool the operation belongs to. */
      readonly tool: { readonly pi_name: string };
      /** SHA-256 (hex) of the canonical `{server, uri?}` the decision covers. */
      readonly input_sha256: string;
      readonly reason: PolicyReasonCode;
      readonly approval_id?: string;
      /** `resource_read`: the most decoded content the proxy passes on (CR-6). */
      readonly max_bytes?: number;
      /** `resource_templates`: the approved templates (CR-2); the proxy passes on only these. */
      readonly templates?: readonly ConnectorResourceTemplateDefinition[];
    }
  | {
      readonly decision: "deny";
      readonly code: PolicyReasonCode;
      readonly message: string;
      readonly approval_failure?: McpApprovalFailure;
    };

export interface ResourceDecideDeps extends McpDecideDeps {
  /** The chart's ceiling on one read, MiB (CR-6). */
  readonly resourceReadCeilingMib: number;
}

const PLAIN_ID = /^[A-Za-z0-9_.:/-]{1,128}$/;

interface Facts {
  connectorId: string;
  runId?: string;
  threadId?: string;
  toolCallId?: string;
}

type Outcome =
  | {
      readonly decision: "allowed";
      readonly reason: PolicyReasonCode;
      readonly approvalId?: string;
      readonly maxBytes?: number;
      readonly credential: "none" | "member" | "member_site" | "site";
    }
  | {
      readonly decision: "denied";
      readonly reason: PolicyReasonCode;
      readonly approvalFailure?: McpApprovalFailure;
    };

async function auditResource(
  deps: McpDecideDeps,
  principal: McpPrincipal,
  request: ResourceRequest,
  facts: Facts,
  outcome: Outcome,
): Promise<void> {
  const common = {
    sandboxId: principal.sandboxId,
    userId: principal.userId,
    connectorId: facts.connectorId,
    ...(facts.runId === undefined ? {} : { runId: facts.runId }),
    ...(facts.threadId === undefined ? {} : { threadId: facts.threadId }),
    decision: outcome.decision,
    reason: outcome.reason,
    ...(outcome.decision === "allowed" ? { credential: outcome.credential } : {}),
  };
  await withTeam(deps.db, principal.teamId, (tx) =>
    request.op === "resource_read"
      ? recordAudit(tx, {
          action: "mcp.resource_read",
          teamId: principal.teamId,
          actor: { kind: "user", id: principal.userId },
          target: {
            ...common,
            ...(facts.toolCallId !== undefined && PLAIN_ID.test(facts.toolCallId)
              ? { toolCallId: facts.toolCallId }
              : {}),
            // CR-9: the URI's hash and scheme, never the URI.
            ...resourceUriFacts(typeof request.uri === "string" ? request.uri : ""),
            ...(outcome.decision === "allowed" && outcome.approvalId !== undefined
              ? { approvalId: outcome.approvalId }
              : {}),
            ...(outcome.decision === "denied" && outcome.approvalFailure !== undefined
              ? { approvalFailure: outcome.approvalFailure }
              : {}),
            ...(outcome.decision === "allowed" && outcome.maxBytes !== undefined
              ? { maxBytes: outcome.maxBytes }
              : {}),
          },
        })
      : recordAudit(tx, {
          action: "mcp.resource_list",
          teamId: principal.teamId,
          actor: { kind: "user", id: principal.userId },
          target: {
            ...common,
            kind: request.op === "resource_templates" ? "templates" : "resources",
          },
        }),
  );
}

/** Decides one resource request; never throws (every failure is a deny). */
export async function decideResourceOp(
  deps: ResourceDecideDeps,
  principal: McpPrincipal,
  request: ResourceRequest,
): Promise<ResourceDecision> {
  const facts: Facts = {
    connectorId: request.connectorId,
    ...(request.threadId === undefined ? {} : { threadId: request.threadId }),
    ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
  };
  const mayAudit = deps.mayAuditDenied ?? (() => true);
  const denied = async (
    code: PolicyReasonCode,
    message: string,
    approvalFailure?: McpApprovalFailure,
  ): Promise<ResourceDecision> => {
    if (mayAudit(principal.sandboxId)) {
      try {
        await auditResource(deps, principal, request, facts, {
          decision: "denied",
          reason: code,
          ...(approvalFailure === undefined ? {} : { approvalFailure }),
        });
      } catch (err) {
        logger.error({ err, code }, "mcp: denied resource request could not be audited");
      }
    }
    logger.info(
      { sandboxId: principal.sandboxId, teamId: principal.teamId, op: request.op, code },
      "mcp resource request denied",
    );
    return {
      decision: "deny",
      code,
      message: message.slice(0, 1000),
      ...(approvalFailure === undefined ? {} : { approval_failure: approvalFailure }),
    };
  };
  try {
    return await decideChecked(deps, principal, request, facts, denied);
  } catch (err) {
    logger.error({ err, sandboxId: principal.sandboxId }, "mcp: resource request not decided");
    return {
      decision: "deny",
      code: "policy_error",
      message: "Policy could not be evaluated, so the request was denied. Try again.",
    };
  }
}

type Denied = (
  code: PolicyReasonCode,
  message: string,
  approvalFailure?: McpApprovalFailure,
) => Promise<ResourceDecision>;

async function decideChecked(
  deps: ResourceDecideDeps,
  principal: McpPrincipal,
  request: ResourceRequest,
  facts: Facts,
  denied: Denied,
): Promise<ResourceDecision> {
  const enabled = await loadTeamConnector(
    deps.db,
    principal.teamId,
    request.connectorId,
    principal.userId,
  );
  if (!enabled)
    return denied("connector_not_enabled", "This connector is not enabled in your team.");
  const [connector] = await loadResourceConnectors(deps.db, principal.teamId, enabled.id);
  if (!connector) {
    return denied(
      "not_available",
      `${enabled.name} offers no resources to agents in this workspace.`,
    );
  }
  if (request.op === "resource_read") {
    const fault = resourceUriFault(request.uri, { headerSafe: sendsUriAsHeader(connector) });
    if (fault !== undefined) return denied("invalid_input", RESOURCE_URI_FAULTS[fault]);
  } else if (request.uri !== undefined) {
    return denied("invalid_input", "Only a read names a URI.");
  }
  if (request.threadId === undefined) {
    return denied("run_not_active", "The request names no thread, so it was denied.");
  }
  const loaded = await loadActiveRuns(deps.db, deps.runContext, principal);
  if (!loaded.ok)
    return denied("run_not_active", "Too many active runs in this sandbox; try again.");
  const named = loaded.runs.find((r) => r.threadId === request.threadId);
  if (!named) return denied("run_not_active", "No active run of this thread runs in this sandbox.");
  facts.runId = named.runId;
  if (!runHasConnector(named, connector.id)) {
    return denied(
      "connector_not_in_run",
      "This connector is not available to this run (it is off for this conversation, or the agent does not use it).",
    );
  }
  const piName = PI_RESOURCE_TOOLS[request.op];
  const descriptor = builtinToolDescriptor(piName);
  if (descriptor === undefined) return denied("unknown_tool", `${piName} is not a known tool.`);
  // The canonical input Pi's tool call carries (approvals are signed over it): `{server, uri}`.
  const input: JsonObject = {
    server: connector.name,
    ...(request.op === "resource_read" ? { uri: request.uri as string } : {}),
  };
  const toolCallId = request.toolCallId ?? `mcp-proxy-${randomUUID()}`;
  const decided = await decideUnderRuns(deps, principal, named, loaded.runs, {
    descriptor,
    toolCallId,
    input,
    exposure: connector.exposure,
  });
  if (decided.effect === "deny") return denied(decided.reason.code, decided.reason.message);
  let reason: PolicyReasonCode = decided.reason.code;
  let approvalId: string | undefined;
  if (decided.effect === "require_approval") {
    if (named.skillEval || named.trigger === "schedule") {
      return denied(
        named.skillEval ? "eval_run_no_prompt" : "scheduled_run_no_prompt",
        "This run never asks for approval; the request was denied.",
      );
    }
    const approved = await deps.approvals.authorize({
      teamId: principal.teamId,
      userId: principal.userId,
      runId: named.runId,
      tool: piName,
      ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
      input,
      now: (deps.now ?? (() => new Date()))(),
    });
    if (!approved.ok) {
      return denied(
        reason,
        "This request needs your approval and no valid signed approval exists for it, so it was denied.",
        approved.reason,
      );
    }
    reason = "approval_granted";
    approvalId = approved.approvalId;
  }
  const maxBytes =
    request.op === "resource_read"
      ? (await readResourceReadMaxMib(deps.db, deps.resourceReadCeilingMib)) * MIB
      : undefined;
  const templates =
    request.op === "resource_templates"
      ? await approvedTemplates(deps.db, connector.id)
      : undefined;
  await auditResource(deps, principal, request, facts, {
    decision: "allowed",
    reason,
    ...(approvalId === undefined ? {} : { approvalId }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    credential: await credentialFor(deps.db, principal, enabled),
  });
  return {
    decision: "allow",
    op: request.op,
    connector: {
      id: connector.id,
      name: connector.name,
      url: connector.url,
      auth_kind: connector.authKind,
      ...(connector.protocol === undefined ? {} : { protocol: connector.protocol }),
    },
    tool: { pi_name: piName },
    input_sha256: inputDigest(input),
    reason,
    ...(approvalId === undefined ? {} : { approval_id: approvalId }),
    ...(maxBytes === undefined ? {} : { max_bytes: maxBytes }),
    ...(templates === undefined ? {} : { templates }),
  };
}

/** The engine's decision under every active run, combined as for connector tools (review M1). */
async function decideUnderRuns(
  deps: McpDecideDeps,
  principal: McpPrincipal,
  named: ActiveRunContext,
  runs: readonly ActiveRunContext[],
  call: {
    readonly descriptor: ToolDescriptor;
    readonly toolCallId: string;
    readonly input: JsonObject;
    readonly exposure: "read_only" | "all" | "custom";
  },
) {
  const engine = engineForCall(deps.policy);
  const decide = (run: ActiveRunContext) =>
    engine.decide(
      policyInputFor(principal, run, call.descriptor, call.toolCallId, call.input, {
        enforcementPoint: "mcp_proxy",
        exposure: call.exposure,
      }),
    );
  const namedDecision = await decide(named);
  const { combined } = await decideAcrossRuns(
    { runId: named.runId, decision: namedDecision },
    runs,
    decide,
  );
  return combined;
}
