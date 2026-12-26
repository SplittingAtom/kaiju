import type { SkillFilesOutcome } from "./skills.js";
import type { LookupAddress } from "node:dns";
import type { AddressChecker } from "./address-policy.js";
import type { UpstreamPolicy } from "./config.js";

export type UpstreamFailure =
  | "url_not_allowed"
  | "forbidden_address"
  | "unreachable"
  | "timeout"
  | "auth_required"
  | "http_error"
  | "protocol_error"
  | "too_large"
  /** The upstream offers this tool only to apps, or no longer lists it (KOBE-435 review M3). */
  | "not_offered"
  /** -32020 (2026-07-28): the upstream found the MCP headers and body disagree (KOBE-1011). */
  | "header_mismatch"
  /** -32021: the upstream needs a client capability the proxy does not declare. */
  | "missing_capability"
  /** -32022: no protocol version both sides speak. */
  | "unsupported_version"
  /** An `input_required` or `task` result the proxy did not declare support for. */
  | "unsupported_result"
  /**
   * KOBE-1120 (CR-5): a resource URI the 2026-07-28 era would send as its `Mcp-Name` header but
   * which is no plain header value; refused before anything is sent (never encoded silently).
   */
  | "not_header_safe";

/**
 * The protocol era of an upstream (KOBE-1011): `modern` = 2026-07-28 (per-request `_meta`, no
 * session), `legacy` = the 2025-era `initialize` handshake. As a hint (`UpstreamBase.era`) it
 * skips the `server/discover` probe; a modern hint carries the server's `server/discover` result.
 */
export type UpstreamEraHint =
  | { readonly kind: "legacy" }
  | { readonly kind: "modern"; readonly discover: Record<string, unknown> };

/** The era a session negotiated, reported through `UpstreamBase.onEra`. */
export type UpstreamEra =
  | { readonly kind: "legacy"; readonly version: string }
  | {
      readonly kind: "modern";
      readonly version: string;
      /** The upstream's `server/discover` result, to pass back as a modern hint. */
      readonly discover: Record<string, unknown>;
    };

export type UpstreamResult =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly failure: "rpc_error";
      readonly code: number;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly failure: UpstreamFailure;
      /** `auth_required` only: 401 (token refused) or 403 (insufficient permission), review F3. */
      readonly authStatus?: 401 | 403;
      /**
       * A 403 `insufficient_scope` challenge's scope (KOBE-1014, "" when it named none): the
       * member's sign-in needs these permissions; undefined for any other refusal.
       */
      readonly stepUpScope?: string;
    };

/**
 * Which Kaiju path an upstream session serves, for its span (KOBE-527/528): a sandbox's MCP call,
 * the server's pinning probe, an MCP App's own call, or the server's read of a connector skill's
 * files (KOBE-1016), the server's poll or cancel of a connector task (KOBE-987), or the server's
 * prompt requests (KOBE-988). Default:
 * `mcp` for a call, `probe` for a list.
 */
export type UpstreamKind = "mcp" | "probe" | "app" | "skill" | "task" | "prompt" | "resource";

export interface UpstreamBase {
  readonly url: string;
  readonly kind?: UpstreamKind;
  /** Credential headers (KOBE-61); never logged. */
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /**
   * The era this upstream was last seen speaking (KOBE-1011; MCP-1b stores it per connector).
   * Used instead of probing; when it turns out stale the session negotiates afresh once.
   */
  readonly era?: UpstreamEraHint;
  /** Told the era each successful session negotiated (MCP-1b records it at pin time). */
  readonly onEra?: (era: UpstreamEra) => void;
  /**
   * Negotiate from scratch, ignoring this pod's memory of legacy upstreams (KOBE-1012): the
   * pinning probe, whose verdict the server stores for the connector's calls.
   */
  readonly fresh?: boolean;
  /**
   * Declare the skills extension (`io.modelcontextprotocol/skills`, KOBE-1016) in the session's
   * client capabilities: set by the client for the server's skills probe and skill-file reads
   * only, never on tool calls.
   */
  readonly declareSkills?: boolean;
  /**
   * Declare the Tasks extension (`io.modelcontextprotocol/tasks`, KOBE-987) and accept a `task`
   * answer to `tools/call`: set only when the server's allow says it can park the call, and on the
   * server's own `tasks/get` / `tasks/cancel` requests.
   */
  readonly declareTasks?: boolean;
  /**
   * KOBE-1120 (CR-6): the response cap of this session's `resources/read` (instead of the
   * general cap): the stream is cut past it (`too_large`).
   */
  readonly readCapBytes?: number;
}

export interface UpstreamCall extends UpstreamBase {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  /**
   * List the upstream's tools first, in the same session, and refuse (`not_offered`) unless it
   * lists this tool as visible to the model. Set when the server's allow did not say it checked
   * MCP Apps visibility (an older server pod, KOBE-435 review M3).
   */
  readonly checkModelVisible?: boolean;
  /**
   * `Mcp-Param-*` headers for the `tools/call` (KOBE-1013), built from the pinned tool's
   * `x-mcp-header` declarations and the decided arguments; sent only on a modern-era session.
   */
  readonly paramHeaders?: Readonly<Record<string, string>>;
  /**
   * KOBE-985 (MCP-3): set to send a `progressToken` with the `tools/call` and hear the upstream's
   * `notifications/progress` for it (on the response's SSE stream, in both eras). Unchecked
   * upstream values: the caller validates and bounds them.
   */
  readonly onProgress?: (progress: Readonly<Record<string, unknown>>) => void;
  /**
   * KOBE-986 (MCP-4): set to let the connector ask the member for input. On a modern-era session
   * the `tools/call` declares the elicitation capability (form and URL modes) in its own
   * `_meta` client capabilities, and an `input_required` answer is handed here; the call is then
   * retried with the answers (`inputResponses`) and the echoed `requestState`, up to
   * {@link MAX_INPUT_ROUNDS} rounds. Never on a legacy-era session (D-5: modern MRTR only).
   */
  readonly onInput?: (inputRequests: Readonly<Record<string, unknown>>) => Promise<InputOutcome>;
}

/** KOBE-986: rounds of input one call may ask for before it is refused (`unsupported_result`). */
export const MAX_INPUT_ROUNDS = 4;

/** What the caller made of a round's input requests: the answers by key, or the call's end. */
export type InputOutcome =
  | { readonly ok: true; readonly responses: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly result: UpstreamResult };

export interface UpstreamClient {
  callTool(call: UpstreamCall): Promise<UpstreamResult>;
  /**
   * The live `tools/list` (all pages) as `{ tools: unknown[] }`, for the server's pinning probe;
   * with `uiResources`, also `ui_resources`: the `ui://` templates the tools name (KOBE-433).
   */
  listTools(call: UpstreamBase, options?: ListToolsOptions): Promise<UpstreamResult>;
  /**
   * One connector skill's files, verified against its manifest (KOBE-1016): see skills.ts.
   * Server-mediated only (`/internal/v1/skill-files`).
   */
  readSkillFiles(call: UpstreamBase, request: SkillFilesRequest): Promise<SkillFilesOutcome>;
  /**
   * KOBE-987: one Tasks-extension request (`tasks/get` or `tasks/cancel`) for a task the upstream
   * created; the raw result (tasks.ts bounds it). Modern era only.
   */
  taskRequest(call: UpstreamBase, request: TaskRequest): Promise<UpstreamResult>;
  /**
   * KOBE-988: `prompts/list` (all pages, bounded: `{prompts, invalid, truncated}`), one
   * `prompts/get`, or one `completion/complete` for a prompt argument; the raw result otherwise
   * (prompts.ts bounds it). Server-mediated only (`/internal/v1/prompts`).
   */
  promptRequest(call: UpstreamBase, request: PromptRequest): Promise<UpstreamResult>;
  /**
   * KOBE-1120 (RS-2): one connector resource request in a `resource` session, in either era:
   * a listing walk (resources.ts bounds it: `{entries, invalid, truncated, nextCursor?}`) or one
   * `resources/read` (raw result; the caller checks it). A read's URI that the modern era cannot
   * send as `Mcp-Name` is refused (`not_header_safe`) before it is sent.
   */
  resourceRequest(call: UpstreamBase, request: ResourceRequest): Promise<UpstreamResult>;
  /** Session DELETEs still in flight (bounded by `maxPendingDeletes`). */
  readonly pendingDeletes: number;
  close(): Promise<void>;
}

export interface ListToolsOptions {
  readonly uiResources?: boolean;
  /**
   * Also list the upstream's skills (KOBE-1016): `skills`, or `skills_skipped` with a reason.
   * Declares the skills extension for the session.
   */
  readonly skills?: boolean;
}

export interface TaskRequest {
  readonly method: "tasks/get" | "tasks/cancel";
  readonly taskId: string;
}

export type PromptRequest =
  | { readonly method: "prompts/list" }
  | {
      readonly method: "prompts/get";
      readonly name: string;
      readonly arguments: Readonly<Record<string, string>>;
    }
  | {
      readonly method: "completion/complete";
      readonly name: string;
      readonly argument: { readonly name: string; readonly value: string };
      readonly context?: Readonly<Record<string, string>>;
    };

export type ResourceRequest =
  | {
      readonly method: "resources/list" | "resources/templates/list";
      readonly cursor?: string;
      readonly maxEntries: number;
      /** Count the valid entries of every page (at most 20); keep none (the refresh's count). */
      readonly countOnly?: boolean;
    }
  | { readonly method: "resources/read"; readonly uri: string };

export interface SkillFilesRequest {
  /** The skill's `SKILL.md` URI. */
  readonly uri: string;
  /** The files to read; each must be in the skill's manifest. */
  readonly files: readonly string[];
}

export interface UpstreamOptions {
  readonly policy: UpstreamPolicy;
  readonly maxResponseBytes: number;
  /** Sockets per upstream origin (default 32). */
  readonly connectionsPerOrigin?: number;
  /** Best-effort session DELETEs in flight at once; beyond it they are skipped (default 64). */
  readonly maxPendingDeletes?: number;
  /**
   * How long this pod remembers that an upstream URL speaks only the legacy era, so later calls
   * skip the `server/discover` probe (default 10 minutes; 0 turns the memory off).
   */
  readonly legacyVerdictTtlMs?: number;
  /** DNS resolution (tests resolve names to loopback). */
  readonly resolve?: (host: string) => Promise<LookupAddress[]>;
  /**
   * The address check, built from `policy` when unset. Tests that reach a local fake upstream
   * inject one that adds loopback, which `policy` can never allow (KOBE-694).
   */
  readonly addresses?: AddressChecker;
}
