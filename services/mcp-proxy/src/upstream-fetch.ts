import type { FetchLike } from "@modelcontextprotocol/client";
import { fetch as undiciFetch, type Dispatcher } from "undici";
import { SKILL_READ_MAX_RESPONSE_BYTES } from "./skills.js";
import { RESOURCE_READ_MAX_RESPONSE_BYTES } from "./ui-resources.js";
import type { UpstreamBase, UpstreamFailure } from "./upstream-types.js";
import { answers, insufficientScope, isObject, sseEvents, UpstreamError } from "./upstream-wire.js";

/**
 * What one request's HTTP exchange found out (KOBE-1011): the SDK transport turns failures into
 * its own errors (or, for a broken response stream, into none at all), so the facts the proxy
 * reports (a refused credential, an answer over the cap, a refused address, an answer that never
 * came) are recorded here as they happen, and `abort` ends that request at once instead of at
 * the deadline. The connect phase is one leg; each request after it gets its own.
 */
export interface Leg {
  /** The first 401/403 the upstream answered. */
  authStatus?: 401 | 403;
  /** That 403's `insufficient_scope` challenge scope (KOBE-1014), when it was one. */
  stepUpScope?: string;
  /** The request this leg sent (KOBE-985: the id a legacy `notifications/cancelled` names). */
  sent?: { readonly method: string; readonly id: string | number };
  /** The first failure the exchange found. */
  failure?: UpstreamFailure;
  readonly abort: AbortController;
}

export const newLeg = (): Leg => ({ abort: new AbortController() });

/** One session's exchanges: requests in a session are sequential, so `leg` is the current one. */
export interface SessionState {
  /** HTTP POSTs sent (the span's `kaiju.upstream.requests`). */
  requests: number;
  leg: Leg;
  /** KOBE-985: the id of a legacy-era request cancelled while the upstream still ran it. */
  cancelled?: string | number;
}

export interface FetchDeps {
  readonly dispatcher: Dispatcher;
  readonly maxResponseBytes: number;
}

/**
 * A probe's `resources/read` may carry a 3 MiB template (KOBE-884), a skill file read up to a
 * 16 MiB file (KOBE-1016); everything else the general cap.
 */
const responseCap = (general: number, method: string | undefined, call: UpstreamBase): number =>
  method !== "resources/read"
    ? general
    : call.readCapBytes !== undefined
      ? call.readCapBytes
      : Math.max(
          general,
          call.kind === "skill" ? SKILL_READ_MAX_RESPONSE_BYTES : RESOURCE_READ_MAX_RESPONSE_BYTES,
        );

interface Sent {
  readonly method?: string;
  /** The request's JSON-RPC id; absent for a notification or a response. */
  readonly id?: string | number;
}

function sentIn(body: unknown): Sent {
  if (typeof body !== "string") return {};
  try {
    const message = JSON.parse(body) as unknown;
    if (!isObject(message)) return {};
    const { method, id } = message;
    if (typeof method !== "string") return {};
    return typeof id === "string" || typeof id === "number" ? { method, id } : { method };
  } catch {
    return {};
  }
}

/** Records the request's first failure and ends it (not after the deadline). */
function fail(leg: Leg, call: UpstreamBase, failure: UpstreamFailure): void {
  if (call.signal.aborted || leg.abort.signal.aborted) return;
  leg.failure ??= failure;
  leg.abort.abort(new UpstreamError(failure));
}

/**
 * The answer's body as the SDK reads it, guarded: at most `cap` bytes (`too_large`), a broken
 * stream is `unreachable`, and a 200 to a request that ends without that request's JSON-RPC
 * response (JSON or SSE; other messages on a stream are passed on) is `protocol_error`, as
 * the SDK would otherwise wait for it until the deadline.
 */
function guarded(
  res: Response,
  cap: number,
  leg: Leg,
  call: UpstreamBase,
  id: string | number | undefined,
): Response {
  const declared = Number(res.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > cap) {
    void res.body?.cancel().catch(() => undefined);
    fail(leg, call, "too_large");
    throw new UpstreamError("too_large");
  }
  const body = res.body;
  if (!body) {
    if (res.status === 200 && id !== undefined) fail(leg, call, "protocol_error");
    return res;
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  const sse = type === "text/event-stream";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const buffer = { text: "" };
  let size = 0;
  let answered = res.status !== 200 || id === undefined;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (err) {
        fail(leg, call, "unreachable");
        controller.error(err);
        return;
      }
      if (chunk.done) {
        if (!answered && !sse) answered = answersJson(buffer.text + decoder.decode(), id);
        if (!answered) fail(leg, call, "protocol_error");
        controller.close();
        return;
      }
      size += chunk.value.byteLength;
      if (size > cap) {
        fail(leg, call, "too_large");
        await reader.cancel().catch(() => undefined);
        controller.error(new UpstreamError("too_large"));
        return;
      }
      if (!answered) {
        buffer.text += decoder.decode(chunk.value, { stream: true });
        if (sse) {
          for (const data of sseEvents(buffer)) if (answersJson(data, id)) answered = true;
        }
        if (answered) buffer.text = "";
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

function answersJson(text: string, id: string | number | undefined): boolean {
  try {
    return answers(JSON.parse(text), id);
  } catch {
    return false;
  }
}

/**
 * The SDK transport's `fetch` for one session: every request goes to the checked upstream URL
 * only, through the proxy's dispatcher (every resolved address checked, rebinding-safe), never
 * follows a redirect, carries the call's credential headers (the transport's own MCP headers
 * win on a clash), is bounded by the call's deadline, and has its answer guarded (above). Only
 * POSTs go out: the transport's GETs (the 2025-era standalone stream, SSE resumption) are
 * answered 405 locally, as the proxy never opened them before; session DELETEs are sent by
 * upstream-session.ts itself, after the call. A 401/403 is recorded and handed on with no body
 * or `WWW-Authenticate`, so the SDK reports it without trying an OAuth flow or step-up of its own.
 */
export function upstreamFetch(
  deps: FetchDeps,
  url: URL,
  call: UpstreamBase,
  state: SessionState,
): FetchLike {
  return async (input, init) => {
    const target = input instanceof URL ? input.href : String(input);
    if (target !== url.href) {
      fail(state.leg, call, "url_not_allowed");
      throw new UpstreamError("url_not_allowed");
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "POST") return new Response(null, { status: 405 });
    const leg = state.leg;
    const headers = new Headers(call.headers);
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    const sent = sentIn(init?.body);
    // KOBE-985: the SDK's own `notifications/cancelled` is fire-and-forget and races the session's
    // close; upstream-session.ts sends it itself, in order, before the DELETE.
    if (sent.method === "notifications/cancelled") return new Response(null, { status: 202 });
    if (sent.method !== undefined && sent.id !== undefined) {
      leg.sent = { method: sent.method, id: sent.id };
    }
    state.requests += 1;
    let res;
    try {
      res = await undiciFetch(url, {
        method,
        headers: Object.fromEntries(headers.entries()),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        dispatcher: deps.dispatcher,
        redirect: "error",
        // The transport's own signal too: closing the session cancels an answer still streaming.
        signal: AbortSignal.any([
          call.signal,
          leg.abort.signal,
          ...(init?.signal ? [init.signal] : []),
        ]),
      });
    } catch (err) {
      const cause = (err as { cause?: unknown }).cause;
      const known =
        err instanceof UpstreamError ? err : cause instanceof UpstreamError ? cause : undefined;
      if (known) fail(leg, call, known.failure);
      throw err;
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => undefined);
      if (leg.authStatus === undefined && res.status === 403) {
        const scope = insufficientScope(res.headers.get("www-authenticate"));
        if (scope !== undefined) leg.stepUpScope = scope;
      }
      leg.authStatus ??= res.status;
      return new Response(null, { status: res.status });
    }
    return guarded(
      res as unknown as Response,
      responseCap(deps.maxResponseBytes, sent.method, call),
      leg,
      call,
      sent.id,
    );
  };
}
