import { createHash } from "node:crypto";
import { canonicalJson, idSchema, uuidSchema } from "@kaiju/protocol";
import { annotate, contentAttributes, idAttributes, withSpan } from "@kaiju/telemetry";
import { JSONRPC_ERRORS, rpcError, rpcResult, type JsonRpcId } from "./jsonrpc.js";
import { recordMcpCall } from "./mcp-metrics.js";
import {
  DEFAULT_READ_MAX_BYTES,
  MAX_RESOURCES_LISTED,
  MAX_TEMPLATES_LISTED,
  RESOURCE_URI_MESSAGES,
  megabytes,
  readContents,
  readStreamCap,
  resourceUriFault,
  templateDefinitionKey,
} from "./resources.js";
import type { ResourceDecision, ResourceOp } from "./server-client.js";
import { readStoredProtocol, watchProtocol } from "./stored-protocol.js";
import type { ResourceRequest, UpstreamResult } from "./upstream.js";
import type { McpRouteDeps } from "./mcp.js";

/**
 * Connector resources on the sandbox-facing `/v1/mcp/{connector}` (KOBE-1120, RS-2; spec
 * connector-resources §4.3): `resources/list`, `resources/templates/list` and `resources/read`,
 * each decided by the server first (`POST /internal/v1/mcp/connectors/{id}/resources`, bound to
 * the thread's active run by `Kaiju-Thread-Id` and the session token, exactly like `tools/call`).
 * Only an allow for exactly this connector, operation and canonical input `{server, uri?}` is
 * forwarded, with the credential the proxy attaches (as for tools: site key, or the member's).
 *
 * - CR-5: `ui://`, malformed and over-long URIs are refused before the server is asked; on the
 *   2026-07-28 era a URI that cannot travel as `Mcp-Name` is refused (upstream.ts).
 * - CR-6: a read passes on at most the allow's `max_bytes` (never above the chart's ceiling),
 *   checked on the decoded answer; the stream is cut past {@link readStreamCap}.
 * - CR-2: a template listing passes on only the templates the server approved.
 * - CR-7: nothing is cached. Logs carry counts, bytes and outcome only (never the URI).
 *
 * Built-in connectors (`kaiju`, `kaiju-git`) declare no resources: their requests never get here.
 */

/** What a resource request needs of the route's per-request context. */
export interface ResourceContext {
  readonly deps: McpRouteDeps;
  readonly token: string;
  readonly connectorId: string;
  readonly teamId: string;
  readonly userId: string;
  readonly sandboxId: string;
  readonly threadHeader: string | undefined;
  readonly inbound: AbortSignal;
}

export const RESOURCE_METHODS = [
  "resources/list",
  "resources/templates/list",
  "resources/read",
] as const;
export type ResourceMethod = (typeof RESOURCE_METHODS)[number];

export const isResourceMethod = (m: string): m is ResourceMethod =>
  (RESOURCE_METHODS as readonly string[]).includes(m);

const OP_OF: Readonly<Record<ResourceMethod, ResourceOp>> = {
  "resources/list": "resource_list",
  "resources/templates/list": "resource_templates",
  "resources/read": "resource_read",
};

/** The same key as `tools/call` (mcp.ts). */
const TOOL_CALL_ID_META_KEY = "kobe.dev/tool_call_id";

type Answer = [body: unknown, status?: 200 | 401 | 403 | 429 | 503];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A refusal Pi's resource tool shows the model (resources have no `isError` result). */
const refused = (id: JsonRpcId, message: string, code: number = JSONRPC_ERRORS.invalidRequest) =>
  rpcError(id, code, message);

const UPSTREAM_MESSAGES: Readonly<Record<string, string>> = {
  url_not_allowed: "The connector's address is not allowed by this Kaiju site.",
  forbidden_address: "The connector's server resolves to an address Kaiju may not reach.",
  unreachable: "The connector's server could not be reached.",
  timeout: "The connector's server did not answer in time.",
  auth_required: "The connector's server refused the credentials. Reconnect it in Kaiju settings.",
  http_error: "The connector's server answered with an error.",
  protocol_error: "The connector's server did not answer as an MCP server.",
  header_mismatch:
    "The connector's server refused the request because its MCP headers did not arrive intact. Ask an admin to check the connector.",
  missing_capability:
    "The connector's server needs an MCP client feature Kaiju does not support yet.",
  unsupported_version:
    "The connector's server does not speak an MCP protocol version Kaiju supports.",
  unsupported_result: "The connector's server answered in a way Kaiju cannot pass on.",
  not_header_safe: RESOURCE_URI_MESSAGES.not_header_safe,
};

const tooLargeMessage = (limit: number, bytes?: number) =>
  bytes === undefined
    ? `This resource is larger than Kaiju passes on (limit ${megabytes(limit)}).`
    : `This resource is larger than Kaiju passes on (${megabytes(bytes)}; limit ${megabytes(limit)}).`;

function serverFailure(id: JsonRpcId, failure: string): Answer {
  if (failure === "sandbox_unauthorized") {
    return [rpcError(id, JSONRPC_ERRORS.invalidRequest, "Unauthorized."), 401];
  }
  if (failure === "not_available") {
    return [rpcError(id, JSONRPC_ERRORS.invalidRequest, "This connector is not available."), 403];
  }
  return [
    rpcError(id, JSONRPC_ERRORS.internal, "Kaiju could not check this request; try again."),
    503,
  ];
}

interface Parsed {
  readonly op: ResourceOp;
  readonly uri?: string;
  readonly cursor?: string;
  readonly toolCallId?: string;
  readonly threadId?: string;
}

function parse(
  ctx: ResourceContext,
  method: ResourceMethod,
  params: unknown,
): Parsed | { readonly error: string; readonly code: number } {
  const p = isObject(params) ? params : {};
  const meta = isObject(p._meta) ? p._meta : {};
  const toolCallId = idSchema.safeParse(meta[TOOL_CALL_ID_META_KEY]);
  const thread = uuidSchema.safeParse(ctx.threadHeader);
  const base = {
    op: OP_OF[method],
    ...(toolCallId.success ? { toolCallId: toolCallId.data } : {}),
    ...(thread.success ? { threadId: thread.data } : {}),
  };
  if (method === "resources/read") {
    const fault = resourceUriFault(p.uri);
    if (fault !== undefined) {
      return { error: RESOURCE_URI_MESSAGES[fault], code: JSONRPC_ERRORS.invalidParams };
    }
    return { ...base, uri: p.uri as string };
  }
  if (p.cursor !== undefined) {
    if (typeof p.cursor !== "string" || p.cursor.length > 4096) {
      return { error: "The listing cursor is not valid.", code: JSONRPC_ERRORS.invalidParams };
    }
    return { ...base, cursor: p.cursor };
  }
  return base;
}

/** One `resources/*` request from Pi: decided, forwarded, bounded. */
export async function resourceMethod(
  ctx: ResourceContext,
  method: ResourceMethod,
  id: JsonRpcId,
  params: unknown,
): Promise<Answer> {
  const decideResource = ctx.deps.server.decideResource?.bind(ctx.deps.server);
  if (decideResource === undefined) {
    return [rpcError(id, JSONRPC_ERRORS.methodNotFound, `${method} is not supported.`)];
  }
  const parsed = parse(ctx, method, params);
  if ("error" in parsed) return [refused(id, parsed.error, parsed.code)];
  return withSpan(
    `mcp.${method}`,
    {
      attributes: {
        ...idAttributes({ teamId: ctx.teamId, sandboxId: ctx.sandboxId }),
        "kaiju.connector_id": ctx.connectorId,
        ...(parsed.uri === undefined
          ? {}
          : contentAttributes({ "kaiju.resource.uri": parsed.uri })),
      },
    },
    () => decideAndForward(ctx, decideResource, method, id, parsed),
  );
}

async function decideAndForward(
  ctx: ResourceContext,
  decideResource: NonNullable<McpRouteDeps["server"]["decideResource"]>,
  method: ResourceMethod,
  id: JsonRpcId,
  parsed: Parsed,
): Promise<Answer> {
  const { deps } = ctx;
  const release = deps.limiter.acquireCall(ctx.sandboxId);
  if (!release) return [rpcError(id, JSONRPC_ERRORS.internal, "Too many calls in flight."), 429];
  const started = Date.now();
  const log = (fields: Record<string, unknown>) => {
    recordMcpCall(ctx.connectorId, String(fields.outcome), started);
    annotate({}, { "kaiju.outcome": String(fields.outcome) });
    deps.log.info(
      {
        sandboxId: ctx.sandboxId,
        teamId: ctx.teamId,
        connectorId: ctx.connectorId,
        method,
        ms: Date.now() - started,
        ...fields,
      },
      "mcp resources",
    );
  };
  const signal = AbortSignal.any([AbortSignal.timeout(deps.limits.upstreamTimeoutMs), ctx.inbound]);
  try {
    const decided = await decideResource(ctx.token, {
      connectorId: ctx.connectorId,
      op: parsed.op,
      ...(parsed.uri === undefined ? {} : { uri: parsed.uri }),
      ...(parsed.threadId === undefined ? {} : { threadId: parsed.threadId }),
      ...(parsed.toolCallId === undefined ? {} : { toolCallId: parsed.toolCallId }),
    });
    if (!decided.ok) {
      log({ outcome: "refused", reason: decided.failure });
      return serverFailure(id, decided.failure);
    }
    const decision = decided.value;
    if (decision.decision === "deny") {
      log({ outcome: "denied", reason: decision.code });
      return [refused(id, `Kaiju denied this request: ${decision.message}`)];
    }
    // Defence in depth: the allow must be for exactly this connector, operation and input.
    const input = {
      server: decision.connector.name,
      ...(parsed.uri === undefined ? {} : { uri: parsed.uri }),
    };
    if (
      decision.connector.id !== ctx.connectorId ||
      decision.op !== parsed.op ||
      decision.input_sha256 !== sha256(canonicalJson(input))
    ) {
      deps.log.error({ sandboxId: ctx.sandboxId }, "mcp: server allowed a different request");
      return [refused(id, "Kaiju could not check this request, so it was not sent.")];
    }
    return await forward(ctx, method, id, parsed, decision, signal, log);
  } finally {
    release();
  }
}

type Allow = Extract<ResourceDecision, { decision: "allow" }>;

async function forward(
  ctx: ResourceContext,
  method: ResourceMethod,
  id: JsonRpcId,
  parsed: Parsed,
  decision: Allow,
  signal: AbortSignal,
  log: (fields: Record<string, unknown>) => void,
): Promise<Answer> {
  const { deps } = ctx;
  const target = { token: ctx.token, teamId: ctx.teamId, userId: ctx.userId };
  const credentials = await deps.credentials.headersFor(
    { ...target, connector: decision.connector },
    { signal },
  );
  if (!credentials.ok) {
    log({ outcome: "refused", reason: credentials.code });
    return [
      refused(
        id,
        credentials.code === "not_connected"
          ? `Connect your account for ${decision.connector.name} in Kaiju settings first.`
          : "Your connector credentials are unavailable right now. Try again.",
      ),
    ];
  }
  // CR-6: the allow's cap, never above the chart's ceiling.
  const maxBytes = Math.min(
    decision.max_bytes ?? DEFAULT_READ_MAX_BYTES,
    deps.limits.resourceReadCeilingBytes,
  );
  const request: ResourceRequest =
    method === "resources/read"
      ? { method, uri: parsed.uri as string }
      : {
          method,
          maxEntries: method === "resources/list" ? MAX_RESOURCES_LISTED : MAX_TEMPLATES_LISTED,
          ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
        };
  const stored = readStoredProtocol(decision.connector.protocol);
  const send = async (headers: Readonly<Record<string, string>>): Promise<UpstreamResult> => {
    const watch = watchProtocol(stored, () => deps.reportProtocolMismatch?.(ctx.connectorId));
    const done = await deps.upstream.resourceRequest(
      {
        url: decision.connector.url,
        kind: "resource",
        headers,
        signal,
        ...(method === "resources/read" ? { readCapBytes: readStreamCap(maxBytes) } : {}),
        ...watch.session,
      },
      request,
    );
    watch.settle(done);
    return done;
  };
  let result = await send(credentials.headers);
  // As for tools (KOBE-778): a member's OAuth token refused with 401 is refreshed once.
  if (
    !result.ok &&
    result.failure === "auth_required" &&
    result.authStatus === 401 &&
    decision.connector.auth_kind === "oauth" &&
    credentials.credential === "member"
  ) {
    const refreshed = await deps.credentials.headersFor(
      { ...target, connector: decision.connector },
      { refresh: true, signal },
    );
    if (refreshed.ok && refreshed.headers.authorization !== credentials.headers.authorization) {
      result = await send(refreshed.headers);
    }
  }
  const fields = { credential: credentials.credential, approvalId: decision.approval_id };
  if (!result.ok) {
    log({ outcome: "upstream_failed", reason: result.failure, ...fields });
    if (result.failure === "rpc_error") return [rpcError(id, result.code, result.message)];
    if (result.failure === "too_large" && method === "resources/read") {
      return [refused(id, tooLargeMessage(maxBytes))];
    }
    if (result.failure === "auth_required" && result.authStatus === 403) {
      return [
        refused(
          id,
          "The connector's server refused this request: your account does not have the permission it needs.",
        ),
      ];
    }
    return [
      refused(
        id,
        UPSTREAM_MESSAGES[result.failure] ?? "The connector's server answered with an error.",
        JSONRPC_ERRORS.internal,
      ),
    ];
  }
  if (method === "resources/read") {
    const read = readContents(result.result, maxBytes);
    if (!read.ok) {
      log({ outcome: read.reason === "too_large" ? "too_large" : "failed", ...fields });
      return [
        read.reason === "too_large"
          ? refused(id, tooLargeMessage(maxBytes, read.bytes))
          : refused(id, UPSTREAM_MESSAGES.protocol_error as string, JSONRPC_ERRORS.internal),
      ];
    }
    log({ outcome: "ok", bytes: read.bytes, parts: read.contents.length, ...fields });
    return [rpcResult(id, { contents: read.contents })];
  }
  const entries = (result.result.entries ?? []) as Record<string, unknown>[];
  const nextCursor =
    typeof result.result.nextCursor === "string" ? result.result.nextCursor : undefined;
  if (method === "resources/list") {
    log({ outcome: "ok", count: entries.length, ...fields });
    return [
      rpcResult(id, {
        resources: entries,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      }),
    ];
  }
  // CR-2: only the approved templates, matched on their pinned definition.
  const approved = new Set(
    (decision.templates ?? []).map(templateDefinitionKey).filter((k) => k !== undefined),
  );
  const passed = entries.filter((e) => {
    const key = templateDefinitionKey(e);
    return key !== undefined && approved.has(key);
  });
  log({ outcome: "ok", count: passed.length, withheld: entries.length - passed.length, ...fields });
  return [rpcResult(id, { resourceTemplates: passed })];
}
