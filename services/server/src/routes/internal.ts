import { createHash, timingSafeEqual } from "node:crypto";
import { honoMetrics, honoTracing } from "@kaiju/telemetry";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  CONNECTOR_RESOURCE_OPS,
  and,
  connectorProtocolOf,
  connectors,
  eq,
  isNull,
} from "@kaiju/db";
import { requestProtocolRecheck } from "../connectors/protocol-recheck.js";
import { idSchema, PRE_RENAME_SEGMENT, uuidSchema } from "@kaiju/protocol";
import { logger } from "../logger.js";
import { reportCapturedResult, resultReportSchema, type AppResultsDeps } from "../apps/results.js";
import { authenticateSandbox, sandboxTokenOf, type McpAuthDeps } from "../mcp/principal.js";
import { callRefSchema } from "../mcp/call-cancel.js";
import { progressReportSchema } from "../mcp/progress.js";
import {
  elicitationCreateSchema,
  elicitationPollSchema,
  type ProxyAnswer,
} from "../mcp/elicitation/service.js";
import { taskReportSchema } from "../mcp/tasks/report.js";
import type { McpService } from "../mcp/service.js";
import type { KaijuMcpService } from "../kaiju-mcp/service.js";
import type { GitMcpService } from "../git-tools/mcp-service.js";
import { createRateLimiter, type RateLimiter } from "../sandbox/rate-limit.js";
import { invalidRequest, notFound, readJson } from "../http/request.js";
import { createInternalGitRoutes, type InternalGitDeps } from "./internal-git.js";
import { createInternalTelemetryRoutes, type InternalTelemetryDeps } from "./internal-telemetry.js";

/**
 * The server's internal listener (port 8082): the MCP proxy's policy re-check (KOBE-58). Not on the
 * user app (ingress) nor the sandbox listener (8081, which sandboxes reach): the release
 * NetworkPolicy admits only the MCP proxy's pods to this port, and every request must carry the
 * proxy's internal key. The caller's identity is the sandbox's own `kobe.mcp-proxy` session token
 * (`Kaiju-Sandbox-Token`), which the server verifies itself: the proxy cannot speak for a sandbox
 * whose token it has not seen.
 *
 * POST /internal/v1/mcp/connectors/{id}/tools → 200 `{connector, tools}` (pinned + exposed)
 * POST /internal/v1/mcp/connectors/{id}/calls  `{tool, arguments, thread_id?, tool_call_id?}`
 *      → 200 `{decision: "allow", connector, tool: {name, pi_name, model_visible: true},
 *        input_sha256, reason, approval_id?}` (`model_visible`: KOBE-435, see install.md)
 *      | 200 `{decision: "deny", code, message, approval_failure?}`
 * 401 `unauthorized` (internal key), 401 `sandbox_unauthorized` (token, liveness, membership),
 * POST /internal/v1/mcp/connectors/{id}/grant `{refresh?: "force"}` → 200 `{kind: "api_key", api_key}` for
 *      the sandbox's own user only (KOBE-108); `refresh: "force"` (KOBE-778) refreshes an OAuth
 *      token the upstream refused; 404 `not_connected` | `connector_not_available`, 503 `unavailable`
 * POST /internal/v1/mcp/connectors/{id}/step-up `{source: "member" | "member_site", scope}` → 204
 *      (KOBE-1014: an upstream 403 `insufficient_scope`; kept on that credential for the next
 *      reconnect) | 404 `not_connected`
 * POST /internal/v1/mcp/connectors/{id}/progress `{ticket, progress?, total?, message?}` (KOBE-985)
 *      → 202 `{status: "active"}` (a `tool.progress` event when it carried progress); 409
 *      `run_not_active` (cancel the call upstream); 403 `ticket_invalid`; 429 `rate_limited`
 * POST /internal/v1/mcp/connectors/{id}/elicitations `{ticket, request, max_wait_ms}` (KOBE-986)
 *      → 200 `{status: "answered", action, by, content?}` | `{status: "pending", id, expires_at}`;
 *      POST .../elicitations/{eid} `{ticket}` → the same, once answered; 409 `run_not_active`
 *      (cancel the call upstream); 403 `ticket_invalid`; 429 `rate_limited`
 * POST /internal/v1/mcp/connectors/{id}/tasks `{ticket, task}` (KOBE-987) → 201 `{status:
 *      "stored"}` (the connector answered with a task; the server parks and polls it); 409
 *      `run_not_active` (cancel the task upstream); 403 `ticket_invalid`; 404 when not parked
 * POST /internal/v1/mcp/connectors/{id}/results `{ticket, input, result}` (KOBE-438) → 201
 *      `{storage}`; 403 `ticket_invalid`, 409 `run_not_active`, 429 `too_many_unclaimed` (the allow's `app_capture.ticket`, MCP Apps)
 * POST /internal/v1/mcp/connectors/{id}/resources `{op: "resource_list" | "resource_templates" |
 *      "resource_read", uri?, thread_id?, tool_call_id?}` (KOBE-1119) → 200 `{decision: "allow", op,
 *      connector, tool: {pi_name}, input_sha256, reason, approval_id?, max_bytes? (reads),
 *      templates? (approved, template listings)}` | 200 `{decision: "deny", code, message}`
 * POST /internal/v1/mcp/git/list, /git/calls → the same for the built-in git connector (KOBE-762).
 * POST /internal/v1/mcp/kaiju/list → 200 `{connector, tools}` (KOBE-619: the built-in Kaiju connector's
 *      tools for this person now) | 404 `connector_not_available`
 * POST /internal/v1/mcp/kaiju/calls `{tool, arguments, thread_id?, tool_call_id?}` → 200
 *      `{outcome: "result", result}` | `{outcome: "denied" | "error", code, message}`: decided and
 *      executed in this one request (spec kobe-admin-mcp §3) | 404 `connector_not_available`
 * 429 `rate_limited` (per sandbox, `DECIDE_RATE`),
 * 404 `connector_not_available`, 400 `invalid_request`.
 */
export const INTERNAL_KEY_MIN_LENGTH = 32;
/** Tool inputs are at most 1 MiB at the proxy; the envelope adds a little. */
export const INTERNAL_BODY_LIMIT = 1_200_000;
/** A captured result (KOBE-438): the proxy's 4 MiB response cap, the ticket and the envelope. */
export const RESULT_REPORT_BODY_LIMIT = 4 * 1024 * 1024 + 16 * 1024;
/**
 * Decisions per sandbox, across all proxy replicas of this server replica (review L5): a backstop
 * behind the proxy's own per-replica rate limit (burst 60, then 10/s).
 */
export const DECIDE_RATE = { capacity: 120, refillPerSecond: 20 } as const;

/**
 * Progress reports and run checks per sandbox (KOBE-985): the proxy sends at most two a second
 * per call (and a check every 5 s); this allows a handful of calls at once.
 */
export const PROGRESS_RATE = { capacity: 40, refillPerSecond: 10 } as const;

const FORWARDED_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded"];

export interface InternalAppDeps {
  /** Shared with the MCP proxy (chart-generated Secret). */
  readonly internalKey: string;
  readonly mcp: McpService;
  /** MCP Apps result reports (KOBE-438); unset: refused as not available. */
  readonly appResults?: AppResultsDeps;
  readonly auth: McpAuthDeps;
  readonly decideLimiter?: RateLimiter;
  /** Progress reports per sandbox (KOBE-985); default {@link PROGRESS_RATE}. */
  readonly progressLimiter?: RateLimiter;
  /** The built-in Kaiju MCP server (KOBE-619); unset: its routes answer not available. */
  readonly kaiju?: KaijuMcpService;
  /** The built-in git connector (KOBE-762), served like the Kaiju connector. */
  readonly gitMcp?: GitMcpService;
  /** The egress proxy's git decisions (KOBE-763), with its own key; unset: not mounted. */
  readonly git?: InternalGitDeps;
  /** The tracing configuration for the proxies and the gateway (KOBE-643); unset: not mounted. */
  readonly telemetry?: InternalTelemetryDeps;
}

const callBodySchema = z.strictObject({
  tool: z.string().min(1).max(128),
  arguments: z.unknown().optional(),
  thread_id: uuidSchema.optional(),
  tool_call_id: idSchema.optional(),
});

/** A resource request (KOBE-1119): the URI is checked again by the decision (CR-5). */
const resourceBodySchema = z.strictObject({
  op: z.enum(CONNECTOR_RESOURCE_OPS),
  uri: z.string().max(8192).optional(),
  thread_id: uuidSchema.optional(),
  tool_call_id: idSchema.optional(),
});

/** The grant endpoint's optional body (KOBE-778): ask for a refresh the upstream made necessary. */
const grantBodySchema = z.object({ refresh: z.literal("force").optional() });

/**
 * A step-up report (KOBE-1014): the scope a 403 `insufficient_scope` challenge named (RFC 6750
 * scope-tokens, space-separated; empty when the challenge named none) and whose credential the
 * proxy used.
 */
const stepUpBodySchema = z.strictObject({
  source: z.enum(["member", "member_site"]),
  scope: z
    .string()
    .max(2048)
    .regex(/^[\x20\x21\x23-\x5b\x5d-\x7e]*$/),
});

const digest = (value: string) => createHash("sha256").update(value).digest();

export function createInternalApp(deps: InternalAppDeps): Hono {
  if (deps.internalKey.length < INTERNAL_KEY_MIN_LENGTH) {
    throw new Error(`the internal key must be at least ${INTERNAL_KEY_MIN_LENGTH} characters`);
  }
  const keyDigest = digest(`Bearer ${deps.internalKey}`);
  const decideLimiter = deps.decideLimiter ?? createRateLimiter(DECIDE_RATE);
  const progressLimiter = deps.progressLimiter ?? createRateLimiter(PROGRESS_RATE);
  const app = new Hono();
  app.use("*", honoTracing());
  app.use("*", honoMetrics());
  app.get("/healthz", (c) => c.json({ status: "ok", service: "server-internal" }));

  const mcp = new Hono();
  mcp.use(async (c, next) => {
    if (FORWARDED_HEADERS.some((h) => c.req.header(h) !== undefined)) {
      return notFound(c, "not_found", "Not found.");
    }
    if (!timingSafeEqual(digest(c.req.header("authorization") ?? ""), keyDigest)) {
      return c.json({ code: "unauthorized", message: "Internal key required." }, 401);
    }
    c.header("Cache-Control", "no-store");
    await next();
  });
  const tooLarge = (c: Context) =>
    c.json({ code: "invalid_request", message: "Body too large." }, 413);
  const callLimit = bodyLimit({ maxSize: INTERNAL_BODY_LIMIT, onError: tooLarge });
  const reportLimit = bodyLimit({ maxSize: RESULT_REPORT_BODY_LIMIT, onError: tooLarge });
  // A result report carries up to the proxy's 4 MiB response cap; everything else 1.2 MB.
  mcp.use((c, next) => (c.req.path.endsWith("/results") ? reportLimit : callLimit)(c, next));

  const principalOf = async (token: string | undefined) => {
    const result = await authenticateSandbox(deps.auth, token);
    if (!result.ok) logger.info({ code: result.code }, "mcp: sandbox token refused");
    return result;
  };
  const connectorId = (raw: string) => uuidSchema.safeParse(raw);

  // A connector's registered URL (KOBE-693): the proxy's probe and app-call routes refuse any
  // other URL, so the server's key alone never points the proxy at an arbitrary address. The
  // proxy's own key suffices (no sandbox is involved); the URL is the site registry's, not a
  // secret.
  mcp.get("/connectors/:id/endpoint", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const [row] = await deps.auth.db
      .select({
        url: connectors.url,
        protocolEra: connectors.protocolEra,
        protocolVersion: connectors.protocolVersion,
        protocolDiscover: connectors.protocolDiscover,
      })
      .from(connectors)
      .where(and(eq(connectors.id, id.data), isNull(connectors.deletedAt)));
    if (!row) return notFound(c, "connector_not_available", "Not found.");
    // KOBE-1012: the protocol its server was last seen speaking, which an MCP App's call starts
    // from (an older proxy ignores the field).
    const protocol = connectorProtocolOf(row);
    return c.json({ url: row.url, ...(protocol === undefined ? {} : { protocol }) });
  });

  // KOBE-1012: a call found the connector's stored protocol stale (and negotiated afresh); the
  // proxy asks for a re-probe. Only flags the connector, at most once per window (an unknown,
  // unpinned or recently probed connector is a no-op), so the proxy's key alone cannot make the
  // server probe more often than that.
  mcp.post("/connectors/:id/protocol-mismatch", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const requested = await requestProtocolRecheck(deps.auth.db, id.data);
    if (requested) logger.info({ connectorId: id.data }, "connector protocol re-probe requested");
    return c.json({ requested }, 202);
  });

  mcp.post("/connectors/:id/tools", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const listed = await deps.mcp.listTools(auth.principal, id.data);
    if (!listed) {
      return c.json(
        { code: "connector_not_available", message: "Not enabled for this team." },
        404,
      );
    }
    return c.json(listed);
  });

  // The caller's own API key or OAuth access token for the upstream request (KOBE-108/109). The user comes from the verified
  // sandbox token only; the proxy puts the key on the upstream request and nowhere else.
  mcp.post("/connectors/:id/grant", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    // A skill eval (KOBE-325) never runs on a member's own keys (nor a Registry reviewer's).
    if (auth.principal.evalThreadId !== undefined) {
      return notFound(c, "not_connected", "No personal keys in skill evals.");
    }
    // `{"refresh": "force"}` (KOBE-778): the upstream refused the token it was given; refresh it
    // (rate limited per grant). No body, or anything else, is a plain reveal.
    const body = grantBodySchema.safeParse(await readJson(c, {}));
    const force = body.success && body.data.refresh === "force";
    const revealed = await deps.mcp.revealCredential(auth.principal, id.data, { force });
    if (revealed.ok) {
      const credential = revealed.credential;
      return c.json(
        // `source` (KOBE-449): whose key it is, so the proxy logs which one a call used.
        credential.kind === "api_key"
          ? { kind: "api_key", api_key: credential.apiKey, source: revealed.source }
          : { kind: "oauth", access_token: credential.accessToken, source: revealed.source },
      );
    }
    if (revealed.failure === "not_available") {
      return c.json(
        { code: "connector_not_available", message: "Not enabled for this team." },
        404,
      );
    }
    if (revealed.failure === "not_connected") {
      return notFound(c, "not_connected", "No key stored.");
    }
    return c.json({ code: "unavailable", message: "Credential unavailable." }, 503);
  });

  // OAuth step-up (KOBE-1014): the upstream refused a call for a missing scope. Kept on the
  // sandbox user's own credential, so their next reconnect asks for it; never a token.
  mcp.post("/connectors/:id/step-up", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const body = stepUpBodySchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid step-up report.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    if (auth.principal.evalThreadId !== undefined) {
      return notFound(c, "not_connected", "No personal keys in skill evals.");
    }
    const wait = decideLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many calls." }, 429);
    }
    const recorded = await deps.mcp.recordStepUp(
      auth.principal,
      id.data,
      body.data.source,
      body.data.scope.trim(),
    );
    return recorded ? c.body(null, 204) : notFound(c, "not_connected", "No OAuth sign-in stored.");
  });

  mcp.post("/connectors/:id/calls", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const body = callBodySchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid call.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = decideLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many calls." }, 429);
    }
    const decision = await deps.mcp.decide(auth.principal, {
      connectorId: id.data,
      tool: body.data.tool,
      arguments: body.data.arguments,
      ...(body.data.thread_id === undefined ? {} : { threadId: body.data.thread_id }),
      ...(body.data.tool_call_id === undefined ? {} : { toolCallId: body.data.tool_call_id }),
    });
    if (decision.decision === "allow") {
      // Server-internal fields (KOBE-619) stay here.
      const { run_id: _run, tool_call_id: _call, ...answer } = decision;
      return c.json(answer);
    }
    return c.json(decision);
  });

  // KOBE-1119 (RS-1): a decision before each upstream resources/* request (RS-2's proxy asks).
  mcp.post("/connectors/:id/resources", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    const body = resourceBodySchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid resource request.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = decideLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many calls." }, 429);
    }
    return c.json(
      await deps.mcp.decideResource(auth.principal, {
        connectorId: id.data,
        op: body.data.op,
        ...(body.data.uri === undefined ? {} : { uri: body.data.uri }),
        ...(body.data.thread_id === undefined ? {} : { threadId: body.data.thread_id }),
        ...(body.data.tool_call_id === undefined ? {} : { toolCallId: body.data.tool_call_id }),
      }),
    );
  });

  // The built-in Kaiju connector (KOBE-619): listed and decided-and-executed by the server itself.
  const notAvailable = (c: Context) => notFound(c, "connector_not_available", "Not available.");
  // The built-in git connector (KOBE-762) is served the same way, on its own paths.
  const builtins: [string, Pick<KaijuMcpService, "list" | "call"> | undefined][] = [
    ["kaiju", deps.kaiju],
    ["git", deps.gitMcp],
    // The pre-rename path for one release (KOBE-826): MCP proxy pods of the release before the
    // rename, and this release's proxy until KOBE-754, still call it.
    [PRE_RENAME_SEGMENT, deps.kaiju],
  ];
  for (const [path, service] of builtins) {
    mcp.post(`/${path}/list`, async (c) => {
      if (!service) return notAvailable(c);
      const auth = await principalOf(sandboxTokenOf(c));
      if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
      const wait = decideLimiter.take(auth.principal.sandboxId);
      if (wait > 0) {
        c.header("Retry-After", String(Math.ceil(wait / 1000)));
        return c.json({ code: "rate_limited", message: "Too many calls." }, 429);
      }
      const listed = await service.list(auth.principal);
      return listed ? c.json(listed) : notAvailable(c);
    });
    mcp.post(`/${path}/calls`, async (c) => {
      if (!service) return notAvailable(c);
      const body = callBodySchema.safeParse(await readJson(c, null));
      if (!body.success) return invalidRequest(c, "Invalid call.");
      const auth = await principalOf(sandboxTokenOf(c));
      if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
      const wait = decideLimiter.take(auth.principal.sandboxId);
      if (wait > 0) {
        c.header("Retry-After", String(Math.ceil(wait / 1000)));
        return c.json({ code: "rate_limited", message: "Too many calls." }, 429);
      }
      const answer = await service.call(auth.principal, {
        tool: body.data.tool,
        arguments: body.data.arguments,
        ...(body.data.thread_id === undefined ? {} : { threadId: body.data.thread_id }),
        ...(body.data.tool_call_id === undefined ? {} : { toolCallId: body.data.tool_call_id }),
      });
      return answer.outcome === "unavailable" ? notAvailable(c) : c.json(answer);
    });
  }

  // KOBE-985: a running call's progress (shown on its tool card) or a bare check; 409
  // `run_not_active` tells the proxy to cancel the call upstream.
  mcp.post("/connectors/:id/progress", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.mcp.reportProgress) return notFound(c, "not_available", "Not relayed.");
    const body = progressReportSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid progress report.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = progressLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many reports." }, 429);
    }
    const outcome = await deps.mcp.reportProgress(auth.principal, id.data, body.data);
    if (outcome === "ticket_invalid") {
      return c.json({ code: "ticket_invalid", message: "Not a call of this sandbox." }, 403);
    }
    if (outcome === "ended") {
      return c.json({ code: "run_not_active", message: "The run has ended." }, 409);
    }
    return c.json({ status: "active" }, 202);
  });

  // KOBE-1023: Pi abandoned one call on a replica that does not hold it; fanned out by NOTIFY.
  mcp.post("/connectors/:id/cancel", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.mcp.cancelCall) return notFound(c, "not_available", "Not relayed.");
    const body = callRefSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid call reference.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = progressLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many reports." }, 429);
    }
    await deps.mcp.cancelCall(auth.principal, id.data, body.data);
    return c.body(null, 202);
  });

  // KOBE-986: a connector asks the member for input during a call (under the call's progress
  // ticket); the proxy polls a pending request until it is answered.
  const elicitationAnswer = (c: Context, answer: ProxyAnswer) => {
    if (answer.status === "ticket_invalid") {
      return c.json({ code: "ticket_invalid", message: "Not a call of this sandbox." }, 403);
    }
    if (answer.status === "ended") {
      return c.json({ code: "run_not_active", message: "The run has ended." }, 409);
    }
    return c.json(answer);
  };
  mcp.post("/connectors/:id/elicitations", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.mcp.createElicitation) return notFound(c, "not_available", "Not relayed.");
    const body = elicitationCreateSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid input request.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = progressLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many requests." }, 429);
    }
    return elicitationAnswer(
      c,
      await deps.mcp.createElicitation(auth.principal, id.data, body.data),
    );
  });
  mcp.post("/connectors/:id/elicitations/:eid", async (c) => {
    const id = connectorId(c.req.param("id"));
    const eid = uuidSchema.safeParse(c.req.param("eid"));
    if (!id.success || !eid.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.mcp.pollElicitation) return notFound(c, "not_available", "Not relayed.");
    const body = elicitationPollSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid poll.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = progressLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many requests." }, 429);
    }
    return elicitationAnswer(
      c,
      await deps.mcp.pollElicitation(
        auth.principal,
        id.data,
        eid.data,
        body.data.ticket,
        body.data.cancel === true,
      ),
    );
  });

  // KOBE-987: the connector answered an allowed call with a task: parked and polled by the server.
  mcp.post("/connectors/:id/tasks", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.mcp.reportTask) return notFound(c, "not_available", "Tasks are not parked.");
    const body = taskReportSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid task report.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const wait = progressLimiter.take(auth.principal.sandboxId);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json({ code: "rate_limited", message: "Too many reports." }, 429);
    }
    const outcome = await deps.mcp.reportTask(auth.principal, id.data, body.data);
    if (outcome === "ticket_invalid") {
      return c.json({ code: "ticket_invalid", message: "Not a call of this sandbox." }, 403);
    }
    if (outcome === "ended") {
      return c.json({ code: "run_not_active", message: "The run has ended." }, 409);
    }
    return c.json({ status: "stored" }, 201);
  });

  // MCP Apps (KOBE-438): the proxy reports a UI tool's full upstream result under the ticket the
  // allow carried. 201 `{storage}`; 403 `ticket_invalid`; 409 `run_not_active`.
  mcp.post("/connectors/:id/results", async (c) => {
    const id = connectorId(c.req.param("id"));
    if (!id.success) return notFound(c, "connector_not_available", "Not found.");
    if (!deps.appResults) return notFound(c, "not_available", "Not stored.");
    const body = resultReportSchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Invalid report.");
    const auth = await principalOf(sandboxTokenOf(c));
    if (!auth.ok) return c.json({ code: "sandbox_unauthorized", message: auth.code }, 401);
    const stored = await reportCapturedResult(deps.appResults, auth.principal, id.data, body.data);
    if (stored.ok) return c.json({ storage: stored.storage }, 201);
    if (stored.code === "ticket_invalid") {
      return c.json({ code: "ticket_invalid", message: "Not a capture of this sandbox." }, 403);
    }
    if (stored.code === "too_many_unclaimed") {
      return c.json({ code: "too_many_unclaimed", message: "Too many unclaimed results." }, 429);
    }
    return c.json({ code: "run_not_active", message: "The run has ended." }, 409);
  });

  app.route("/internal/v1/mcp", mcp);
  if (deps.git) app.route("/internal/v1/git", createInternalGitRoutes(deps.git));
  if (deps.telemetry) {
    app.route("/internal/v1/telemetry", createInternalTelemetryRoutes(deps.telemetry));
  }
  return app;
}
