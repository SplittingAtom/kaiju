import type { AuditEventDoc } from "./fragments.js";
import type { MCP_EVENTS } from "./mcp.js";

/**
 * The docs/audit-log.md rows of the mcp area's events (KOBE-815), in name order; the table is
 * generated from these (`pnpm --filter @kaiju/db audit:doc`). Add an event's row here in name order.
 */
export const MCP_EVENT_DOCS = {
  "mcp.app_call": {
    fields:
      "`connectorId`, `userId`, `tool`, `decision` (allowed, denied), `reason`, `templateSha256?`, `grantId?`, `credential?` (none, member, member_site, site; allowed calls)",
    when: "An MCP App asked for a `tools/call` under the viewing member (KOBE-436): read-only, app-visible tools of its connector, and write tools a team admin granted to that app (KOBE-642, `grantId`); every decision is recorded before a call is forwarded. Never arguments, results or credentials",
  },
  "mcp.app_card_dropped": {
    fields:
      "`connectorId`, `userId`, `threadId`, `tool`, `reason` (no_access, expired, too_many_cards, invalid)",
    when: "A rail-launched app card that waited for a run was dropped at insertion instead of inserted (KOBE-440)",
  },
  "mcp.app_grant.cleared": {
    fields:
      "`grantId`, `connectorId`, `templateUri`, `tool`, `reason` (tool_changed, tool_removed, template_changed, template_removed, connector_url_changed, connector_disabled)",
    when: "An app write grant was removed without a revoke (KOBE-642): the tool was re-approved with another input schema or annotations or left the connector, the template was re-pinned or left the connector, the connector's server URL changed (system actor), or a team admin disabled the connector for the team (that admin)",
  },
  "mcp.app_grant.granted": {
    fields:
      "`grantId`, `connectorId`, `name`, `templateUri`, `tool`, `annotations`, `before` (`{grantId}` or null), `after` (`{grantId}`)",
    when: "A team admin let one MCP App call one write tool of its connector (KOBE-642, Team console → Connectors)",
  },
  "mcp.app_grant.revoked": {
    fields:
      "`grantId`, `connectorId`, `name`, `templateUri`, `tool`, `before` (`{grantId}`), `after` (null)",
    when: "A team admin took an MCP App's write grant back (KOBE-642)",
  },
  "mcp.app_link_opened": {
    fields:
      "`connectorId`, `userId`, `uri`, `templateSha256`, `host`, `via` (allowlist, confirmed)",
    when: "An MCP App opened a link in a new tab (`ui/open-link`, KOBE-656) after a click or key press in its frame: the origin was on the connector's link allowlist, or the member confirmed it. The destination host only, never the path or query",
  },
  "mcp.context_starters_sample": {
    fields:
      "`connectorId`, `userId`, `tool`, `call` (describe, sample), `objectKind` (table, view, item), `decision` (allowed, denied), `reason`, `credential?` (none, member, member_site, site; allowed calls)",
    when: "The server called a connector's read-only describe or sample tool for an object a member attached to a new conversation, to write suggestions for it (KOBE-1001); checked like an MCP App's own call. Never arguments, names, rows or credentials",
  },
  "mcp.elicitation.answered": {
    fields:
      "`elicitationId`, `connectorId`, `userId`, `runId`, `threadId`, `tool`, `mode` (form, confirm, url), `action` (accept, decline, cancel), `answeredBy` (member, timeout, run_ended, kaiju, rule), `reason?` (secret_fields, url_not_allowed, unsupported_request, unattended, remembered_approval, allow_rule, not_shown), `decidedBy?`",
    when: "A connector's request for the member's input during a tool call was answered (KOBE-986): by the member, when it timed out, when the run ended, by Kaiju (a request it refuses, or an unattended run) or by a rule. Never the request's text or the answer",
  },
  "mcp.list_refused": {
    fields: "`sandboxId`, `userId`, `connectorId`, `reason`",
    when: "The MCP proxy asked to list the tools of a connector the team has not enabled; nothing is offered (KOBE-106), throttled per sandbox",
  },
  "mcp.resource_list": {
    fields:
      "`sandboxId`, `userId`, `connectorId`, `runId?`, `threadId?`, `kind` (resources, templates), `decision` (allowed, denied), `reason`, `credential?`",
    when: "The server decided a connector resource or resource template listing for the MCP proxy (KOBE-1119); counts and entries are never recorded here. Denials throttled per sandbox",
  },
  "mcp.resource_read": {
    fields:
      "`sandboxId`, `userId`, `connectorId`, `runId?`, `threadId?`, `toolCallId?`, `uriSha256`, `scheme`, `decision` (allowed, denied), `reason`, `approvalId?`, `approvalFailure?`, `maxBytes?`, `credential?`",
    when: "The server decided an agent's read of a connector resource for the MCP proxy (KOBE-1119, CR-9): the URI's SHA-256 and scheme only, never the URI or the content; every allowed read before it is forwarded, denials throttled per sandbox",
  },
  "mcp.task.cancelled": {
    fields:
      "`taskRef`, `connectorId`, `userId`, `tool`, `threadId?`, `cause` (stopped, member, thread_deleted)",
    when: "Kaiju sent `tasks/cancel` for a parked connector task (KOBE-987): the run was stopped, the member stopped the task on its card, or the conversation was deleted",
  },
  "mcp.task.completed": {
    fields: "`taskRef`, `connectorId`, `userId`, `tool`, `threadId`, `resumedRunId`",
    when: "A parked connector task completed and its result was posted into the conversation as a new run (KOBE-987). Never the result. System actor",
  },
  "mcp.task.created": {
    fields: "`taskRef`, `connectorId`, `userId`, `tool`, `threadId`, `runId`",
    when: "A connector answered an allowed tool call with a long-running task (MCP Tasks extension), which Kaiju parked and polls in the background (KOBE-987). `taskRef` is Kaiju's id, never the connector's task id; never the input or result",
  },
  "mcp.task.failed": {
    fields:
      "`taskRef`, `connectorId`, `userId`, `tool`, `threadId?`, `failure` (task_failed, expired, upstream_failed, resume_failed, not_connected)",
    when: "A parked connector task ended without a result in the conversation (KOBE-987): the connector said it failed, it expired, polling it kept failing, the member's connection was gone, or the conversation could not continue. System actor",
  },
  "mcp.tool_call": {
    fields:
      "`sandboxId`, `userId`, `connectorId`, `tool`, `runId?`, `threadId?`, `toolCallId?`, `decision` (allowed, denied), `reason`, `risk?`, `approvalId?`, `approvalFailure?`, `ruleId?`, `credential?` (none, member, member_site, site; allowed calls)",
    when: "The server decided an MCP `tools/call` for the MCP proxy (actor: the sandbox's user); every allowed call before it is forwarded, denials throttled per sandbox",
  },
} satisfies Record<keyof typeof MCP_EVENTS, AuditEventDoc>;
