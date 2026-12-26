import type { LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { AddressPolicy, absoluteResolver, type DnsQueries } from "./address-policy.js";
import { listPrompts } from "./prompts.js";
import { resourceUriFault, walkListing } from "./resources.js";
import { listSkills, readSkillFiles, type SkillFilesOutcome } from "./skills.js";
import { readUiResources } from "./ui-resources.js";
import { createDispatcher } from "./upstream-connect.js";
import { DEFAULT_LEGACY_VERDICT_TTL_MS, LegacyVerdicts } from "./upstream-era.js";
import { inSession, type Next, type UpstreamTransport } from "./upstream-session.js";
import { MAX_INPUT_ROUNDS } from "./upstream-types.js";
import type {
  ListToolsOptions,
  PromptRequest,
  ResourceRequest,
  SkillFilesRequest,
  TaskRequest,
  UpstreamBase,
  UpstreamCall,
  UpstreamClient,
  UpstreamEra,
  UpstreamOptions,
  UpstreamResult,
} from "./upstream-types.js";
import { UpstreamError } from "./upstream-wire.js";
import { upstreamModelVisible } from "./visibility.js";

export { MAX_INPUT_ROUNDS } from "./upstream-types.js";
export type {
  InputOutcome,
  ListToolsOptions,
  PromptRequest,
  ResourceRequest,
  SkillFilesRequest,
  TaskRequest,
  UpstreamBase,
  UpstreamCall,
  UpstreamClient,
  UpstreamEra,
  UpstreamEraHint,
  UpstreamFailure,
  UpstreamKind,
  UpstreamOptions,
  UpstreamResult,
} from "./upstream-types.js";
export { checkUpstreamUrl } from "./upstream-connect.js";
export {
  CLIENT_INFO,
  MODERN_PROTOCOL_VERSION,
  UPSTREAM_PROTOCOL_VERSIONS,
} from "./upstream-session.js";

/**
 * The proxy's MCP client towards remote servers (D27: Streamable HTTP only, no stdio), on the
 * official MCP client SDK 2.5 (KOBE-1011, D-1). One short session per call, in either era:
 * - modern (2026-07-28, tried first): `server/discover` → `tools/call`, each request carrying the
 *   `_meta` envelope and the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers; no
 *   session, nothing to end;
 * - legacy (2025-era, when the upstream gives no modern evidence): `initialize` →
 *   `notifications/initialized` → `tools/call` → `DELETE` session.
 * A 401/403 or a 5xx at the probe never decides the era (the call fails instead); a -32022 that
 * names a shared version is retried with it. The proxy declares no client capabilities, so an
 * `input_required` or `task` answer is refused (`unsupported_result`). Answers may be JSON or an
 * SSE stream; server notifications on it are ignored.
 *
 * Where it may connect is checked here, not by the URL's say-so: the scheme (HTTPS unless
 * explicitly allowed), the port, and every address the host resolves to (the egress proxy's
 * ranges: private, loopback, link-local/metadata, …, unless an operator allowed them). The proxy
 * connects only to an address it checked (rebinding-safe) and never follows redirects. Responses
 * are capped in size and time. Connection checks: upstream-connect.ts; sessions:
 * upstream-session.ts; response reading: upstream-wire.ts.
 */

/** Most `tools/list` pages a probe follows (KOBE-101). */
export const MAX_TOOL_PAGES = 20;

/** How long one lookup try may take (two tries), inside the 10 s connect budget. */
const RESOLVE_TIMEOUT_MS = 4_000;

/**
 * How an upstream's host is resolved (KOBE-1100): as an absolute name through c-ares, as the
 * egress proxy does, so the pod's search domains never complete a short name such as
 * `kaiju-postgres-rw` into a cluster service. `queries` is a stub in tests.
 */
export function upstreamResolver(queries?: DnsQueries): (host: string) => Promise<LookupAddress[]> {
  const resolve = absoluteResolver({
    timeoutMs: RESOLVE_TIMEOUT_MS,
    ...(queries ? { queries } : {}),
  });
  return async (host) =>
    (await resolve(host)).map((address) => ({ address, family: isIP(address) }));
}

const defaultResolve = upstreamResolver();

export function createUpstreamClient(options: UpstreamOptions): UpstreamClient {
  const addresses =
    options.addresses ??
    new AddressPolicy({
      allowedInternal: options.policy.allowedInternalCidrs,
      extraDenied: options.policy.deniedCidrs,
    });
  const resolve = options.resolve ?? defaultResolve;
  const transport: UpstreamTransport = {
    options,
    addresses,
    dispatcher: createDispatcher(resolve, addresses, options.connectionsPerOrigin),
    maxPendingDeletes: options.maxPendingDeletes ?? 64,
    pendingDeletes: 0,
    legacy: new LegacyVerdicts(options.legacyVerdictTtlMs ?? DEFAULT_LEGACY_VERDICT_TTL_MS),
  };
  return {
    callTool: (call) => callTool(transport, call),
    listTools: (call, listOptions) => listTools(transport, call, listOptions),
    readSkillFiles: (call, request) => skillFiles(transport, call, request),
    taskRequest: (call, request) => taskRequest(transport, call, request),
    promptRequest: (call, request) => promptRequest(transport, call, request),
    resourceRequest: (call, request) => resourceRequest(transport, call, request),
    get pendingDeletes() {
      return transport.pendingDeletes;
    },
    close: () => transport.dispatcher.close(),
  };
}

/** Every `tools/list` page, or the failure. */
async function allTools(next: Next): Promise<UpstreamResult> {
  const tools: unknown[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const answer = await next("tools/list", cursor === undefined ? {} : { cursor });
    if (!answer.ok) return answer;
    const pageTools = answer.result.tools;
    if (!Array.isArray(pageTools)) return { ok: false, failure: "protocol_error" };
    tools.push(...pageTools);
    const nextCursor = answer.result.nextCursor;
    if (typeof nextCursor !== "string" || nextCursor === "") return { ok: true, result: { tools } };
    cursor = nextCursor;
  }
  return { ok: false, failure: "too_large" };
}

const callTool = (t: UpstreamTransport, call: UpstreamCall): Promise<UpstreamResult> =>
  inSession(t, call, "tools/call", async (next) => {
    if (call.checkModelVisible === true) {
      const listed = await allTools(next);
      if (!listed.ok) return listed;
      const tools = listed.result.tools as unknown[];
      const tool = tools.find(
        (tl) =>
          typeof tl === "object" && tl !== null && (tl as { name?: unknown }).name === call.tool,
      );
      if (tool === undefined || !upstreamModelVisible(tool)) {
        return { ok: false, failure: "not_offered" };
      }
    }
    return callWithInput(next, call);
  });

/**
 * The `tools/call`, and (KOBE-986) its multi round-trip input: while the upstream answers
 * `input_required` and the caller takes input, the caller answers each round's requests and the
 * call is retried with `inputResponses` and the byte-exact `requestState`, on a fresh request id.
 */
async function callWithInput(next: Next, call: UpstreamCall): Promise<UpstreamResult> {
  const base = { name: call.tool, arguments: call.arguments };
  const options = {
    ...(call.onProgress === undefined ? {} : { onProgress: call.onProgress }),
    ...(call.onInput === undefined ? {} : { inputRequired: true }),
  };
  let params: Record<string, unknown> = base;
  for (let round = 0; ; round += 1) {
    const answer = await next("tools/call", params, call.paramHeaders, options);
    if (!answer.ok || call.onInput === undefined) return answer;
    if (answer.result.resultType !== "input_required") return answer;
    if (round >= MAX_INPUT_ROUNDS) return { ok: false, failure: "unsupported_result" };
    const requests = answer.result.inputRequests;
    const requestState = answer.result.requestState;
    if (
      (requests !== undefined && !isPlainObject(requests)) ||
      (requestState !== undefined && typeof requestState !== "string")
    ) {
      return { ok: false, failure: "protocol_error" };
    }
    const outcome = await call.onInput(requests ?? {});
    if (!outcome.ok) return outcome.result;
    params = {
      ...base,
      ...(Object.keys(outcome.responses).length === 0 ? {} : { inputResponses: outcome.responses }),
      ...(requestState === undefined ? {} : { requestState }),
    };
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * KOBE-987: `tasks/get` or `tasks/cancel` in a session that declares the Tasks extension. Only a
 * modern-era upstream has tasks (D-6): a legacy session is refused before anything is sent.
 */
const taskRequest = (
  t: UpstreamTransport,
  call: UpstreamBase,
  request: TaskRequest,
): Promise<UpstreamResult> => {
  let era: UpstreamEra["kind"] | undefined;
  const watched: UpstreamBase = {
    ...call,
    kind: "task",
    declareTasks: true,
    onEra: (e) => {
      era = e.kind;
      call.onEra?.(e);
    },
  };
  return inSession(t, watched, request.method, async (next) =>
    era === "modern"
      ? next(request.method, { taskId: request.taskId })
      : { ok: false, failure: "unsupported_result" },
  );
};

/**
 * KOBE-988: one prompt request in a `prompt` session, in either era (prompts are core MCP).
 * `completion/complete` names the prompt as its reference.
 */
const promptRequest = (
  t: UpstreamTransport,
  call: UpstreamBase,
  request: PromptRequest,
): Promise<UpstreamResult> =>
  inSession(t, { ...call, kind: "prompt" }, request.method, async (next) => {
    switch (request.method) {
      case "prompts/list":
        return listPrompts(next);
      case "prompts/get":
        return next("prompts/get", { name: request.name, arguments: { ...request.arguments } });
      case "completion/complete":
        return next("completion/complete", {
          ref: { type: "ref/prompt", name: request.name },
          argument: { ...request.argument },
          ...(request.context === undefined ? {} : { context: { arguments: request.context } }),
        });
    }
  });

/**
 * KOBE-1120 (RS-2): one resource request in a `resource` session, in either era (resources are
 * core MCP). A read's URI goes only to this upstream; on the 2026-07-28 era the SDK sends it as
 * the `Mcp-Name` header, so a URI that is no plain header value is refused before the read is
 * sent (CR-5: refused, never encoded silently).
 */
const resourceRequest = (
  t: UpstreamTransport,
  call: UpstreamBase,
  request: ResourceRequest,
): Promise<UpstreamResult> => {
  const watched = watchEra({ ...call, kind: call.kind ?? "resource" }, false);
  return inSession(t, watched.call, request.method, async (next) => {
    if (request.method === "resources/read") {
      const modern = watched.era()?.kind === "modern";
      if (resourceUriFault(request.uri, { headerSafe: modern }) === "not_header_safe") {
        return { ok: false, failure: "not_header_safe" };
      }
      return next("resources/read", { uri: request.uri });
    }
    const walked = await walkListing(next, request.method, {
      maxEntries: request.maxEntries,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      ...(request.countOnly === true ? { countOnly: true } : {}),
    });
    if (!walked.ok) return walked.result;
    const { entries, count, invalid, truncated, nextCursor } = walked.listing;
    return {
      ok: true,
      result: {
        entries,
        count,
        invalid,
        truncated,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
    };
  });
};

/**
 * The template part of a probe (KOBE-433): `ui_resources`, or `ui_resources_skipped` with a
 * reason. Never fails the tool probe; a read answered too large is that template's error.
 */
async function uiPart(
  tools: readonly unknown[],
  next: (method: string, params: Record<string, unknown>) => Promise<UpstreamResult>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const tolerant = async (method: string, params: Record<string, unknown>) => {
    try {
      return await next(method, params);
    } catch (err) {
      if (err instanceof UpstreamError && err.failure === "too_large" && !signal.aborted) {
        return { ok: false as const, failure: "too_large" as const };
      }
      throw err;
    }
  };
  try {
    const ui = await readUiResources(tools, tolerant);
    return ui.ok ? { ui_resources: ui.resources } : { ui_resources_skipped: ui.skipped };
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause;
    const known =
      err instanceof UpstreamError ? err : cause instanceof UpstreamError ? cause : undefined;
    const failure = known?.failure ?? (signal.aborted ? "timeout" : "unreachable");
    return { ui_resources_skipped: failure };
  }
}

async function listTools(
  t: UpstreamTransport,
  call: UpstreamBase,
  listOptions: ListToolsOptions = {},
): Promise<UpstreamResult> {
  const watched = listOptions.skills === true ? watchEra(call) : undefined;
  return inSession(t, watched?.call ?? call, "tools/list", async (next) => {
    const listed = await allTools(next);
    if (!listed.ok || (!listOptions.uiResources && watched === undefined)) return listed;
    const tools = listed.result.tools as unknown[];
    const ui = listOptions.uiResources ? await uiPart(tools, next, call.signal) : {};
    const skills = watched ? await listSkills(next, watched.era(), call.signal) : {};
    return { ok: true, result: { tools, ...ui, ...skills } };
  });
}

/**
 * The call with the skills extension declared and the negotiated era recorded (still passed on
 * to the caller's `onEra`): the session reports it before `run` starts (KOBE-1016).
 */
function watchEra(
  call: UpstreamBase,
  declareSkills = true,
): { call: UpstreamBase; era: () => UpstreamEra | undefined } {
  let seen: UpstreamEra | undefined;
  return {
    call: {
      ...call,
      ...(declareSkills ? { declareSkills: true } : {}),
      onEra: (e) => {
        seen = e;
        call.onEra?.(e);
      },
    },
    era: () => seen,
  };
}

/** One skill's files (KOBE-1016): skills.ts `readSkillFiles` in a `skill` session. */
async function skillFiles(
  t: UpstreamTransport,
  call: UpstreamBase,
  request: SkillFilesRequest,
): Promise<SkillFilesOutcome> {
  const watched = watchEra({ ...call, kind: "skill" });
  let outcome: SkillFilesOutcome | undefined;
  const result = await inSession(t, watched.call, "resources/read", async (next) => {
    outcome = await readSkillFiles(next, watched.era(), request.uri, request.files);
    return outcome.ok || "refusal" in outcome ? { ok: true, result: {} } : outcome.upstream;
  });
  if (!result.ok) return { ok: false, upstream: result };
  return outcome ?? { ok: false, upstream: { ok: false, failure: "protocol_error" } };
}
