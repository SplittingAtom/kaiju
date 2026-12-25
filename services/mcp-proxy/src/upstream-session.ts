import {
  Client,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type PriorDiscovery,
  type StandardSchemaV1,
} from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID } from "@modelcontextprotocol/client/ext/skills";
import { SpanKind, SpanStatusCode, withSpan } from "@kaiju/telemetry";
import { fetch as undiciFetch, type Dispatcher } from "undici";
import type { AddressChecker } from "./address-policy.js";
import { checkUpstreamUrl } from "./upstream-connect.js";
import type { LegacyVerdicts } from "./upstream-era.js";
import { newLeg, upstreamFetch, type Leg, type SessionState } from "./upstream-fetch.js";
import type {
  UpstreamBase,
  UpstreamEraHint,
  UpstreamFailure,
  UpstreamOptions,
  UpstreamResult,
} from "./upstream-types.js";
import { isObject, UpstreamError } from "./upstream-wire.js";
import { TASKS_EXTENSION_ID } from "./tasks.js";

export const CLIENT_INFO = { name: "kaiju-mcp-proxy", version: "1.0.0" } as const;
/** The modern (2026-07-28) revision the proxy speaks, probed first (KOBE-1011, D-1). */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** Legacy (2025-era) upstream protocol versions the proxy speaks (newest first). */
export const UPSTREAM_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
/**
 * The SDK's own per-request timeout, set out of the way: every session is bounded by the
 * caller's `signal` (the proxy's upstream timeout), which is what decides `timeout`.
 */
const SDK_TIMEOUT_MS = 10 * 60_000;

/**
 * Client capabilities of a session: the skills extension for a skills session (KOBE-1016), the
 * Tasks extension where tasks were asked for (KOBE-987); each with no settings.
 */
function capabilitiesOf(call: UpstreamBase): {
  extensions?: Record<string, Record<string, never>>;
} {
  const extensions: Record<string, Record<string, never>> = {
    ...(call.declareSkills === true ? { [SKILLS_EXTENSION_ID]: {} } : {}),
    ...(call.declareTasks === true ? { [TASKS_EXTENSION_ID]: {} } : {}),
  };
  return Object.keys(extensions).length === 0 ? {} : { extensions };
}

/** One upstream client's connection state, shared by its sessions. */
export interface UpstreamTransport {
  /** The client's options (policy and response cap are read from them per request). */
  readonly options: UpstreamOptions;
  readonly addresses: AddressChecker;
  readonly dispatcher: Dispatcher;
  /** Best-effort session DELETEs in flight at once; beyond it they are skipped. */
  readonly maxPendingDeletes: number;
  /** Session DELETEs still in flight. */
  pendingDeletes: number;
  /** Upstream URLs this pod found speaking only the legacy era. */
  readonly legacy: LegacyVerdicts;
}

/**
 * One JSON-RPC request in a session: its `result` object, or the failure. `headers`: extra HTTP
 * headers for this request (`Mcp-Param-*`, KOBE-1013), sent only when the session is modern.
 */
export type Next = (
  method: string,
  params: Record<string, unknown>,
  headers?: Readonly<Record<string, string>>,
  options?: NextOptions,
) => Promise<UpstreamResult>;

export interface NextOptions {
  /** KOBE-985: send a `progressToken` and hand each `notifications/progress` params here. */
  readonly onProgress?: (progress: Readonly<Record<string, unknown>>) => void;
  /**
   * KOBE-986: on a modern-era session, declare elicitation for this request only (its `_meta`
   * client capabilities) and return an `input_required` answer as a result instead of refusing it.
   * Ignored on a legacy-era session.
   */
  readonly inputRequired?: boolean;
}

/** The `_meta` key of a modern request's client capabilities (2026-07-28). */
export const CLIENT_CAPABILITIES_META_KEY = "io.modelcontextprotocol/clientCapabilities";
/** KOBE-986: elicitation, form and URL modes (EL-5), declared on a tools/call that may ask. */
export const ELICITATION_CAPABILITY = { elicitation: { form: {}, url: {} } } as const;

/** The reason a legacy-era `notifications/cancelled` gives (KOBE-985). */
export const CANCEL_REASON = "The Kaiju call was stopped.";

/** Results are taken as the upstream sent them (any JSON object); callers check what they use. */
const ANY_RESULT: StandardSchemaV1<unknown, Record<string, unknown>> = {
  "~standard": {
    version: 1,
    vendor: "kaiju",
    validate: (value) =>
      isObject(value) ? { value } : { issues: [{ message: "The result is not an object." }] },
  },
};

const RPC_FAILURES: Readonly<Record<number, UpstreamFailure>> = {
  [-32020]: "header_mismatch",
  [-32021]: "missing_capability",
  [-32022]: "unsupported_version",
};

function fromRpc(code: unknown, message: unknown): UpstreamResult {
  const safeCode = typeof code === "number" && Number.isSafeInteger(code) ? code : -32603;
  const named = RPC_FAILURES[safeCode];
  if (named) return { ok: false, failure: named };
  return {
    ok: false,
    failure: "rpc_error",
    code: safeCode,
    message: typeof message === "string" ? message.slice(0, 1000) : "Upstream error.",
  };
}

/** The JSON-RPC error in an HTTP error body (a 400 answered to a 2025-era request), if any. */
function rpcErrorIn(text: unknown): { code: unknown; message: unknown } | undefined {
  if (typeof text !== "string" || text === "") return undefined;
  try {
    const body = JSON.parse(text) as unknown;
    const error = isObject(body) ? body.error : undefined;
    return isObject(error) && typeof error.code === "number"
      ? { code: error.code, message: error.message }
      : undefined;
  } catch {
    return undefined;
  }
}

function upstreamErrorIn(err: unknown): UpstreamError | undefined {
  for (let e = err, depth = 0; e !== undefined && e !== null && depth < 5; depth += 1) {
    if (e instanceof UpstreamError) return e;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Maps what the SDK threw (and what the exchanges recorded) to the proxy's failure kinds. */
export function failureOf(err: unknown, leg: Leg, signal: AbortSignal): UpstreamResult {
  if (leg.authStatus !== undefined) {
    return {
      ok: false,
      failure: "auth_required",
      authStatus: leg.authStatus,
      ...(leg.stepUpScope === undefined ? {} : { stepUpScope: leg.stepUpScope }),
    };
  }
  if (leg.failure !== undefined) return { ok: false, failure: leg.failure };
  const known = upstreamErrorIn(err);
  if (known) return { ok: false, failure: known.failure };
  if (signal.aborted) return { ok: false, failure: "timeout" };
  if (err instanceof ProtocolError) return fromRpc(err.code, err.message);
  if (err instanceof SdkHttpError) {
    const rpc = rpcErrorIn(err.data?.text);
    return rpc ? fromRpc(rpc.code, rpc.message) : { ok: false, failure: "http_error" };
  }
  if (err instanceof SdkError) {
    switch (err.code) {
      case SdkErrorCode.UnsupportedResultType:
      case SdkErrorCode.InputRequiredRoundsExceeded:
        return { ok: false, failure: "unsupported_result" };
      case SdkErrorCode.RequestTimeout:
        return { ok: false, failure: "timeout" };
      case SdkErrorCode.EraNegotiationFailed: {
        const cause = (err as { cause?: unknown }).cause;
        if (cause instanceof SdkHttpError) return failureOf(cause, leg, signal);
        return cause instanceof Error && !(cause instanceof SyntaxError)
          ? { ok: false, failure: "unreachable" }
          : { ok: false, failure: "protocol_error" };
      }
      case SdkErrorCode.SendFailed:
        return { ok: false, failure: "unreachable" };
      default:
        return { ok: false, failure: "protocol_error" };
    }
  }
  if (err instanceof TypeError) return { ok: false, failure: "unreachable" };
  return { ok: false, failure: "protocol_error" };
}

/**
 * Whether the upstream answered the request itself (a JSON-RPC error, or a result the proxy
 * cannot take): returned to the caller like a result, as before. Anything else (no answer, a
 * refused credential, an HTTP error, an answer over the cap) ends the session.
 */
function answeredByUpstream(err: unknown, leg: Leg): boolean {
  if (leg.authStatus !== undefined || leg.failure !== undefined) return false;
  if (err instanceof ProtocolError) return true;
  if (err instanceof SdkHttpError) return rpcErrorIn(err.data?.text) !== undefined;
  return (
    err instanceof SdkError &&
    (err.code === SdkErrorCode.InvalidResult ||
      err.code === SdkErrorCode.UnsupportedResultType ||
      err.code === SdkErrorCode.InputRequiredRoundsExceeded)
  );
}

/**
 * One upstream session as a client span `mcp.upstream` (KOBE-527/528), so a trace separates the
 * upstream's time from Kaiju's. Low-cardinality attributes only: the path's kind, the MCP method,
 * the outcome (`ok` or the failure kind), an error flag and the request count; never the
 * connector, its URL, the tool or any content. The best-effort session DELETE is not in it.
 */
export function inSession(
  t: UpstreamTransport,
  call: UpstreamBase,
  method:
    | "tools/call"
    | "tools/list"
    | "resources/read"
    | "resources/list"
    | "resources/templates/list"
    | "tasks/get"
    | "tasks/cancel"
    | "prompts/list"
    | "prompts/get"
    | "completion/complete",
  run: (next: Next) => Promise<UpstreamResult>,
): Promise<UpstreamResult> {
  const kind = call.kind ?? (method === "tools/call" ? "mcp" : "probe");
  return withSpan(
    "mcp.upstream",
    {
      kind: SpanKind.CLIENT,
      attributes: { "kaiju.upstream.kind": kind, "kaiju.upstream.method": method },
    },
    async (span) => {
      const counted = { requests: 0 };
      const result = await sessionResult(t, call, run, counted);
      span.setAttributes({
        "kaiju.upstream.outcome": result.ok ? "ok" : result.failure,
        "kaiju.upstream.error": !result.ok,
        "kaiju.upstream.requests": counted.requests,
      });
      if (!result.ok) span.setStatus({ code: SpanStatusCode.ERROR });
      return result;
    },
  );
}

/**
 * Failures of a session started from a stale era hint, after which it negotiates afresh once
 * (not an HTTP error without a JSON-RPC body, e.g. a transient 5xx: review M2).
 */
const STALE_ERA: ReadonlySet<UpstreamFailure | "rpc_error"> = new Set([
  "unsupported_version",
  "header_mismatch",
  "protocol_error",
  "rpc_error",
]);

async function sessionResult(
  t: UpstreamTransport,
  call: UpstreamBase,
  run: (next: Next) => Promise<UpstreamResult>,
  counted: { requests: number },
): Promise<UpstreamResult> {
  const url = checkUpstreamUrl(call.url, t.options.policy, t.addresses);
  if (!url) return { ok: false, failure: "url_not_allowed" };
  const hint: UpstreamEraHint | undefined =
    call.era ?? (call.fresh !== true && t.legacy.has(url.href) ? { kind: "legacy" } : undefined);
  const first = await attempt(t, url, call, run, counted, hint);
  if (hint === undefined || !first.staleHint) return first.result;
  t.legacy.forget(url.href);
  return (await attempt(t, url, call, run, counted, undefined)).result;
}

/**
 * One SDK client session: negotiate (modern `server/discover` first, legacy `initialize` when the
 * upstream gives no modern evidence; or straight from the hint), run, end. `staleHint`: a
 * hinted session failed in a way a changed era explains and before any tool could have run
 * (connect failed, or the call was refused with -32022), so a fresh negotiation may help.
 */
async function attempt(
  t: UpstreamTransport,
  url: URL,
  call: UpstreamBase,
  run: (next: Next) => Promise<UpstreamResult>,
  counted: { requests: number },
  hint: UpstreamEraHint | undefined,
): Promise<{ result: UpstreamResult; staleHint: boolean }> {
  const state: SessionState = { requests: 0, leg: newLeg() };
  const capabilities = capabilitiesOf(call);
  const client = new Client(CLIENT_INFO, {
    // KOBE-1016: the skills extension only where the server's internal routes asked for skills;
    // KOBE-987: the Tasks extension only where the call may be parked.
    capabilities,
    versionNegotiation: { mode: "auto" },
    supportedProtocolVersions: [MODERN_PROTOCOL_VERSION, ...UPSTREAM_PROTOCOL_VERSIONS],
    // Nothing is fulfilled for the upstream: an input_required answer is refused (KOBE-1011).
    inputRequired: { autoFulfill: false },
    logger: {},
  });
  client.onerror = () => undefined;
  // KOBE-987: a `task` answer to tools/call passes through (the explicit-schema request path);
  // without the declaration the SDK refuses it (`unsupported_result`).
  if (call.declareTasks === true) client.acceptResultType("tools/call", "task");
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: upstreamFetch(
      { dispatcher: t.dispatcher, maxResponseBytes: t.options.maxResponseBytes },
      url,
      call,
      state,
    ),
  });
  // Each phase ends at the deadline or as soon as its exchange found a failure.
  const options = (leg: Leg) => ({
    signal: AbortSignal.any([call.signal, leg.abort.signal]),
    timeout: SDK_TIMEOUT_MS,
  });
  let connected = false;
  try {
    await client.connect(transport, {
      ...options(state.leg),
      ...(hint === undefined ? {} : { prior: hint as PriorDiscovery }),
    });
    connected = true;
    reportEra(t, url, call, client, hint);
    // Mcp-Param-* headers exist only in the 2026-07-28 era (a 2025-era server never sees them).
    const modern = client.getProtocolEra() === "modern";
    const next: Next = async (method, params, headers, nextOptions) => {
      const leg = newLeg();
      state.leg = leg;
      const extra = modern && headers !== undefined ? { headers } : {};
      const onProgress = nextOptions?.onProgress;
      // KOBE-986: only this request declares elicitation, and only to a modern-era server (a
      // 2025-era server would get it in `initialize` and ask over SSE, which Kaiju does not do).
      const asks = modern && nextOptions?.inputRequired === true;
      const sent = asks
        ? {
            ...params,
            _meta: {
              ...(isObject(params._meta) ? params._meta : {}),
              [CLIENT_CAPABILITIES_META_KEY]: { ...capabilities, ...ELICITATION_CAPABILITY },
            },
          }
        : params;
      try {
        const result = await client.request({ method, params: sent }, ANY_RESULT, {
          ...options(leg),
          ...extra,
          ...(asks ? { allowInputRequired: true } : {}),
          // KOBE-985: the SDK sends `_meta.progressToken` and routes the upstream's progress
          // notifications (on this request's SSE stream, both eras) here.
          ...(onProgress === undefined
            ? {}
            : { onprogress: (p: Record<string, unknown>) => onProgress(p) }),
        });
        return { ok: true, result };
      } catch (err) {
        // KOBE-985: stopped or timed out while the upstream still ran it. The modern era has
        // nothing to send (the aborted HTTP request is the cancellation); a legacy session tells
        // the upstream with `notifications/cancelled`, sent before its DELETE (endSession).
        if (call.signal.aborted && !modern && leg.sent?.method === method) {
          state.cancelled ??= leg.sent.id;
        }
        const failed = failureOf(err, leg, call.signal);
        if (failed.ok || failed.failure === "rpc_error" || answeredByUpstream(err, leg)) {
          return failed;
        }
        throw new UpstreamError(failed.failure, failed.authStatus, failed.stepUpScope);
      }
    };
    const result = await run(next);
    const staleHint = hint !== undefined && !result.ok && result.failure === "unsupported_version";
    return { result, staleHint };
  } catch (err) {
    const result: UpstreamResult =
      err instanceof UpstreamError
        ? err.authStatus === undefined
          ? { ok: false, failure: err.failure }
          : {
              ok: false,
              failure: err.failure,
              authStatus: err.authStatus,
              ...(err.stepUpScope === undefined ? {} : { stepUpScope: err.stepUpScope }),
            }
        : failureOf(err, state.leg, call.signal);
    const staleHint =
      hint !== undefined && !connected && !result.ok && STALE_ERA.has(result.failure);
    return { result, staleHint };
  } finally {
    counted.requests += state.requests;
    const sessionId = transport.sessionId;
    const version = client.getNegotiatedProtocolVersion();
    await client.close().catch(() => undefined);
    endSession(t, url, call, sessionId, version, state.cancelled);
  }
}

function reportEra(
  t: UpstreamTransport,
  url: URL,
  call: UpstreamBase,
  client: Client,
  hint: UpstreamEraHint | undefined,
): void {
  const version = client.getNegotiatedProtocolVersion() ?? "";
  if (client.getProtocolEra() === "modern") {
    t.legacy.forget(url.href);
    const discover = client.getDiscoverResult() as Record<string, unknown> | undefined;
    call.onEra?.({ kind: "modern", version, discover: discover ?? {} });
    return;
  }
  // Only a verdict this session reached itself is remembered, not one it was handed.
  if (hint === undefined) t.legacy.remember(url.href);
  call.onEra?.({ kind: "legacy", version });
}

// Session ends (legacy era only: modern sessions have none) are best effort and fire after the
// call's slot is released: bounded separately so a slow upstream cannot pile them up (review L5).
// A cancelled legacy call (KOBE-985) first gets `notifications/cancelled` in its session, then
// the DELETE, in that order.
function endSession(
  t: UpstreamTransport,
  url: URL,
  call: UpstreamBase,
  sessionId: string | undefined,
  version: string | undefined,
  cancelled: string | number | undefined,
): void {
  const session =
    sessionId !== undefined && /^[\x21-\x7e]{1,256}$/.test(sessionId) ? sessionId : undefined;
  if (session === undefined && cancelled === undefined) return;
  if (t.pendingDeletes >= t.maxPendingDeletes) return;
  t.pendingDeletes += 1;
  const headers: Record<string, string> = {
    ...call.headers,
    ...(session === undefined ? {} : { "mcp-session-id": session }),
    ...(version === undefined ? {} : { "mcp-protocol-version": version }),
  };
  const send = (method: "POST" | "DELETE", body?: string) =>
    undiciFetch(url, {
      method,
      dispatcher: t.dispatcher,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
      headers:
        body === undefined
          ? headers
          : {
              ...headers,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
      ...(body === undefined ? {} : { body }),
    })
      .then((res) => res.body?.cancel())
      .catch(() => undefined);
  const notice = JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId: cancelled, reason: CANCEL_REASON },
  });
  void (async () => {
    if (cancelled !== undefined) await send("POST", notice);
    if (session !== undefined) await send("DELETE");
  })().finally(() => {
    t.pendingDeletes -= 1;
  });
}
