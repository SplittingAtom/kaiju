import { z } from "zod";
import { PI_TOOL_NAME_PATTERN, pinnedToolAnnotationsSchema } from "../../connectors/snapshot.js";
import { event, id, reasonCode, uiUri, type AuditEventDef } from "./fragments.js";
import { APP_CALL_REASONS, MCP_APPROVAL_FAILURES } from "./vocab.js";

/** An upstream MCP tool name (MCP grammar). */
const mcpToolName = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9_.-]{1,128}$/);

/** Which credential an allowed MCP call goes out with (KOBE-449, KOBE-934); never the key. */
export const MCP_CREDENTIAL_SOURCES = ["none", "member", "member_site", "site"] as const;

export const MCP_EVENTS = {
  // ── mcp: tool calls through the MCP proxy (KOBE-58, D27, D29); metadata only, never inputs ──
  /**
   * An MCP App's own `tools/call` under the viewing member's browser principal (KOBE-436, spec §6):
   * read-only, app-visible tools of the app's connector only. Every decision is recorded (denials
   * throttled per member and reason, rate-limit refusals once a minute). Never arguments, results
   * or credentials.
   */
  "mcp.app_call": event("team", {
    connectorId: id,
    userId: id,
    /** The upstream tool name (MCP grammar). */
    tool: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9_.-]{1,128}$/),
    decision: z.enum(["allowed", "denied"]),
    reason: z.enum(APP_CALL_REASONS),
    /** The pinned template of the app the call came from. */
    templateSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    /** KOBE-642: the team admin's grant that let the app call a write tool; absent otherwise. */
    grantId: id.optional(),
    /** Allowed calls (KOBE-934): which credential goes out, as on `mcp.tool_call`. */
    credential: z.enum(MCP_CREDENTIAL_SOURCES).optional(),
  }),
  /**
   * A context-aware starters sample (KOBE-1001, spec smart-starters 7.3): the server called a
   * connector's read-only describe or sample tool for an object the member attached, under the
   * member's own credential, exactly as an MCP App's own call is checked. One row per decision;
   * never the arguments, the object's name, the rows or the credential.
   */
  "mcp.context_starters_sample": event("team", {
    connectorId: id,
    userId: id,
    tool: mcpToolName,
    /** Which of the picker's calls: the object's columns or its first rows. */
    call: z.enum(["describe", "sample"]),
    objectKind: z.enum(["table", "view", "item"]),
    decision: z.enum(["allowed", "denied"]),
    reason: z.enum(APP_CALL_REASONS),
    credential: z.enum(MCP_CREDENTIAL_SOURCES).optional(),
  }),
  /**
   * KOBE-642: a grant stopped matching what the team admin approved and was removed: the tool was
   * re-approved with another input schema or annotations, or left the connector
   * (`tool_changed`, `tool_removed`), or the template was re-pinned (`template_changed`); or what
   * it hangs on went: the template left the connector (`template_removed`), the connector's server
   * URL changed (`connector_url_changed`), the team disabled the connector (`connector_disabled`,
   * actor: that team admin). System actor otherwise.
   */
  "mcp.app_grant.cleared": event("team", {
    grantId: id,
    connectorId: id,
    templateUri: uiUri,
    tool: mcpToolName,
    reason: z.enum([
      "tool_changed",
      "tool_removed",
      "template_changed",
      "template_removed",
      "connector_url_changed",
      "connector_disabled",
    ]),
  }),
  /**
   * KOBE-642: a team admin let one MCP App (`templateUri`) call one write tool of its connector.
   * `before` names a grant this one replaced (it no longer matched the pins), else null.
   */
  "mcp.app_grant.granted": event("team", {
    grantId: id,
    connectorId: id,
    name: z.string().max(64),
    templateUri: uiUri,
    tool: mcpToolName,
    annotations: pinnedToolAnnotationsSchema,
    before: z.strictObject({ grantId: id }).nullable(),
    after: z.strictObject({ grantId: id }),
  }),
  /** KOBE-642: a team admin took an app's write grant back. */
  "mcp.app_grant.revoked": event("team", {
    grantId: id,
    connectorId: id,
    name: z.string().max(64),
    templateUri: uiUri,
    tool: mcpToolName,
    before: z.strictObject({ grantId: id }),
    after: z.null(),
  }),
  /**
   * An MCP App opened a link in a new tab with `ui/open-link` (KOBE-656), after a user gesture in
   * its frame: `via` says whether the origin was on the connector's link allowlist or the member
   * confirmed it. The destination host only, never the path or query.
   */
  "mcp.app_link_opened": event("team", {
    connectorId: id,
    userId: id,
    uri: uiUri,
    templateSha256: z.string().regex(/^[0-9a-f]{64}$/),
    host: z.string().min(1).max(260),
    via: z.enum(["allowlist", "confirmed"]),
  }),
  /**
   * A rail-launched app card that waited for a run was not inserted (KOBE-440, review LOW-2): the
   * member could no longer open the app (`no_access`), it waited more than 10 minutes
   * (`expired`), it would have made too many cards in a row, or it was not a valid card.
   */
  "mcp.app_card_dropped": event("team", {
    connectorId: id,
    userId: id,
    threadId: id,
    tool: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9_.-]{1,128}$/),
    reason: z.enum(["no_access", "expired", "too_many_cards", "invalid"]),
  }),
  /**
   * KOBE-986 (MCP-4): a connector's request for the member's input during a call was answered:
   * by the member (`decidedBy`), by its timeout, by the run ending, by Kaiju (a request it refuses,
   * or nobody watching the run) or by the member's remembered approval or a team allow rule
   * (`reason`). Never the request's text or the answer.
   */
  "mcp.elicitation.answered": event("team", {
    elicitationId: id,
    connectorId: id,
    userId: id,
    runId: id,
    threadId: id,
    /** Pi tool name (`mcp__<server>__<tool>`). */
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    /** `confirm`: a form without fields. */
    mode: z.enum(["form", "confirm", "url"]),
    action: z.enum(["accept", "decline", "cancel"]),
    answeredBy: z.enum(["member", "timeout", "run_ended", "kaiju", "rule"]),
    reason: z
      .enum([
        "secret_fields",
        "url_not_allowed",
        "unsupported_request",
        "unattended",
        "remembered_approval",
        "allow_rule",
        "not_shown",
      ])
      .optional(),
    decidedBy: id.optional(),
  }),
  /**
   * The server decided an MCP `tools/call` the proxy asked about (actor: the sandbox's user). Every
   * allowed call is recorded before the proxy forwards it; denied calls are throttled per sandbox.
   * `reason` is the deciding policy reason code (`approval_granted` when a signed approval was
   * verified and consumed); `approvalFailure` says why an approval did not authorise the call.
   */
  /**
   * KOBE-987 (MCP-5): a connector answered an allowed tool call with a long-running task (MCP
   * Tasks extension), which Kaiju parked and polls. `taskRef` is Kaiju's id for it (never the
   * upstream's task id). Never the input or result. Actor: the member whose sandbox made the call.
   */
  "mcp.task.created": event("team", {
    taskRef: id,
    connectorId: id,
    userId: id,
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    threadId: id,
    runId: id,
  }),
  /**
   * The task completed and its result was posted into the conversation as a new run
   * (`resumedRunId`). Never the result. System actor.
   */
  "mcp.task.completed": event("team", {
    taskRef: id,
    connectorId: id,
    userId: id,
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    threadId: id,
    resumedRunId: id,
  }),
  /**
   * Kaiju sent `tasks/cancel` for the task: the run was stopped (`stopped`), the member stopped
   * the task on its card (`member`), or the conversation was deleted (`thread_deleted`).
   */
  "mcp.task.cancelled": event("team", {
    taskRef: id,
    connectorId: id,
    userId: id,
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    threadId: id.optional(),
    cause: z.enum(["stopped", "member", "thread_deleted"]),
  }),
  /**
   * The task ended without a result in the conversation: the connector said it failed, it
   * expired, polling it kept failing, or the conversation could not continue. System actor.
   */
  "mcp.task.failed": event("team", {
    taskRef: id,
    connectorId: id,
    userId: id,
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    threadId: id.optional(),
    failure: z.enum([
      "task_failed",
      "expired",
      "upstream_failed",
      "resume_failed",
      "not_connected",
    ]),
  }),
  "mcp.tool_call": event("team", {
    sandboxId: id,
    userId: id,
    connectorId: id,
    /** Pi tool name (`mcp__<server>__<tool>`), policy metadata. */
    tool: z.string().max(256).regex(PI_TOOL_NAME_PATTERN),
    runId: id.optional(),
    threadId: id.optional(),
    /** Only when the client sent one in `_meta` and it is a plain id. */
    toolCallId: z
      .string()
      .regex(/^[A-Za-z0-9_.:/-]{1,128}$/)
      .optional(),
    decision: z.enum(["allowed", "denied"]),
    reason: reasonCode,
    risk: z.enum(["read", "write", "destructive"]).optional(),
    approvalId: id.optional(),
    approvalFailure: z.enum(MCP_APPROVAL_FAILURES).optional(),
    /** The member's remembered approval that allowed it (KOBE-289). */
    ruleId: id.optional(),
    /**
     * Allowed calls (KOBE-449): which credential the proxy attaches: none, the member's own grant
     * in this team (`member`), the member's own Site credential (`member_site`, KOBE-934), or the
     * KOBE-303 site-wide key. Never the key or its hint.
     */
    credential: z.enum(MCP_CREDENTIAL_SOURCES).optional(),
  }),

  /**
   * KOBE-1119 (RS-1, CR-9): the server decided a connector resource read for the MCP proxy. Only
   * the URI's SHA-256 and scheme, never the URI (it can name customers or documents) or content.
   */
  "mcp.resource_read": event("team", {
    sandboxId: id,
    userId: id,
    connectorId: id,
    runId: id.optional(),
    threadId: id.optional(),
    toolCallId: z
      .string()
      .regex(/^[A-Za-z0-9_.:/-]{1,128}$/)
      .optional(),
    uriSha256: z.string().regex(/^[0-9a-f]{64}$/),
    scheme: z.string().regex(/^[a-z][a-z0-9+.-]{0,31}$|^none$/),
    decision: z.enum(["allowed", "denied"]),
    reason: reasonCode,
    approvalId: id.optional(),
    approvalFailure: z.enum(MCP_APPROVAL_FAILURES).optional(),
    /** Allowed reads: the cap the proxy enforces on the decoded content (CR-6). */
    maxBytes: z.number().int().positive().optional(),
    credential: z.enum(MCP_CREDENTIAL_SOURCES).optional(),
  }),
  /** KOBE-1119: the server decided a resource or template listing for the MCP proxy (no entries). */
  "mcp.resource_list": event("team", {
    sandboxId: id,
    userId: id,
    connectorId: id,
    runId: id.optional(),
    threadId: id.optional(),
    kind: z.enum(["resources", "templates"]),
    decision: z.enum(["allowed", "denied"]),
    reason: reasonCode,
    credential: z.enum(MCP_CREDENTIAL_SOURCES).optional(),
  }),
  /**
   * The MCP proxy asked for the tools of a connector the team has not enabled (KOBE-106); nothing
   * is listed. Throttled per sandbox like denied calls.
   */
  "mcp.list_refused": event("team", {
    sandboxId: id,
    userId: id,
    connectorId: id,
    reason: reasonCode,
  }),
} as const satisfies Record<string, AuditEventDef>;
