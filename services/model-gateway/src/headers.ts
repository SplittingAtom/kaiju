import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";

/**
 * Request headers forwarded to Bifrost: an allowlist. Notably never a credential, a cookie, any
 * `x-bf-*` header (Bifrost's own controls: virtual key, direct provider keys, extra upstream
 * headers, raw request/response echo, logging switches), or a header that picks a provider's or
 * Bifrost's behaviour (`anthropic-beta`, `openai-beta`, SDK telemetry): Bifrost asks each provider
 * for the features a request's body needs.
 */
const FORWARD = new Set(["content-type", "accept", "anthropic-version"]);
/**
 * The one `user-agent` Bifrost sees, for sandbox and server calls alike (KOBE-1179): it treats some
 * clients' requests differently by this header, and the client must not choose that. It never
 * passes it on to a provider.
 */
export const GATEWAY_USER_AGENT = "kaiju-model-gateway";

export function forwardRequestHeaders(
  incoming: IncomingHttpHeaders,
  virtualKey: string,
  contentLength: number,
): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (FORWARD.has(name)) out[name] = value;
  }
  out["user-agent"] = GATEWAY_USER_AGENT;
  out["x-bf-vk"] = virtualKey;
  out["content-length"] = String(contentLength);
  return out;
}

/** Response headers not passed back: hop-by-hop, cookies, and Bifrost's own `x-bf-*` metadata. */
const DROP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "proxy-authenticate",
  "proxy-connection",
  "set-cookie",
]);

export function forwardResponseHeaders(incoming: IncomingHttpHeaders): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || DROP.has(name) || name.startsWith("x-bf-")) continue;
    out[name] = value;
  }
  return out;
}
