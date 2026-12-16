import { withTeam, type AppCallReason, type KaijuDb, type PinnedTool } from "@kaiju/db";
import { toolInputSchema, type JsonObject } from "@kaiju/protocol";
import { SpanKind, SpanStatusCode, withSpan, type Span } from "@kaiju/telemetry";
import { recordAudit } from "../audit/record.js";
import { paramHeadersOf } from "../connectors/param-headers.js";
import { connectorsOffIn } from "../connectors/thread-connectors.js";
import { viewerProjectIds } from "../threads/references.js";
import { findThread } from "../threads/repository.js";
import { logger } from "../logger.js";
import type { McpService } from "../mcp/service.js";
import type { PolicyRuleSource } from "../policy/engine.js";
import type { SharedRateLimit } from "../rate-limit.js";
import type { RateLimiter } from "../sandbox/rate-limit.js";
import type { AppCaller, AppCallRequest } from "./app-caller.js";
import type { SchemaValidator } from "./validate-pool.js";
import { appConnectorOf, memberApp, type MemberApp } from "./catalog.js";
import {
  appBridgeDecision,
  checkAppTool,
  grantRefusal,
  needsAppGrant,
  validateArguments,
} from "./decide.js";
import { appGrants } from "./grants.js";

/**
 * An MCP App's own `tools/call` under the viewing member's browser principal (KOBE-436, spec §6):
 * `{kind: browser, userId, teamId}` from the session and the active team, with no thread and no
 * run, so it can never obtain an approval. Checked in order, failing closed, with one
 * `mcp.app_call` audit row per decision (allowed rows before the call is forwarded):
 *
 * 0. a per-member rate limit (burst 30, then 5 per second), taken by the route before the
 *    body is read ({@link takeRateToken});
 * 1. the app is live for the member (MA8) and the tool is of the app's connector;
 *    a call naming the thread on screen (a rail picker, KOBE-460: it has no card) also needs
 *    that thread to be one the member may read, with the app's connector not off in it;
 * 2. the tool is pinned, app-visible and in the team's exposure;
 * 3. the arguments are a JSON object of at most 64 KiB valid against the pinned schema (one
 *    validation per member at a time; a full validator answers `validation_busy`, 503);
 *    a write tool then needs a team admin's grant for this app (KOBE-642, `app_tool_not_granted`);
 * 4. policy at `app_bridge` (MA5): deny rules, ask → deny, read only unless granted; no user rule
 *    widens it; a granted write also takes a token of the tighter write bucket (per member and
 *    app, {@link AppCallDeps.writeLimiter});
 * 5. the member's credential is revealed (grant or site key, the full liveness chain);
 * 6. mcp-proxy calls the upstream; the result goes back as is.
 *
 * Nothing about the credential reaches the browser, a log line, an audit row or an event.
 */
export interface AppCallDeps {
  readonly db: KaijuDb;
  readonly mcp: Pick<McpService, "revealForMember">;
  readonly rules: PolicyRuleSource;
  readonly caller: AppCaller;
  /** Runs pinned schemas off the event loop with a deadline (review HIGH-1). */
  readonly validator: SchemaValidator;
  /** The member's app-call rate, shared by every server replica (KOBE-810). */
  readonly limiter: SharedRateLimit;
  /** KOBE-642: granted write calls, per member and app, shared by every replica. */
  readonly writeLimiter: SharedRateLimit;
  /** Throttles the audit of rate-limited refusals (one per member per window). */
  readonly limitedAudits: RateLimiter;
  /** Throttles denial audits per member and reason (burst 20, then one per 3 s). */
  readonly deniedAudits: RateLimiter;
  readonly now?: () => Date;
}

export interface BrowserPrincipal {
  readonly kind: "browser";
  readonly userId: string;
  readonly teamId: string;
}

type Status = 403 | 404 | 422 | 429 | 502 | 503;

export type AppCallOutcome =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly status: Status;
      readonly code: AppCallReason;
      readonly message: string;
    };

const MESSAGES: Readonly<Record<AppCallReason, string>> = {
  allowed: "",
  app_not_available: "This app is not available to you in this team.",
  thread_not_found: "No thread with that id.",
  connector_off: "This app's connector is off in this conversation. Turn it on from the + menu.",
  tool_not_in_app: "This app cannot call that tool.",
  tool_drifted: "That tool changed and is waiting for a site admin's review.",
  tool_not_read_only: "Apps may call only read-only tools.",
  app_tool_not_granted:
    "Your team admin has not allowed this app to call that tool. Ask them to allow it under Team console → Connectors.",
  tool_not_app_visible: "That tool is not offered to apps.",
  connector_exposure: "Your team does not expose that tool.",
  invalid_arguments: "The tool's arguments are not valid.",
  validation_busy: "Kaiju is still checking this app's previous call. Try again in a moment.",
  site_deny_rule: "Site policy blocks that tool.",
  team_deny_rule: "Team policy blocks that tool.",
  app_no_prompt: "That tool needs an approval, and apps cannot ask for one.",
  app_read_only: "Apps may call only read-only tools.",
  not_connected: "Connect your account for this connector first.",
  credential_unavailable: "Your connector credentials are unavailable right now. Try again.",
  rate_limited: "Too many calls from this app. Wait a moment.",
  upstream_failed: "The connector's server did not answer the call.",
};

const STATUS: Readonly<Record<AppCallReason, Status>> = {
  allowed: 403,
  app_not_available: 404,
  thread_not_found: 404,
  connector_off: 403,
  tool_not_in_app: 403,
  tool_drifted: 403,
  tool_not_read_only: 403,
  app_tool_not_granted: 403,
  tool_not_app_visible: 403,
  connector_exposure: 403,
  invalid_arguments: 422,
  validation_busy: 503,
  site_deny_rule: 403,
  team_deny_rule: 403,
  app_no_prompt: 403,
  app_read_only: 403,
  not_connected: 403,
  credential_unavailable: 502,
  rate_limited: 429,
  upstream_failed: 502,
};

const refused = (code: AppCallReason): AppCallOutcome => ({
  ok: false,
  status: STATUS[code],
  code,
  message: MESSAGES[code],
});

interface Audited {
  readonly connectorId: string;
  readonly tool: string;
  readonly templateSha256?: string | undefined;
  /** KOBE-642: the grant that let a write call through. */
  readonly grantId?: string | undefined;
  /** Allowed calls (KOBE-934): which credential goes out (the reveal's source). */
  readonly credential?: "none" | "member" | "member_site" | "site" | undefined;
}

async function audit(
  db: KaijuDb,
  p: BrowserPrincipal,
  audited: Audited,
  reason: AppCallReason,
): Promise<void> {
  // The tool name is recorded only when it is a plausible MCP name (it comes from the app).
  const what = {
    ...audited,
    tool: /^[A-Za-z0-9_.-]{1,128}$/.test(audited.tool) ? audited.tool : "invalid",
  };
  await withTeam(db, p.teamId, (tx) =>
    recordAudit(tx, {
      action: "mcp.app_call",
      teamId: p.teamId,
      actor: { kind: "user", id: p.userId },
      target: {
        connectorId: what.connectorId,
        userId: p.userId,
        tool: what.tool,
        decision: reason === "allowed" ? "allowed" : "denied",
        reason,
        ...(what.templateSha256 === undefined ? {} : { templateSha256: what.templateSha256 }),
        ...(what.grantId === undefined ? {} : { grantId: what.grantId }),
        ...(what.credential === undefined ? {} : { credential: what.credential }),
      },
    }),
  );
}

/** An audited refusal. */
async function deny(
  deps: AppCallDeps,
  p: BrowserPrincipal,
  what: Audited,
  reason: AppCallReason,
): Promise<AppCallOutcome> {
  // Like `mcp.tool_call` denials (review LOW-5): a burst of denials is audited, a flood is not.
  if (deps.deniedAudits.take(`${p.userId}:${reason}`) === 0) await audit(deps.db, p, what, reason);
  return refused(reason);
}

/**
 * Step 1, for a call naming the thread on screen (KOBE-460): the member may read it (their own,
 * or shared with them; never another team's, RLS and `team_id` both), and the app's connector is
 * not off there. Undefined when the call may go on.
 */
async function threadRefusal(
  db: KaijuDb,
  p: BrowserPrincipal,
  threadId: string,
  connectorId: string,
): Promise<AppCallReason | undefined> {
  return withTeam(db, p.teamId, async (tx) => {
    const viewer = {
      teamId: p.teamId,
      userId: p.userId,
      projectIds: await viewerProjectIds(tx, p.teamId, p.userId),
    };
    if (!(await findThread(tx, viewer, threadId))) return "thread_not_found";
    const off = await connectorsOffIn(tx, p.teamId, threadId);
    return off.has(connectorId) ? "connector_off" : undefined;
  });
}

/** Steps 1-4: the decision, without any credential. */
async function decide(
  deps: AppCallDeps,
  p: BrowserPrincipal,
  app: MemberApp,
  toolName: string,
  args: unknown,
  now: Date,
): Promise<
  | { ok: true; args: JsonObject; grantId: string | undefined; tool: PinnedTool }
  | { ok: false; reason: AppCallReason; grantId?: string }
> {
  const checked = checkAppTool(app.connector, toolName);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const input = toolInputSchema.safeParse(args ?? {});
  if (!input.success) return { ok: false, reason: "invalid_arguments" };
  const valid = await validateArguments(deps.validator, checked.tool, input.data, p.userId);
  if (valid !== "valid") {
    return { ok: false, reason: valid === "busy" ? "validation_busy" : "invalid_arguments" };
  }
  // Rule 2 (KOBE-642): a write tool needs this app's grant; a grant of another app never counts.
  const grantId = needsAppGrant(checked.tool)
    ? (await appGrants(deps.db, p.teamId, app.connector.id, app.uri, app.connector.tools)).get(
        checked.tool.name,
      )
    : undefined;
  const ungranted = grantRefusal(checked.tool, grantId !== undefined);
  if (ungranted) return { ok: false, reason: ungranted };
  const rules = await deps.rules.load(p.teamId, p.userId, now);
  const bridge = appBridgeDecision(
    app.connector.id,
    checked.tool,
    input.data,
    rules,
    now,
    grantId !== undefined,
  );
  if (!bridge.allowed) return { ok: false, reason: bridge.reason };
  // The tighter write bucket (KOBE-642): per member and app.
  if (grantId !== undefined && !(await deps.writeLimiter.allow(`${p.userId}:${app.appId}`))) {
    return { ok: false, reason: "rate_limited", grantId };
  }
  return { ok: true, args: input.data, grantId, tool: checked.tool };
}

/**
 * Step 0 (review MEDIUM-1, LOW-5): the per-member rate limit, taken before the request body is
 * read. Keyed by the user (not team and user) and counted in Postgres, so the bucket holds across
 * server replicas (KOBE-810); Postgres unreachable fails the request. A refusal is audited at most
 * once a minute per member.
 */
export async function takeRateToken(
  deps: AppCallDeps,
  p: BrowserPrincipal,
  appId: string,
): Promise<AppCallOutcome | undefined> {
  if (await deps.limiter.allow(p.userId)) return undefined;
  if (deps.limitedAudits.take(p.userId) === 0) {
    const connectorId = await appConnectorOf(deps.db, appId);
    if (connectorId) await audit(deps.db, p, { connectorId, tool: "rate_limited" }, "rate_limited");
  }
  return refused("rate_limited");
}

type Decided =
  | {
      readonly ok: true;
      readonly app: MemberApp;
      readonly what: Audited;
      readonly args: JsonObject;
      /** The pinned tool (its `x-mcp-header` declarations name the call's headers, KOBE-1013). */
      readonly tool: PinnedTool;
    }
  | { readonly ok: false; readonly reason: AppCallReason; readonly what?: Audited };

/** Steps 1-4 for one request: the app, the thread on screen, then {@link decide}. */
async function decideCall(
  deps: AppCallDeps,
  p: BrowserPrincipal,
  appId: string,
  request: {
    readonly tool: string;
    readonly arguments?: unknown;
    readonly threadId?: string | undefined;
  },
  now: Date,
): Promise<Decided> {
  const app = await memberApp(deps.db, p.teamId, p.userId, appId);
  if (!app) {
    // Not live for this member (connector not enabled, no key, drifted template, ...): audited
    // against the connector when the id names a real app; an unknown id has nothing to name.
    const connectorId = await appConnectorOf(deps.db, appId);
    return {
      ok: false,
      reason: "app_not_available",
      ...(connectorId ? { what: { connectorId, tool: request.tool } } : {}),
    };
  }
  const what = { connectorId: app.connector.id, tool: request.tool, templateSha256: app.sha256 };
  if (request.threadId !== undefined) {
    const refusal = await threadRefusal(deps.db, p, request.threadId, app.connector.id);
    if (refusal) return { ok: false, reason: refusal, what };
  }
  const decided = await decide(deps, p, app, request.tool, request.arguments, now);
  return decided.ok
    ? {
        ok: true,
        app,
        what: { ...what, grantId: decided.grantId },
        args: decided.args,
        tool: decided.tool,
      }
    : {
        ok: false,
        reason: decided.reason,
        what: decided.grantId === undefined ? what : { ...what, grantId: decided.grantId },
      };
}

/**
 * A step's outcome on its span (KOBE-527). Values are fixed reason or failure codes, never ids,
 * names or content; `error` (when given) also sets the span's status.
 */
function outcome(span: Span, value: string, error?: boolean): void {
  span.setAttribute("kaiju.app_call.outcome", value);
  if (error === undefined) return;
  span.setAttribute("kaiju.app_call.error", error);
  if (error) span.setStatus({ code: SpanStatusCode.ERROR });
}

/**
 * One app call (steps 1-6). Each step is a child span of the route's (KOBE-527), so a trace
 * shows where the time goes: `app_call.decide` (steps 1-4), `app_call.credential` (5),
 * `app_call.audit` (the allowed row) and `app_call.proxy` (6: mcp-proxy and the app backend; the
 * proxy starts a trace of its own, where `mcp.upstream` is the backend's share).
 */
/** The pinned tool's `x-mcp-header` declarations for the proxy (KOBE-1013), when it has any. */
function paramHeadersFor(tool: PinnedTool): Pick<AppCallRequest, "paramHeaders"> {
  const { param_headers: headers } = paramHeadersOf(tool.input_schema);
  return headers === undefined ? {} : { paramHeaders: headers };
}

export async function callApp(
  deps: AppCallDeps,
  p: BrowserPrincipal,
  appId: string,
  request: {
    readonly tool: string;
    readonly arguments?: unknown;
    /** The thread on screen, sent by a rail picker (KOBE-460); a card's call names none. */
    readonly threadId?: string | undefined;
  },
): Promise<AppCallOutcome> {
  const now = deps.now?.() ?? new Date();
  const decided = await withSpan("app_call.decide", {}, async (span) => {
    const d = await decideCall(deps, p, appId, request, now);
    outcome(span, d.ok ? "allowed" : d.reason);
    return d;
  });
  if (!decided.ok) {
    return decided.what ? deny(deps, p, decided.what, decided.reason) : refused(decided.reason);
  }
  const { app, what } = decided;

  let credential: Parameters<AppCaller["call"]>[0]["credential"];
  let used: Audited["credential"] = "none";
  if (app.connector.authKind !== "none") {
    const revealed = await withSpan("app_call.credential", {}, async (span) => {
      const r = await deps.mcp.revealForMember(p.teamId, p.userId, app.connector.id);
      const code = r.ok
        ? "ok"
        : r.failure === "unavailable"
          ? "credential_unavailable"
          : "not_connected";
      outcome(span, code, !r.ok);
      return r;
    });
    if (!revealed.ok) {
      const reason =
        revealed.failure === "unavailable" ? "credential_unavailable" : "not_connected";
      return deny(deps, p, what, reason);
    }
    credential = revealed.credential;
    used = revealed.source;
  }
  await withSpan("app_call.audit", {}, () =>
    audit(deps.db, p, { ...what, credential: used }, "allowed"),
  );
  const answer = await withSpan("app_call.proxy", { kind: SpanKind.CLIENT }, async (span) => {
    const a = await deps.caller.call({
      connectorId: app.connector.id,
      url: app.connector.url,
      tool: request.tool,
      arguments: decided.args,
      // KOBE-1013: from the pinned schema; the values come from these same arguments.
      ...paramHeadersFor(decided.tool),
      ...(credential === undefined ? {} : { credential }),
    });
    outcome(span, a.ok ? "ok" : a.failure, !a.ok);
    return a;
  });
  if (answer.ok) return { ok: true, result: answer.result };
  logger.info(
    { connectorId: app.connector.id, tool: request.tool, failure: answer.failure },
    "app call failed upstream",
  );
  return refused("upstream_failed");
}
