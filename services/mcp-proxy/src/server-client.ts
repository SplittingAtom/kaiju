import { PRE_RENAME_SEGMENT, withLegacyHeaderNames } from "@kaiju/protocol";
import { injectTraceHeaders } from "@kaiju/telemetry";
import { z } from "zod";
import { paramHeadersSchema } from "./param-headers.js";
import type { GrantAnswer, GrantFetchOptions } from "./credentials.js";
import type { ProgressAnswer, ProgressReport } from "./progress-relay.js";

/**
 * The proxy's client for the server's internal listener (`services/server/src/routes/internal.ts`):
 * the server authenticates the sandbox from its own token and decides every call (D27, D29). Any
 * failure to reach the server or to understand its answer is a refusal (fail closed).
 */

const annotationsSchema = z
  .object({
    title: z.string().optional(),
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    idempotentHint: z.boolean().optional(),
    openWorldHint: z.boolean().optional(),
  })
  .optional();

const pinnedToolSchema = z.object({
  name: z.string(),
  pi_name: z.string(),
  title: z.string().optional(),
  description: z.string(),
  input_schema: z.record(z.string(), z.unknown()),
  output_schema: z.record(z.string(), z.unknown()).optional(),
  annotations: annotationsSchema,
});
export type ExposedTool = z.infer<typeof pinnedToolSchema>;

const toolsResponseSchema = z.object({
  connector: z.object({ id: z.string(), name: z.string() }),
  tools: z.array(pinnedToolSchema),
  // KOBE-1120 (RS-2): the connector offers resources to this sandbox's agents (Site switch CR-1
  // and Workspace switch CR-3 on); `initialize` then declares `resources: {}`. Absent from an
  // older server: no resources.
  resources: z.boolean().optional(),
});
export type ToolsResponse = z.infer<typeof toolsResponseSchema>;

const decisionSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("allow"),
    connector: z.object({
      id: z.string(),
      name: z.string(),
      url: z.string(),
      auth_kind: z.enum(["oauth", "api_key", "none"]),
      // KOBE-1012: the protocol the server stored for it (read by stored-protocol.ts; one it
      // cannot read is ignored, never a refused call). Absent from an older server.
      protocol: z.unknown().optional(),
    }),
    // `model_visible`: a server with KOBE-435 checked MCP Apps visibility; absent from an older
    // server, and then the proxy checks the upstream itself (review M3).
    tool: z.object({
      name: z.string(),
      pi_name: z.string(),
      model_visible: z.literal(true).optional(),
      // KOBE-1013: the pinned x-mcp-header declarations; an allow naming an invalid header is
      // refused whole (as unavailable), never half-sent.
      param_headers: paramHeadersSchema.optional(),
    }),
    input_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    reason: z.string(),
    approval_id: z.string().optional(),
    // MCP Apps (KOBE-438): report the upstream's full result with this ticket before answering.
    app_capture: z.object({ ticket: z.string().min(1).max(4096) }).optional(),
    // KOBE-985: relay the call's progress (and ask whether its run goes on) with this ticket;
    // absent from an older server: no progress is relayed.
    progress: z.object({ ticket: z.string().min(1).max(4096) }).optional(),
    // KOBE-986 (EL-2): the connector may ask the member for input during this call (relayed
    // under the progress ticket); absent: elicitation is not declared.
    elicitation: z.object({ enabled: z.literal(true) }).optional(),
    // KOBE-987: the server parks a call its connector answers with a task (reported under the
    // progress ticket); absent or false from an older server: the Tasks extension is not declared.
    tasks: z.boolean().optional(),
  }),
  z.object({
    decision: z.literal("deny"),
    code: z.string(),
    message: z.string(),
    approval_failure: z.string().optional(),
  }),
]);
export type CallDecision = z.infer<typeof decisionSchema>;

/** KOBE-1120 (RS-2): the decide operations of a resource request (server: mcp/resources/decide.ts). */
export type ResourceOp = "resource_list" | "resource_templates" | "resource_read";

const resourceDecisionSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("allow"),
    op: z.enum(["resource_list", "resource_templates", "resource_read"]),
    connector: z.object({
      id: z.string(),
      name: z.string(),
      url: z.string(),
      auth_kind: z.enum(["oauth", "api_key", "none"]),
      protocol: z.unknown().optional(),
    }),
    tool: z.object({ pi_name: z.string() }),
    input_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    reason: z.string(),
    approval_id: z.string().optional(),
    // Reads: the most decoded content passed on (CR-6, the Site setting within the ceiling).
    max_bytes: z.number().int().positive().optional(),
    // Template listings: the approved templates (CR-2), the only ones passed on.
    templates: z.array(z.record(z.string(), z.unknown())).max(1000).optional(),
  }),
  z.object({
    decision: z.literal("deny"),
    code: z.string(),
    message: z.string(),
    approval_failure: z.string().optional(),
  }),
]);
export type ResourceDecision = z.infer<typeof resourceDecisionSchema>;

export interface ResourceQuery {
  readonly connectorId: string;
  readonly op: ResourceOp;
  readonly uri?: string;
  readonly threadId?: string;
  readonly toolCallId?: string;
}

/**
 * The built-in Kaiju connector's call answer (KOBE-619): the server decided and executed the call
 * in one request; the proxy only relays it. `result` is an MCP `tools/call` result.
 */
const kaijuCallSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("result"),
    result: z.object({
      content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
      structuredContent: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
  z.object({
    outcome: z.enum(["denied", "error"]),
    code: z.string().max(64),
    message: z.string().max(2000),
  }),
]);
export type KaijuCallAnswer = z.infer<typeof kaijuCallSchema>;

export interface CallQuery {
  readonly connectorId: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly threadId?: string;
  readonly toolCallId?: string;
}

/** Why the server would not answer: the sandbox is not (or no longer) allowed, or not reachable. */
export type ServerFailure = "sandbox_unauthorized" | "not_available" | "unavailable";

export type ServerAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: ServerFailure };

// `source` (KOBE-449): whose key it is, for the call log. A server older than KOBE-449 does not
// say; it only ever served the member's own grants through this path before KOBE-303.
const grantSource = z.enum(["member", "member_site", "site"]).default("member");
const grantSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("api_key"), api_key: z.string().min(1), source: grantSource }),
  z.object({ kind: z.literal("oauth"), access_token: z.string().min(1), source: grantSource }),
]);

/** The built-in connectors the server hosts itself. */
export type BuiltinServer = "kaiju" | "git";

/**
 * The server's internal path of a built-in. The Kaiju connector keeps its pre-rename path for one
 * release (KOBE-826), which servers of both releases serve during a rolling upgrade; KOBE-754
 * moves it to `kaiju`.
 */
export const builtinPath = (builtin: BuiltinServer): string =>
  builtin === "kaiju" ? PRE_RENAME_SEGMENT : builtin;

/** KOBE-986: how the server answered (or will answer) a connector's input request. */
const elicitationAnswerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("answered"),
    action: z.enum(["accept", "decline", "cancel"]),
    by: z.string().max(32),
    content: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ status: z.literal("pending"), id: z.uuid(), expires_at: z.string() }),
]);
export type ElicitationAnswer =
  | z.infer<typeof elicitationAnswerSchema>
  | { readonly status: "ended" }
  | { readonly status: "unavailable" };

export interface PolicyServer {
  listTools(token: string, connectorId: string): Promise<ServerAnswer<ToolsResponse>>;
  /**
   * A built-in connector's tools for the sandbox's person: the Kaiju connector (KOBE-619), or the
   * git connector (`builtin: "git"`, KOBE-762).
   */
  kaijuList(token: string, builtin?: BuiltinServer): Promise<ServerAnswer<ToolsResponse>>;
  /** A built-in connector's tool call, decided and executed by the server (KOBE-619, KOBE-762). */
  kaijuCall(
    token: string,
    query: Omit<CallQuery, "connectorId">,
    builtin?: BuiltinServer,
  ): Promise<ServerAnswer<KaijuCallAnswer>>;
  decide(token: string, query: CallQuery): Promise<ServerAnswer<CallDecision>>;
  /**
   * KOBE-1120 (RS-2): the server's decision before an upstream `resources/list`,
   * `resources/templates/list` or `resources/read`. Optional: older test doubles omit it (then
   * no resource request is served).
   */
  decideResource?(token: string, query: ResourceQuery): Promise<ServerAnswer<ResourceDecision>>;
  /**
   * The sandbox's own user's API key or OAuth access token for a connector; never cached.
   * `refresh: "force"` (KOBE-778): the upstream refused the OAuth token; the server refreshes it.
   */
  fetchGrant(token: string, connectorId: string, options?: GrantFetchOptions): Promise<GrantAnswer>;
  /**
   * MCP Apps (KOBE-438): the upstream's full result of an allowed UI tool call, with the ticket
   * the allow carried. True when the server stored it; never throws (a failure only means the
   * card renders as text).
   */
  reportResult(
    token: string,
    connectorId: string,
    ticket: string,
    input: Record<string, unknown>,
    result: Record<string, unknown>,
  ): Promise<boolean>;
  /**
   * OAuth step-up (KOBE-1014): the upstream refused a call with 403 `insufficient_scope`; the
   * server keeps the scope on the credential the proxy used (`source`), so the member's next
   * reconnect asks for it. True when stored; never throws. Optional: older test doubles omit it.
   */
  reportStepUp?(
    token: string,
    connectorId: string,
    source: "member" | "member_site",
    scope: string,
  ): Promise<boolean>;
  /**
   * KOBE-985: a running call's progress under the allow's progress ticket, or (no `update`) only
   * whether its run goes on. `ended`: the run was stopped or ended, cancel the call. Never
   * throws. Optional: older test doubles omit it.
   */
  reportProgress?(
    token: string,
    connectorId: string,
    ticket: string,
    update: ProgressReport | undefined,
    call?: CallRef,
  ): Promise<ProgressAnswer>;
  /**
   * KOBE-1023: Pi abandoned one call that this replica does not hold; the server fans the cancel
   * out (Postgres NOTIFY) and the replica holding it hears `ended` on its next report. True when
   * the server took it; never throws. Optional: older test doubles omit it.
   */
  cancelCall?(token: string, connectorId: string, call: CallRef): Promise<boolean>;
  /**
   * KOBE-986: hands a connector's `elicitation/create` to the server under the call's progress
   * ticket: answered at once, or pending (a card the member answers). `ended`: the run is over.
   */
  createElicitation?(
    token: string,
    connectorId: string,
    body: { ticket: string; request: Record<string, unknown>; max_wait_ms: number },
  ): Promise<ElicitationAnswer>;
  /**
   * KOBE-986: how a pending request was answered, or still pending; with `cancel`, the call
   * stopped waiting and the server cancels it (an answer is then never kept).
   */
  pollElicitation?(
    token: string,
    connectorId: string,
    id: string,
    ticket: string,
    cancel?: boolean,
  ): Promise<ElicitationAnswer>;
  /**
   * KOBE-987: the connector answered the call with a task; the server stores it (under the
   * allow's progress ticket) and polls it. `stored`: the server took it; `ended`: the run was
   * stopped meanwhile (cancel the task); `unavailable`: not stored (cancel it too). Never throws.
   * Optional: older test doubles omit it.
   */
  reportTask?(
    token: string,
    connectorId: string,
    ticket: string,
    task: TaskReport,
  ): Promise<TaskReportAnswer>;
}

/** A call as Pi addressed it on this route: its JSON-RPC id and thread header (KOBE-1023). */
export interface CallRef {
  readonly request_id: string | number;
  readonly thread_id?: string;
}

/** What the proxy reports of a created task (bounded by tasks.ts). */
export interface TaskReport {
  readonly task_id: string;
  readonly status: string;
  readonly status_message?: string;
  readonly ttl_ms: number | null;
  readonly poll_interval_ms?: number;
}

export type TaskReportAnswer = "stored" | "ended" | "unavailable";

export interface PolicyServerOptions {
  readonly baseUrl: string;
  readonly internalKey: string;
  readonly timeoutMs: number;
  /** The grant call's deadline (it may include an OAuth refresh); default `timeoutMs`. */
  readonly grantTimeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly onError?: (error: unknown) => void;
}

export function createPolicyServer(options: PolicyServerOptions): PolicyServer {
  const doFetch = options.fetch ?? fetch;

  async function post<T>(
    path: string,
    token: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<ServerAnswer<T>> {
    try {
      const res = await doFetch(`${options.baseUrl}/internal/v1/mcp${path}`, {
        method: "POST",
        headers: injectTraceHeaders(
          withLegacyHeaderNames({
            authorization: `Bearer ${options.internalKey}`,
            "kaiju-sandbox-token": token,
            "content-type": "application/json",
          }),
        ),
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: "error",
      });
      if (res.status === 401) {
        const json = (await res.json().catch(() => ({}))) as { code?: unknown };
        // Our own key refused is an operator problem, not the sandbox's.
        return {
          ok: false,
          failure: json.code === "sandbox_unauthorized" ? "sandbox_unauthorized" : "unavailable",
        };
      }
      if (res.status === 404) {
        await res.body?.cancel();
        return { ok: false, failure: "not_available" };
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        throw new Error(`server answered ${res.status}`);
      }
      const parsed = schema.safeParse(await res.json());
      if (!parsed.success) throw new Error("server answer failed the schema");
      return { ok: true, value: parsed.data };
    } catch (error) {
      options.onError?.(error);
      return { ok: false, failure: "unavailable" };
    }
  }

  async function fetchGrant(
    token: string,
    connectorId: string,
    fetchOptions: GrantFetchOptions = {},
  ): Promise<GrantAnswer> {
    const force = fetchOptions.refresh === "force";
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/grant`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              ...(force ? { "content-type": "application/json" } : {}),
            }),
          ),
          ...(force ? { body: JSON.stringify({ refresh: "force" }) } : {}),
          // Its own deadline (longer than the server's 5 s refresh), and never past the call's.
          signal: AbortSignal.any([
            AbortSignal.timeout(options.grantTimeoutMs ?? options.timeoutMs),
            ...(fetchOptions.signal === undefined ? [] : [fetchOptions.signal]),
          ]),
          redirect: "error",
        },
      );
      if (res.status === 404) {
        const json = (await res.json().catch(() => ({}))) as { code?: unknown };
        return {
          ok: false,
          failure: json.code === "not_connected" ? "not_connected" : "unavailable",
        };
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        return { ok: false, failure: "unavailable" };
      }
      const parsed = grantSchema.safeParse(await res.json());
      if (!parsed.success) return { ok: false, failure: "unavailable" };
      return {
        ok: true,
        value:
          parsed.data.kind === "oauth"
            ? { kind: "oauth", accessToken: parsed.data.access_token, source: parsed.data.source }
            : { kind: "api_key", apiKey: parsed.data.api_key, source: parsed.data.source },
      };
    } catch (error) {
      options.onError?.(error);
      return { ok: false, failure: "unavailable" };
    }
  }

  async function reportResult(
    token: string,
    connectorId: string,
    ticket: string,
    input: Record<string, unknown>,
    result: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/results`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              "content-type": "application/json",
            }),
          ),
          body: JSON.stringify({ ticket, input, result }),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        },
      );
      await res.body?.cancel();
      return res.status === 201;
    } catch (error) {
      options.onError?.(error);
      return false;
    }
  }

  async function reportStepUp(
    token: string,
    connectorId: string,
    source: "member" | "member_site",
    scope: string,
  ): Promise<boolean> {
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/step-up`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              "content-type": "application/json",
            }),
          ),
          body: JSON.stringify({ source, scope }),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        },
      );
      await res.body?.cancel();
      return res.status === 204;
    } catch (error) {
      options.onError?.(error);
      return false;
    }
  }

  async function cancelCall(token: string, connectorId: string, call: CallRef): Promise<boolean> {
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/cancel`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              "content-type": "application/json",
            }),
          ),
          body: JSON.stringify(call),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        },
      );
      await res.body?.cancel();
      return res.status === 202;
    } catch (error) {
      options.onError?.(error);
      return false;
    }
  }

  async function reportProgress(
    token: string,
    connectorId: string,
    ticket: string,
    update: ProgressReport | undefined,
    call?: CallRef,
  ): Promise<ProgressAnswer> {
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/progress`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              "content-type": "application/json",
            }),
          ),
          body: JSON.stringify({ ticket, ...update, ...(call === undefined ? {} : { call }) }),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        },
      );
      await res.body?.cancel();
      if (res.status === 409) return "ended";
      return res.status === 202 ? "active" : "unavailable";
    } catch (error) {
      options.onError?.(error);
      return "unavailable";
    }
  }

  async function elicitation(
    token: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<ElicitationAnswer> {
    try {
      const res = await doFetch(`${options.baseUrl}/internal/v1/mcp${path}`, {
        method: "POST",
        headers: injectTraceHeaders(
          withLegacyHeaderNames({
            authorization: `Bearer ${options.internalKey}`,
            "kaiju-sandbox-token": token,
            "content-type": "application/json",
          }),
        ),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: "error",
      });
      if (res.status === 409) {
        await res.body?.cancel();
        return { status: "ended" };
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        return { status: "unavailable" };
      }
      const parsed = elicitationAnswerSchema.safeParse(await res.json());
      return parsed.success ? parsed.data : { status: "unavailable" };
    } catch (error) {
      options.onError?.(error);
      return { status: "unavailable" };
    }
  }

  async function reportTask(
    token: string,
    connectorId: string,
    ticket: string,
    task: TaskReport,
  ): Promise<TaskReportAnswer> {
    try {
      const res = await doFetch(
        `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/tasks`,
        {
          method: "POST",
          headers: injectTraceHeaders(
            withLegacyHeaderNames({
              authorization: `Bearer ${options.internalKey}`,
              "kaiju-sandbox-token": token,
              "content-type": "application/json",
            }),
          ),
          body: JSON.stringify({ ticket, task }),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        },
      );
      await res.body?.cancel();
      if (res.status === 409) return "ended";
      return res.status === 201 ? "stored" : "unavailable";
    } catch (error) {
      options.onError?.(error);
      return "unavailable";
    }
  }

  const callBody = (query: Omit<CallQuery, "connectorId">) => ({
    tool: query.tool,
    arguments: query.arguments,
    ...(query.threadId === undefined ? {} : { thread_id: query.threadId }),
    ...(query.toolCallId === undefined ? {} : { tool_call_id: query.toolCallId }),
  });

  return {
    fetchGrant,
    reportResult,
    reportStepUp,
    reportProgress,
    cancelCall,
    createElicitation: (token, connectorId, body) =>
      elicitation(token, `/connectors/${encodeURIComponent(connectorId)}/elicitations`, body),
    pollElicitation: (token, connectorId, id, ticket, cancel) =>
      elicitation(
        token,
        `/connectors/${encodeURIComponent(connectorId)}/elicitations/${encodeURIComponent(id)}`,
        cancel === true ? { ticket, cancel: true } : { ticket },
      ),
    reportTask,
    kaijuList: (token, builtin = "kaiju") =>
      post(`/${builtinPath(builtin)}/list`, token, undefined, toolsResponseSchema),
    kaijuCall: (token, query, builtin = "kaiju") =>
      post(`/${builtinPath(builtin)}/calls`, token, callBody(query), kaijuCallSchema),
    listTools: (token, connectorId) =>
      post(
        `/connectors/${encodeURIComponent(connectorId)}/tools`,
        token,
        undefined,
        toolsResponseSchema,
      ),
    decide: (token, query) =>
      post(
        `/connectors/${encodeURIComponent(query.connectorId)}/calls`,
        token,
        {
          tool: query.tool,
          arguments: query.arguments,
          ...(query.threadId === undefined ? {} : { thread_id: query.threadId }),
          ...(query.toolCallId === undefined ? {} : { tool_call_id: query.toolCallId }),
        },
        decisionSchema,
      ),
    decideResource: (token, query) =>
      post(
        `/connectors/${encodeURIComponent(query.connectorId)}/resources`,
        token,
        {
          op: query.op,
          ...(query.uri === undefined ? {} : { uri: query.uri }),
          ...(query.threadId === undefined ? {} : { thread_id: query.threadId }),
          ...(query.toolCallId === undefined ? {} : { tool_call_id: query.toolCallId }),
        },
        resourceDecisionSchema,
      ),
  };
}
