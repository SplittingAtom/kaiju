/**
 * Upstream credentials (D27: "the proxy attaches the user's real credential"). KOBE-61 owns
 * per-user OAuth (MCP 2026-07-28) and API-key grants and implements this seam; the credential is
 * attached here, in the proxy, and never reaches the sandbox. `NO_GRANTS` (tests, or no server)
 * allows only `auth_kind: none`; {@link createServerCredentials} adds API-key grants (KOBE-108).
 */
export interface CredentialRequest {
  /** The sandbox's session token: the server derives the user from it and serves that user's grant. */
  readonly token: string;
  readonly teamId: string;
  readonly userId: string;
  readonly connector: {
    readonly id: string;
    readonly url: string;
    readonly auth_kind: "oauth" | "api_key" | "none";
  };
}

/** Whose key a grant is: the member's own grant, their Site credential (KOBE-934), or the site key (KOBE-303). */
export type GrantSourceKind = "member" | "member_site" | "site";

/** Which credential a call used (KOBE-449, logged per call; the key itself never is). */
export type CredentialUsed = "none" | GrantSourceKind;

export type CredentialResult =
  | {
      readonly ok: true;
      readonly headers: Readonly<Record<string, string>>;
      readonly credential: CredentialUsed;
    }
  | { readonly ok: false; readonly code: "not_connected" | "unavailable" };

export interface CredentialResolver {
  /**
   * `refresh` (KOBE-778): the upstream refused the OAuth token just used; ask the server for a
   * refreshed one. Ignored for other kinds.
   */
  headersFor(
    request: CredentialRequest,
    /** `signal`: the call's one deadline (review F1); the grant fetch stops with it. */
    options?: { readonly refresh?: boolean; readonly signal?: AbortSignal },
  ): Promise<CredentialResult>;
}

export const NO_GRANTS: CredentialResolver = {
  headersFor: ({ connector }) =>
    Promise.resolve(
      connector.auth_kind === "none"
        ? { ok: true, headers: {}, credential: "none" }
        : { ok: false, code: "not_connected" },
    ),
};

/** How an API key reaches the upstream: a bearer token. Built here, in the proxy, only. */
export function apiKeyHeaders(apiKey: string): Record<string, string> {
  return { authorization: `Bearer ${apiKey}` };
}

/** How an OAuth access token reaches the upstream (MCP authorization spec): a bearer token. */
export const oauthHeaders = apiKeyHeaders;

/** What the server's grant endpoint can say (KOBE-108). */
export type GrantAnswer =
  | {
      readonly ok: true;
      readonly value:
        | { readonly kind: "api_key"; readonly apiKey: string; readonly source: GrantSourceKind }
        | {
            readonly kind: "oauth";
            readonly accessToken: string;
            readonly source: GrantSourceKind;
          };
    }
  | { readonly ok: false; readonly failure: "not_connected" | "unavailable" };

/** `refresh: "force"`: the server refreshes the OAuth token first (rate limited per grant). */
export interface GrantFetchOptions {
  readonly refresh?: "force";
  /** The MCP call's own deadline: the grant fetch never outlives it (review F1). */
  readonly signal?: AbortSignal;
}

export interface GrantSource {
  fetchGrant(token: string, connectorId: string, options?: GrantFetchOptions): Promise<GrantAnswer>;
}

/**
 * Per-user grants from the server's internal API (KOBE-108, KOBE-109). `none` connectors need
 * nothing; `api_key` and `oauth` connectors get the run's user's key or access token as a bearer
 * token, fetched per call and held only for that request (never cached, logged or returned to the
 * sandbox). A grant of the other kind than the connector's is "not connected". Refreshing an
 * expired access token is the server's job (KOBE-110).
 */
export function createServerCredentials(source: GrantSource): CredentialResolver {
  return {
    async headersFor({ token, connector }, options = {}) {
      if (connector.auth_kind === "none") return { ok: true, headers: {}, credential: "none" };
      const signal = options.signal === undefined ? {} : { signal: options.signal };
      const grant =
        options.refresh === true && connector.auth_kind === "oauth"
          ? await source.fetchGrant(token, connector.id, { refresh: "force", ...signal })
          : await source.fetchGrant(token, connector.id, signal);
      if (!grant.ok) return { ok: false, code: grant.failure };
      const value = grant.value;
      if (value.kind !== connector.auth_kind) return { ok: false, code: "not_connected" };
      return {
        ok: true,
        headers:
          value.kind === "oauth" ? oauthHeaders(value.accessToken) : apiKeyHeaders(value.apiKey),
        credential: value.source,
      };
    },
  };
}
