import { z } from "zod";
import { OauthError, oauthRequest, type OauthIo } from "./http.js";

/**
 * Finds the authorization server for an MCP server (MCP authorization spec 2026-07-28): the
 * server's Protected Resource Metadata (RFC 9728) names it, the server's metadata (RFC 8414 or
 * OpenID discovery) describes it. Refuses what the spec requires us to refuse: a resource that is
 * not the connector, an issuer that differs from where the metadata was fetched, and a server
 * without PKCE S256.
 */
export interface AuthServerInfo {
  /** The canonical MCP server URL (RFC 8707 `resource`). */
  readonly resource: string;
  /** `scopes_supported` of the protected resource metadata. */
  readonly scopes: readonly string[];
  /**
   * The `scope` the MCP server's unauthenticated 401 challenge named (RFC 6750 §3), if any: the
   * spec's first choice of scopes to ask for, before `scopes_supported`.
   */
  readonly challengedScope: string | undefined;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint: string | undefined;
  /** The server accepts a Client ID Metadata Document URL as `client_id`. */
  readonly cimd: boolean;
  /** `iss` must come back on the authorization response (RFC 9207). */
  readonly issParameterSupported: boolean;
  readonly tokenAuthMethods: readonly string[];
}

const prmSchema = z.object({
  resource: z.string(),
  authorization_servers: z.array(z.string()).min(1),
  scopes_supported: z.array(z.string()).optional(),
});

const metadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

/** Same URL, ignoring a trailing slash on the path. */
export const sameUrl = (a: string, b: string): boolean => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
};

/** RFC 8615 well-known URL for a resource or issuer URL: the suffix goes between host and path. */
export function wellKnown(base: string, suffix: string): string {
  const url = new URL(base);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  return `${url.origin}/.well-known/${suffix}${path}`;
}

async function firstJson(io: OauthIo, urls: string[]): Promise<unknown> {
  for (const url of urls) {
    const res = await oauthRequest(io, url, {}, "oauth_unreachable");
    if (res.status === 200 && res.json !== undefined) return res.json;
  }
  throw new OauthError("oauth_unsupported");
}

/**
 * The auth-params of a `Bearer` challenge in a `WWW-Authenticate` header (RFC 6750 §3), lowercased
 * names; quoted values unquoted. Empty when there is no Bearer challenge. Hostile input: bounded,
 * never throws.
 */
export function bearerChallenge(header: string | undefined): Record<string, string> {
  const params: Record<string, string> = {};
  if (!header || header.length > 8192) return params;
  const at = /(?:^|,)\s*bearer(?:\s+|$)/i.exec(header);
  if (!at) return params;
  const rest = header.slice(at.index + at[0].length);
  const param =
    /\s*([A-Za-z0-9_-]{1,64})\s*=\s*(?:"((?:[^"\\]|\\.){0,4096})"|([^\s,"]{0,4096}))\s*(?:,|$)/y;
  let match: RegExpExecArray | null;
  while ((match = param.exec(rest)) !== null && match[0] !== "") {
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : (match[3] ?? "");
    if (!Object.hasOwn(params, name)) params[name] = value;
  }
  return params;
}

/** The first protocol revision of the modern (stateless) MCP era, and the last legacy one. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const LEGACY_PROTOCOL_VERSION = "2025-11-25";
const CLIENT_INFO = { name: "kaiju", version: "1" };
const ACCEPT = "application/json, text/event-stream";

/**
 * The discovery probe, as a well-formed modern request (KOBE-1014): `server/discover` with its
 * `_meta` envelope and the `MCP-Protocol-Version` and `Mcp-Method` headers, so a strict modern
 * server answers it with its 401 challenge instead of a 400 header mismatch.
 */
export const MODERN_PROBE = {
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: ACCEPT,
    "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
    "mcp-method": "server/discover",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "server/discover",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  }),
} as const;

/** The legacy fallback: a 2025-era `initialize`, for a server that does not speak the modern era. */
export const LEGACY_PROBE = {
  method: "POST",
  headers: { "content-type": "application/json", accept: ACCEPT },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
  }),
} as const;

/** What an unauthenticated request's 401 challenge said (RFC 9728 §5.1, RFC 6750 §3). */
interface ProbeHint {
  /** The `resource_metadata` URL, only if on the server's own origin. */
  readonly metadataUrl: string | undefined;
  readonly scope: string | undefined;
}

const NO_HINT: ProbeHint = { metadataUrl: undefined, scope: undefined };

async function challengeOf(
  io: OauthIo,
  mcpUrl: string,
  probe: typeof MODERN_PROBE | typeof LEGACY_PROBE,
): Promise<ProbeHint | undefined> {
  try {
    const res = await oauthRequest(
      io,
      mcpUrl,
      { method: probe.method, headers: { ...probe.headers }, body: probe.body },
      "oauth_unreachable",
    );
    if (res.status !== 401) return undefined;
    const params = bearerChallenge(res.wwwAuthenticate);
    const url = params.resource_metadata;
    let metadataUrl: string | undefined;
    try {
      metadataUrl =
        url && url.length <= 2048 && new URL(url).origin === new URL(mcpUrl).origin
          ? url
          : undefined;
    } catch {
      metadataUrl = undefined;
    }
    const scope = params.scope && params.scope.length <= 2048 ? params.scope : undefined;
    return { metadataUrl, scope };
  } catch {
    return undefined;
  }
}

/**
 * Asks the MCP server, unauthenticated, for its 401 challenge: the modern probe first; a server
 * that answers it with anything but a 401 (a legacy server's 400 or 404, say) gets the legacy
 * `initialize` too. The well-known URLs cover a server that names nothing.
 */
async function metadataHint(io: OauthIo, mcpUrl: string): Promise<ProbeHint> {
  return (
    (await challengeOf(io, mcpUrl, MODERN_PROBE)) ??
    (await challengeOf(io, mcpUrl, LEGACY_PROBE)) ??
    NO_HINT
  );
}

export async function discoverAuthServer(io: OauthIo, mcpUrl: string): Promise<AuthServerInfo> {
  try {
    return await discover(io, mcpUrl);
  } catch (error) {
    // Metadata is hostile input: a malformed issuer or URL is "unsupported", never a 500.
    throw error instanceof OauthError ? error : new OauthError("oauth_unsupported");
  }
}

async function discover(io: OauthIo, mcpUrl: string): Promise<AuthServerInfo> {
  const hint = await metadataHint(io, mcpUrl);
  const prm = prmSchema.safeParse(
    await firstJson(io, [
      ...(hint.metadataUrl ? [hint.metadataUrl] : []),
      wellKnown(mcpUrl, "oauth-protected-resource"),
      `${new URL(mcpUrl).origin}/.well-known/oauth-protected-resource`,
    ]),
  );
  if (!prm.success || !sameUrl(prm.data.resource, mcpUrl))
    throw new OauthError("oauth_unsupported");
  const issuer = prm.data.authorization_servers[0] ?? "";
  const meta = metadataSchema.safeParse(
    await firstJson(io, [
      wellKnown(issuer, "oauth-authorization-server"),
      wellKnown(issuer, "openid-configuration"),
      `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
    ]),
  );
  if (!meta.success) throw new OauthError("oauth_unsupported");
  const m = meta.data;
  if (m.issuer !== issuer) throw new OauthError("oauth_unsupported");
  if (!(m.code_challenge_methods_supported ?? []).includes("S256")) {
    throw new OauthError("oauth_unsupported");
  }
  return {
    resource: prm.data.resource,
    scopes: prm.data.scopes_supported ?? [],
    challengedScope: hint.scope,
    issuer: m.issuer,
    authorizationEndpoint: m.authorization_endpoint,
    tokenEndpoint: m.token_endpoint,
    registrationEndpoint: m.registration_endpoint,
    cimd: m.client_id_metadata_document_supported === true,
    issParameterSupported: m.authorization_response_iss_parameter_supported === true,
    tokenAuthMethods: m.token_endpoint_auth_methods_supported ?? ["client_secret_basic"],
  };
}
