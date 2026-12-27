import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import {
  GIT_BUILTIN_CONNECTOR_ID,
  KAIJU_BUILTIN_CONNECTOR_ID,
  canonicalJson,
  readRenamedHeader,
  toolInputSchema,
  uuidSchema,
} from "@kaiju/protocol";
import type { SessionVerifyKeys } from "@kaiju/session-token";
import { bearerToken, isExpiredSandboxToken, verifySandboxToken } from "./auth.js";
import type { Limits } from "./config.js";
import type { CredentialResolver } from "./credentials.js";
import { JSONRPC_ERRORS, parseMessage, rpcError, rpcResult, type JsonRpcId } from "./jsonrpc.js";
import { annotate, contentAttributes, idAttributes, withSpan } from "@kaiju/telemetry";
import type { Limiter } from "./limits.js";
import type { BuiltinServer, CallRef, ExposedTool, PolicyServer } from "./server-client.js";
import type { UpstreamClient, UpstreamFailure, UpstreamResult } from "./upstream.js";
import type { ProtocolMismatchReporter } from "./protocol-mismatch.js";
import { eraHintOf, readStoredProtocol, watchProtocol } from "./stored-protocol.js";
import { recordMcpCall } from "./mcp-metrics.js";
import { buildParamHeaders } from "./param-headers.js";
import { startProgressRelay, type ProgressRelay } from "./progress-relay.js";
import { CallDeadline } from "./call-deadline.js";
import { elicitationRelay } from "./elicitation-relay.js";
import { parkTask } from "./task-park.js";
import { isTaskResult } from "./tasks.js";
import { isResourceMethod, resourceMethod } from "./mcp-resources.js";

/**
 * The sandbox-facing MCP endpoint (D27): `POST /v1/mcp/{connector_id}`, MCP Streamable HTTP,
 * stateless (the `Mcp-Session-Id` it hands out is a constant; every request carries the sandbox's
 * session token), JSON answers
 * only. Pi's MCP client talks only to this endpoint; the proxy talks to the remote server.
 *
 * - `initialize`, `ping`, `tools/list` (the connector's **pinned** tools the team exposes, from the
 *   server — never the live upstream list), `tools/call`. Prompts and completions are not offered
 *   to Pi (D27): method not found. Connector prompts reach members only through the server
 *   (`/internal/v1/prompts`, KOBE-988), as their own composer text.
 * - KOBE-1120 (RS-2): `resources/list`, `resources/templates/list`, `resources/read` for a
 *   connector whose resources the server says are on (then `initialize` declares
 *   `resources: {}`), each decided by the server first (mcp-resources.ts).
 * - Every `tools/call` is decided by the server first (policy re-check, signed approval for calls
 *   that need one, audit). Only an `allow` for exactly this connector, tool and input is forwarded,
 *   and what is forwarded is `JSON.parse(canonicalJson(arguments))` — the bytes that were decided.
 * - Per-call context: `Kaiju-Thread-Id` header (the Pi process's thread; KOBE-62 sets it per
 *   session) and optional `params._meta["kobe.dev/tool_call_id"]`. Both are claims the server checks.
 */

/** Versions the proxy answers to Pi (`pi-mcp` speaks 2025-11-25), newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SERVER_INFO = { name: "kaiju-mcp-proxy", version: "1.0.0" } as const;
export const THREAD_HEADER = "kaiju-thread-id";
export const TOOL_CALL_ID_META_KEY = "kobe.dev/tool_call_id";

export interface McpRouteDeps {
  /** Public key(s) of the `kobe.mcp-proxy` audience (KOBE-513): verify only. */
  readonly sessionVerifyKeys: SessionVerifyKeys;
  readonly server: PolicyServer;
  readonly upstream: UpstreamClient;
  readonly credentials: CredentialResolver;
  readonly limiter: Limiter;
  readonly limits: Limits;
  readonly log: Logger;
  /** Asks the server for a re-probe when the stored protocol proved stale (KOBE-1012). */
  readonly reportProtocolMismatch?: ProtocolMismatchReporter;
  /** KOBE-985: the progress relay's pacing (tests shorten it); defaults in progress-relay.ts. */
  readonly progress?: { readonly minIntervalMs?: number; readonly checkEveryMs?: number };
  /**
   * KOBE-986: a call that asks the member for input may take this long in all (default
   * {@link INTERACTIVE_CALL_MS}, under Pi's own MCP timeout for connectors), and polls its
   * pending requests this often (tests shorten both).
   */
  readonly interactive?: { readonly totalMs?: number; readonly pollMs?: number };
}

/**
 * KOBE-986: the longest a call that waits for the member may take: the longest card (30 min, the
 * Site setting's maximum) plus its upstream rounds, under Pi's `mcp.json` timeout (33 min).
 */
export const INTERACTIVE_CALL_MS = 32 * 60_000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An upstream 403 (review F3): the account lacks a permission or scope the tool needs. */
const FORBIDDEN_MESSAGE =
  "The connector's server refused this call: your account does not have the permission it needs.";

/**
 * An upstream 403 `insufficient_scope` (KOBE-1014): the member's OAuth sign-in lacks a permission
 * the tool needs; reconnecting asks the service for it (the union of old and new scopes).
 */
const STEP_UP_MESSAGE =
  "The connector's server needs more permissions for this tool than your sign-in granted. Ask the person to reconnect the connector in My connectors (it asks the service for the extra permissions), then try again.";

/** The stored protocol's session hint, as an `UpstreamBase` part (KOBE-987's cancel). */
function eraOf(stored: Parameters<typeof eraHintOf>[0]) {
  const era = eraHintOf(stored);
  return era === undefined ? {} : { era };
}

/** A plain tool result the model sees (KOBE-987: a parked task). */
const textResult = (text: string) => ({ content: [{ type: "text", text }] });

/** A tool error the model sees (MCP `isError` result): the call did not run upstream. */
function toolError(id: JsonRpcId, text: string) {
  return rpcResult(id, { content: [{ type: "text", text }], isError: true });
}

const UPSTREAM_MESSAGES: Readonly<Record<UpstreamFailure, string>> = {
  url_not_allowed: "The connector's address is not allowed by this Kaiju site.",
  forbidden_address: "The connector's server resolves to an address Kaiju may not reach.",
  unreachable: "The connector's server could not be reached.",
  timeout: "The connector's server did not answer in time.",
  auth_required: "The connector's server refused the credentials. Reconnect it in Kaiju settings.",
  http_error: "The connector's server answered with an error.",
  protocol_error: "The connector's server did not answer as an MCP server.",
  too_large: "The connector's answer was too large.",
  not_offered: "This tool is not offered to agents (the connector offers it only to apps).",
  // KOBE-1011: MCP 2026-07-28 refusals, in plain words (never the upstream's own text).
  header_mismatch:
    "The connector's server refused the request because its MCP headers did not arrive intact (a gateway in front of it may strip them). Ask an admin to check the connector.",
  missing_capability:
    "The connector's server needs an MCP client feature Kaiju does not support yet.",
  unsupported_version:
    "The connector's server does not speak an MCP protocol version Kaiju supports.",
  unsupported_result:
    "The connector's server asked for more input than Kaiju can relay, or started a background task, which Kaiju does not support yet.",
  // KOBE-1120: resource reads only (mcp-resources.ts); a tool call never sees it.
  not_header_safe:
    "This connector's protocol sends the URI as a header, and this URI cannot be sent that way.",
};

/** KOBE-985: the run was stopped (or Pi gave up) while the connector's server ran the call. */
const STOPPED_MESSAGE =
  "The call was stopped before the connector's server answered; Kaiju asked it to cancel the call.";

/** KOBE-1013: the arguments that travel as Mcp-Param headers are too long for headers. */
const PARAM_HEADERS_TOO_LARGE =
  "This call was not run: an argument this tool sends as an HTTP header is too long to send. Shorten it and try again.";

function toMcpTool(tool: ExposedTool): Record<string, unknown> {
  return {
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    description: tool.description,
    inputSchema: tool.input_schema,
    ...(tool.output_schema === undefined ? {} : { outputSchema: tool.output_schema }),
    ...(tool.annotations === undefined || Object.keys(tool.annotations).length === 0
      ? {}
      : { annotations: tool.annotations }),
  };
}

const MODERN_PROTOCOL_VERSION = "2026-07-28";
const UNSUPPORTED_VERSION_CODE = -32022;

/** KOBE-1015: JSON-RPC -32022 naming the versions this endpoint speaks (never a generic failure). */
function unsupportedVersionError(id: JsonRpcId | null, requested: string) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: {
      code: UNSUPPORTED_VERSION_CODE,
      message: "Unsupported protocol version.",
      data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested },
    },
  };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * KOBE-985: connector calls in flight on this replica, by sandbox, connector, thread and Pi's
 * JSON-RPC id, so Pi's `notifications/cancelled` (its MCP client sends one when the run's Stop
 * aborts the tool) cancels the call upstream. A cancel that lands on another replica is not
 * lost: that call's progress relay hears from the server that the run ended.
 */
type InFlight = Map<string, AbortController>;

const inFlightKey = (ctx: CallContext, id: JsonRpcId): string =>
  JSON.stringify([ctx.sandboxId, ctx.connectorId, ctx.threadHeader ?? "", id]);

/** The call as the server keys it for a cancel that lands on another replica (KOBE-1023). */
const callRefOf = (ctx: CallContext, id: JsonRpcId): CallRef => ({
  request_id: id,
  ...(ctx.threadHeader === undefined || ctx.threadHeader === ""
    ? {}
    : { thread_id: ctx.threadHeader.slice(0, 64) }),
});

export function mcpRoutes(deps: McpRouteDeps): Hono {
  const app = new Hono();
  const inFlight: InFlight = new Map();

  app.on(["GET", "DELETE", "PUT", "PATCH"], "/:connectorId", (c) => {
    c.header("Allow", "POST");
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Only POST is supported."), 405);
  });

  app.post(
    "/:connectorId",
    bodyLimit({
      maxSize: deps.limits.maxRequestBytes,
      onError: (c) =>
        c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Request too large."), 413),
    }),
    async (c) => handlePost(deps, inFlight, c),
  );
  return app;
}

const SESSION_HEADER = "mcp-session-id";
const SESSION_ID = "kaiju-stateless";
/** The e2e (token rotation) greps the proxy log for this line. */
const EXPIRED_SESSION_LOG = "mcp: expired token on a live session; answered 404";

async function handlePost(deps: McpRouteDeps, inFlight: InFlight, c: Context): Promise<Response> {
  c.header("Cache-Control", "no-store");
  const token = bearerToken(c.req.header("authorization"));
  const claims = verifySandboxToken(token, deps.sessionVerifyKeys);
  if (
    token &&
    !claims &&
    c.req.header(SESSION_HEADER) &&
    isExpiredSandboxToken(token, deps.sessionVerifyKeys)
  ) {
    deps.log.info({ connectorId: c.req.param("connectorId") }, EXPIRED_SESSION_LOG);
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Session expired."), 404);
  }
  if (!token || !claims) {
    c.header("WWW-Authenticate", 'Bearer realm="kaiju-mcp-proxy"');
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Unauthorized."), 401);
  }
  if (!deps.limiter.takeRequest(claims.sub)) {
    c.header("Retry-After", "1");
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Too many requests."), 429);
  }
  const connectorId = uuidSchema.safeParse(c.req.param("connectorId"));
  if (!connectorId.success) {
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Unknown connector."), 404);
  }
  const version = c.req.header("mcp-protocol-version");
  if (
    version !== undefined &&
    !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)
  ) {
    return c.json(unsupportedVersionError(null, version), 400);
  }
  const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return c.json(rpcError(null, JSONRPC_ERRORS.invalidRequest, "Content-Type must be JSON."), 415);
  }
  const parsed = parseMessage(await c.req.text());
  if (!parsed.ok) return c.json(rpcError(null, parsed.code, parsed.message), 400);
  const message = parsed.message;
  const ctx: CallContext = {
    deps,
    token,
    connectorId: connectorId.data,
    teamId: claims.team_id,
    userId: claims.user_id,
    sandboxId: claims.sub,
    // The pre-rename `Kobe-Thread-Id` from a sandbox image built before the rename counts for one
    // release (KOBE-749; removed in KOBE-754).
    threadHeader: readRenamedHeader((name) => c.req.header(name), THREAD_HEADER),
    inbound: c.req.raw.signal,
    inFlight,
  };
  if (message.kind === "notification" && message.method === "notifications/cancelled") {
    const requestId = isObject(message.params) ? message.params.requestId : undefined;
    if (typeof requestId === "string" || typeof requestId === "number") {
      const holder = inFlight.get(inFlightKey(ctx, requestId));
      if (holder) holder.abort();
      else if (ctx.deps.server.cancelCall) {
        // KOBE-1023: another replica may hold the call; the server tells it (best effort).
        void ctx.deps.server.cancelCall(ctx.token, ctx.connectorId, callRefOf(ctx, requestId));
      }
    }
  }
  if (message.kind !== "request") return c.body(null, 202);
  switch (message.method) {
    case "initialize":
      // Stateless, but a session id lets Pi's client recover from an expired token (see auth.ts).
      c.header(SESSION_HEADER, SESSION_ID);
      return c.json(...(await initialize(ctx, message.id, message.params)));
    case "server/discover":
      // KOBE-1015: a 2026-07-28 client probes with server/discover; this endpoint speaks 2025 only.
      return c.json(unsupportedVersionError(message.id, MODERN_PROTOCOL_VERSION), 400);
    case "ping":
      return c.json(rpcResult(message.id, {}));
    case "tools/list":
      return c.json(...(await listTools(ctx, message.id)));
    case "tools/call":
      return c.json(...(await callTool(ctx, message.id, message.params)));
    default:
      // KOBE-1120: built-in connectors declare no resources.
      if (isResourceMethod(message.method) && !isKaiju(ctx)) {
        return c.json(...(await resourceMethod(ctx, message.method, message.id, message.params)));
      }
      return c.json(
        rpcError(message.id, JSONRPC_ERRORS.methodNotFound, `${message.method} is not supported.`),
      );
  }
}

interface CallContext {
  readonly deps: McpRouteDeps;
  readonly token: string;
  readonly connectorId: string;
  readonly teamId: string;
  readonly userId: string;
  readonly sandboxId: string;
  readonly threadHeader: string | undefined;
  /** The sandbox's request: aborted when Pi (or its sandbox) went away (KOBE-985). */
  readonly inbound: AbortSignal;
  readonly inFlight: InFlight;
}

type Answer = [body: unknown, status?: 200 | 401 | 403 | 429 | 503];

function serverFailure(id: JsonRpcId, failure: string): Answer {
  if (failure === "sandbox_unauthorized") {
    return [rpcError(id, JSONRPC_ERRORS.invalidRequest, "Unauthorized."), 401];
  }
  if (failure === "not_available") {
    return [rpcError(id, JSONRPC_ERRORS.invalidRequest, "This connector is not available."), 403];
  }
  return [rpcError(id, JSONRPC_ERRORS.internal, "Kaiju could not be reached; try again."), 503];
}

/**
 * The built-in Kaiju connector (KOBE-619, spec kobe-admin-mcp §3): hosted by the server, never an
 * upstream. Its tools are listed and its calls decided and executed by the server's internal
 * listener; the proxy attaches no credential and contacts nothing else.
 */
const builtinOf = (ctx: CallContext): BuiltinServer | undefined =>
  ctx.connectorId === KAIJU_BUILTIN_CONNECTOR_ID
    ? "kaiju"
    : ctx.connectorId === GIT_BUILTIN_CONNECTOR_ID
      ? "git"
      : undefined;
/** The built-in git connector (KOBE-762) is hosted by the server the same way. */
const isKaiju = (ctx: CallContext) => builtinOf(ctx) !== undefined;

const listFor = (ctx: CallContext) => {
  const builtin = builtinOf(ctx);
  return builtin !== undefined
    ? ctx.deps.server.kaijuList(ctx.token, builtin)
    : ctx.deps.server.listTools(ctx.token, ctx.connectorId);
};

async function initialize(ctx: CallContext, id: JsonRpcId, params: unknown): Promise<Answer> {
  const requested = isObject(params) ? params.protocolVersion : undefined;
  const version =
    typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : SUPPORTED_PROTOCOL_VERSIONS[0];
  // Only connectors the team enabled exist for this sandbox.
  const listed = await listFor(ctx);
  if (!listed.ok) return serverFailure(id, listed.failure);
  // KOBE-1120 (CR-4): resources only when the server says they are on for this connector here
  // (no `subscribe`, no `listChanged`: CR-10); never for a built-in connector.
  const resources = listed.value.resources === true && !isKaiju(ctx);
  return [
    rpcResult(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false }, ...(resources ? { resources: {} } : {}) },
      serverInfo: SERVER_INFO,
    }),
  ];
}

async function listTools(ctx: CallContext, id: JsonRpcId): Promise<Answer> {
  const listed = await listFor(ctx);
  if (!listed.ok) return serverFailure(id, listed.failure);
  return [rpcResult(id, { tools: listed.value.tools.map(toMcpTool) })];
}

async function callTool(ctx: CallContext, id: JsonRpcId, params: unknown): Promise<Answer> {
  if (!isObject(params) || typeof params.name !== "string" || params.name.length > 128) {
    return [rpcError(id, JSONRPC_ERRORS.invalidParams, "tools/call needs a tool name.")];
  }
  // Protocol order (approval.ts): strict parse (done), `toolInputSchema`, then the re-check.
  const rawArgs = toolInputSchema.safeParse(params.arguments ?? {});
  if (!rawArgs.success) {
    return [
      rpcError(id, JSONRPC_ERRORS.invalidParams, "Tool arguments must be a safe JSON object."),
    ];
  }
  let canonical: string;
  try {
    canonical = canonicalJson(rawArgs.data);
  } catch {
    return [rpcError(id, JSONRPC_ERRORS.invalidParams, "Tool arguments are not valid JSON data.")];
  }
  // What is decided is what is forwarded: the canonical form, parsed once.
  const args = JSON.parse(canonical) as Record<string, unknown>;
  const meta = isObject(params._meta) ? params._meta : {};
  const toolCallId = meta[TOOL_CALL_ID_META_KEY];
  const thread = uuidSchema.safeParse(ctx.threadHeader);
  const threadId = thread.success ? thread.data : undefined;

  // The tool's name is the sandbox's (model-chosen) text until the server resolves it to a pinned
  // tool: the span says `unknown` until then (KOBE-274). The thread header is the sandbox's too,
  // so it stays off the span.
  return withSpan(
    "mcp.tools/call",
    {
      attributes: {
        ...idAttributes({ teamId: ctx.teamId, sandboxId: ctx.sandboxId }),
        "kaiju.connector_id": ctx.connectorId,
        "kaiju.tool.name": "unknown",
        ...contentAttributes({ "kaiju.tool.input": canonical }),
      },
    },
    () =>
      isKaiju(ctx)
        ? callKaiju(ctx, id, params.name as string, args, toolCallId, threadId)
        : decideAndForward(ctx, id, params.name as string, args, canonical, toolCallId, threadId),
  );
}

async function callKaiju(
  ctx: CallContext,
  id: JsonRpcId,
  toolName: string,
  args: Record<string, unknown>,
  toolCallId: unknown,
  threadId: string | undefined,
): Promise<Answer> {
  const { deps } = ctx;
  const release = deps.limiter.acquireCall(ctx.sandboxId);
  if (!release) return [rpcError(id, JSONRPC_ERRORS.internal, "Too many calls in flight."), 429];
  const started = Date.now();
  try {
    const answered = await deps.server.kaijuCall(
      ctx.token,
      {
        tool: toolName,
        arguments: args,
        ...(threadId === undefined ? {} : { threadId }),
        ...(typeof toolCallId === "string" && toolCallId.length <= 128 ? { toolCallId } : {}),
      },
      builtinOf(ctx) ?? "kaiju",
    );
    const log = (outcome: string, reason?: string) => {
      recordMcpCall(ctx.connectorId, outcome, started);
      deps.log.info(
        {
          sandboxId: ctx.sandboxId,
          teamId: ctx.teamId,
          connectorId: ctx.connectorId,
          tool: toolName,
          ms: Date.now() - started,
          outcome,
          ...(reason === undefined ? {} : { reason }),
        },
        "mcp tools/call",
      );
    };
    if (!answered.ok) {
      log("refused", answered.failure);
      if (answered.failure === "unavailable") {
        return [toolError(id, "Kaiju could not check this call, so it was not run. Try again.")];
      }
      return serverFailure(id, answered.failure);
    }
    const answer = answered.value;
    if (answer.outcome === "result") {
      log("ok");
      return [rpcResult(id, answer.result)];
    }
    log(answer.outcome, answer.code);
    return [
      toolError(
        id,
        answer.outcome === "denied"
          ? `Kaiju denied this call: ${answer.message}`
          : `${answer.message} (${answer.code})`,
      ),
    ];
  } finally {
    release();
  }
}

async function decideAndForward(
  ctx: CallContext,
  id: JsonRpcId,
  toolName: string,
  args: Record<string, unknown>,
  canonical: string,
  toolCallId: unknown,
  threadId: string | undefined,
): Promise<Answer> {
  const { deps } = ctx;
  const params = { name: toolName };
  const release = deps.limiter.acquireCall(ctx.sandboxId);
  if (!release) return [rpcError(id, JSONRPC_ERRORS.internal, "Too many calls in flight."), 429];
  const started = Date.now();
  const log = (fields: Record<string, unknown>) => {
    recordMcpCall(ctx.connectorId, String(fields.outcome), started);
    annotate(
      {},
      { "kaiju.outcome": String(fields.outcome), "kaiju.duration_ms": Date.now() - started },
    );
    deps.log.info(
      {
        sandboxId: ctx.sandboxId,
        teamId: ctx.teamId,
        connectorId: ctx.connectorId,
        tool: params.name,
        ms: Date.now() - started,
        ...fields,
      },
      "mcp tools/call",
    );
  };
  // ONE deadline for the whole call (review F1): it starts before the server's decision and
  // covers the grant fetch, a forced refresh and the upstream call with its retry, so the call
  // ends under Pi's 60 s MCP request timeout (KAIJU_MCP_UPSTREAM_TIMEOUT_MS, 55 s by default).
  // KOBE-985: Stop also ends it: Pi's notifications/cancelled, Pi gone, or the server saying the
  // run ended. The upstream is then told (upstream-session.ts), per era.
  const stop = new AbortController();
  const key = inFlightKey(ctx, id);
  const registered = !ctx.inFlight.has(key);
  if (registered) ctx.inFlight.set(key, stop);
  // KOBE-986: the round's clock pauses while the member is asked for input (call-deadline.ts).
  const deadline = new CallDeadline(
    deps.limits.upstreamTimeoutMs,
    deps.interactive?.totalMs ?? INTERACTIVE_CALL_MS,
  );
  const signal = AbortSignal.any([deadline.signal, stop.signal, ctx.inbound]);
  let relay: ProgressRelay | undefined;
  try {
    const decided = await deps.server.decide(ctx.token, {
      connectorId: ctx.connectorId,
      tool: params.name,
      arguments: args,
      ...(threadId === undefined ? {} : { threadId }),
      ...(typeof toolCallId === "string" && toolCallId.length <= 128 ? { toolCallId } : {}),
    });
    if (!decided.ok) {
      log({ outcome: "refused", reason: decided.failure });
      if (decided.failure === "unavailable") {
        return [toolError(id, "Kaiju could not check this call, so it was not run. Try again.")];
      }
      return serverFailure(id, decided.failure);
    }
    const decision = decided.value;
    if (decision.decision === "deny") {
      log({ outcome: "denied", reason: decision.code, approvalFailure: decision.approval_failure });
      return [toolError(id, `Kaiju denied this call: ${decision.message}`)];
    }
    // Defence in depth: the allow must be for exactly this connector, tool and input.
    if (
      decision.connector.id !== ctx.connectorId ||
      decision.tool.name !== params.name ||
      decision.input_sha256 !== sha256(canonical)
    ) {
      deps.log.error({ sandboxId: ctx.sandboxId }, "mcp: server allowed a different call; refused");
      return [toolError(id, "Kaiju could not check this call, so it was not run.")];
    }
    // The server's own record of the tool: now the name is metadata, not model text.
    annotate({}, { "kaiju.tool.name": decision.tool.name });
    // Mcp-Param-* headers (KOBE-1013): the pinned declarations the server named, with values
    // from the canonical arguments the digest above covers (the session sends them only to a
    // modern-era server).
    const built = buildParamHeaders(decision.tool.param_headers ?? [], args);
    if (!built.ok) {
      log({
        outcome: "refused",
        reason: "param_headers_too_large",
        approvalId: decision.approval_id,
      });
      return [
        toolError(
          id,
          decision.approval_id === undefined
            ? PARAM_HEADERS_TOO_LARGE
            : `${PARAM_HEADERS_TOO_LARGE} The approval for it has been used: ask for approval again.`,
        ),
      ];
    }
    const paramHeaders =
      Object.keys(built.headers).length === 0 ? {} : { paramHeaders: built.headers };
    const credentials = await deps.credentials.headersFor(
      {
        token: ctx.token,
        teamId: ctx.teamId,
        userId: ctx.userId,
        connector: decision.connector,
      },
      { signal },
    );
    if (!credentials.ok) {
      log({ outcome: "refused", reason: credentials.code, approvalId: decision.approval_id });
      const why =
        credentials.code === "not_connected"
          ? `Connect your account for ${decision.connector.name} in Kaiju settings first.`
          : "Your connector credentials are unavailable right now. Try again.";
      // The server consumed the approval when it allowed the call (review L3: credentials are
      // resolved here, after the decision). Say so, so the model asks again instead of retrying.
      return [
        toolError(
          id,
          decision.approval_id === undefined
            ? why
            : `${why} The call did not run, and the approval for it has been used: ask for approval again.`,
        ),
      ];
    }
    // The session starts from the protocol the server stored for the connector (KOBE-1012); a
    // stale one is renegotiated by the session and reported for a re-probe.
    const stored = readStoredProtocol(decision.connector.protocol);
    relay = progressRelayFor(ctx, id, decision.progress?.ticket, () => stop.abort());
    // KOBE-986 (EL-2): the connector may ask the member for input; the requests go to the server
    // under the progress ticket, never to the sandbox.
    const onInput =
      decision.elicitation?.enabled === true && decision.progress !== undefined
        ? elicitationRelay({
            server: deps.server,
            token: ctx.token,
            connectorId: ctx.connectorId,
            ticket: decision.progress.ticket,
            deadline,
            stopped: AbortSignal.any([stop.signal, ctx.inbound]),
            upstreamTimeoutMs: deps.limits.upstreamTimeoutMs,
            ...(deps.interactive?.pollMs === undefined ? {} : { pollMs: deps.interactive.pollMs }),
            log: deps.log,
            onEnded: () => stop.abort(),
          })
        : undefined;
    // KOBE-987: the call may come back as a task only when the server can park it (its allow
    // says so and carries the ticket the task is reported under).
    const taskTicket =
      decision.tasks === true && deps.server.reportTask !== undefined
        ? decision.progress?.ticket
        : undefined;
    const callWith = async (headers: Readonly<Record<string, string>>): Promise<UpstreamResult> => {
      const watch = watchProtocol(stored, () => deps.reportProtocolMismatch?.(ctx.connectorId));
      const done = await deps.upstream.callTool({
        url: decision.connector.url,
        headers,
        tool: decision.tool.name,
        arguments: args,
        // An allow from a server older than KOBE-435 did not check MCP Apps visibility: the proxy
        // checks the upstream's own tools/list in the same session (review M3).
        ...(decision.tool.model_visible === true ? {} : { checkModelVisible: true }),
        ...paramHeaders,
        signal,
        ...(relay === undefined ? {} : { onProgress: (p) => relay?.push(p) }),
        ...(onInput === undefined ? {} : { onInput }),
        ...(taskTicket === undefined ? {} : { declareTasks: true }),
        ...watch.session,
      });
      watch.settle(done);
      return done;
    };
    let usedHeaders = credentials.headers;
    let result = await callWith(credentials.headers);
    // Reactive refresh (KOBE-778, P2-28): the upstream refused a member's OAuth token (revoked
    // early, or issued without a real expiry). A 401 means the call did not run, so ask the
    // server once for a refreshed token and, if it is a different one, retry once. A 403 is
    // insufficient permission (scope), which a refresh does not fix: never refreshed (review F3).
    if (
      !result.ok &&
      result.failure === "auth_required" &&
      result.authStatus === 401 &&
      decision.connector.auth_kind === "oauth" &&
      credentials.credential === "member"
    ) {
      const refreshed = await deps.credentials.headersFor(
        {
          token: ctx.token,
          teamId: ctx.teamId,
          userId: ctx.userId,
          connector: decision.connector,
        },
        { refresh: true, signal },
      );
      if (refreshed.ok && refreshed.headers.authorization !== credentials.headers.authorization) {
        usedHeaders = refreshed.headers;
        result = await callWith(refreshed.headers);
      }
    }
    if (result.ok && taskTicket !== undefined && isTaskResult(result.result)) {
      const taskHeaders = usedHeaders;
      const parked = await parkTask({
        server: deps.server,
        token: ctx.token,
        connectorId: ctx.connectorId,
        ticket: taskTicket,
        result: result.result,
        log: deps.log,
        cancel: async (taskId) => {
          await deps.upstream.taskRequest(
            {
              url: decision.connector.url,
              headers: taskHeaders,
              signal: AbortSignal.timeout(deps.limits.upstreamTimeoutMs),
              ...eraOf(stored),
            },
            { method: "tasks/cancel", taskId },
          );
        },
      });
      log({
        outcome: parked.ok ? "task" : "task_refused",
        ...(parked.ok ? { taskStatus: parked.taskStatus } : { reason: parked.reason }),
        credential: credentials.credential,
        approvalId: decision.approval_id,
      });
      return [parked.ok ? rpcResult(id, textResult(parked.text)) : toolError(id, parked.text)];
    }
    if (result.ok) {
      annotate({}, contentAttributes({ "kaiju.tool.output": JSON.stringify(result.result) }));
      // MCP Apps (KOBE-438, spec T11): the full result comes from here, never the sandbox, and is
      // stored before Pi sees it, so the run's tool.result can claim it.
      const reported =
        decision.app_capture === undefined
          ? undefined
          : await deps.server.reportResult(
              ctx.token,
              ctx.connectorId,
              decision.app_capture.ticket,
              args,
              result.result,
            );
      log({
        outcome: "ok",
        credential: credentials.credential,
        approvalId: decision.approval_id,
        reason: decision.reason,
        ...(reported === undefined ? {} : { appResultStored: reported }),
      });
      return [rpcResult(id, result.result)];
    }
    if (stop.signal.aborted || ctx.inbound.aborted) {
      log({ outcome: "cancelled", reason: result.failure, credential: credentials.credential });
      return [toolError(id, STOPPED_MESSAGE)];
    }
    log({ outcome: "upstream_failed", reason: result.failure, credential: credentials.credential });
    if (result.failure === "rpc_error") return [rpcError(id, result.code, result.message)];
    if (result.failure === "auth_required" && result.authStatus === 403) {
      const source = credentials.credential;
      if (
        result.stepUpScope !== undefined &&
        decision.connector.auth_kind === "oauth" &&
        (source === "member" || source === "member_site")
      ) {
        await deps.server.reportStepUp?.(ctx.token, ctx.connectorId, source, result.stepUpScope);
        return [toolError(id, STEP_UP_MESSAGE)];
      }
      return [toolError(id, FORBIDDEN_MESSAGE)];
    }
    return [toolError(id, UPSTREAM_MESSAGES[result.failure])];
  } finally {
    deadline.dispose();
    relay?.stop();
    if (registered) ctx.inFlight.delete(key);
    release();
  }
}

/** KOBE-985: the call's progress relay, when the server's allow carried a progress ticket. */
function progressRelayFor(
  ctx: CallContext,
  id: JsonRpcId,
  ticket: string | undefined,
  onEnded: () => void,
): ProgressRelay | undefined {
  const report = ctx.deps.server.reportProgress?.bind(ctx.deps.server);
  if (ticket === undefined || report === undefined) return undefined;
  return startProgressRelay({
    report: (update) => report(ctx.token, ctx.connectorId, ticket, update, callRefOf(ctx, id)),
    onEnded,
    ...ctx.deps.progress,
  });
}
