import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A fake MCP server + authorization server (tests only), modelled on the MCP 2026-07-28
// authorization spec: protected resource metadata, AS metadata, DCR, PKCE S256 checked at the
// token endpoint, RFC 8707 resource, RFC 9207 iss. It records what it was sent.

export interface FakeOauthOptions {
  /** AS metadata advertises PKCE S256 (default true). */
  readonly pkce?: boolean;
  /** `authorization_response_iss_parameter_supported` (default true). */
  readonly issSupported?: boolean;
  /** What /authorize puts in `iss` (default: the real issuer). */
  readonly issuerInRedirect?: string | null;
  /** Advertise CIMD support. */
  readonly cimd?: boolean;
  /** `resource` in the protected resource metadata (default: the MCP URL). */
  readonly prmResource?: string;
  /** Advertised issuer (default: the base URL). */
  readonly metadataIssuer?: string;
  /** Registration endpoint advertised (default true). */
  readonly dcr?: boolean;
  readonly expiresIn?: number;
  /** Serve the PRM only at /custom-prm, announced by a 401 WWW-Authenticate on the MCP URL. */
  readonly prmHint?: boolean;
  /**
   * How the MCP URL treats an unauthenticated probe (KOBE-1014): `modern` answers a request
   * without `Mcp-Method` with 400 (a strict 2026-07-28 server), `legacy` answers anything but
   * `initialize` with 400 (a 2025-era server); default: any POST gets the challenge.
   */
  readonly probeEra?: "modern" | "legacy";
  /** The `scope` the MCP URL's 401 challenge names. */
  readonly challengeScope?: string;
  /** `scopes_supported` of the PRM (default `["tools"]`). */
  readonly prmScopes?: readonly string[];
  /** Answer /redirect with a redirect to this URL. */
  readonly redirectTo?: string;
  /** What the PRM lists as authorization server (default: this server). */
  readonly prmAuthServer?: string;
  /** Answer refresh_token requests with invalid_grant (a revoked or expired refresh token). */
  readonly refreshRejects?: boolean;
  /** Answer refresh_token requests with a 503. */
  readonly refreshUnavailable?: boolean;
  /** Delay before answering a refresh request, to overlap concurrent callers. */
  readonly refreshDelayMs?: number;
  /** Holds every refresh until this settles (a token endpoint that hangs until the test says). */
  readonly refreshGate?: Promise<void>;
  /**
   * Strict rotation with reuse detection (OAuth 2.0 Security BCP): presenting a refresh token
   * that was already spent revokes every token of its family, including the newest (KOBE-778).
   */
  readonly reuseRevokesFamily?: boolean;
  /** Rotate the refresh token, then wait this long before answering (a response lost to a timeout). */
  readonly refreshDelayAfterRotateMs?: number;
  /** Leave `expires_in` out of token responses (it is only RECOMMENDED, RFC 6749 5.1). */
  readonly omitExpiresIn?: boolean;
  /** Issue no refresh token from the authorization code (a sign-in Kaiju cannot renew). */
  readonly omitRefreshToken?: boolean;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
}

export class FakeOauthServer {
  private server!: Server;
  base = "";
  readonly registrations: Record<string, unknown>[] = [];
  readonly tokenRequests: URLSearchParams[] = [];
  readonly authorizeRequests: URLSearchParams[] = [];
  readonly tokenAuthHeaders: (string | undefined)[] = [];
  readonly issued: IssuedTokens[] = [];
  /** refresh_token requests received, in order. */
  readonly refreshRequests: URLSearchParams[] = [];
  /** Refresh tokens that may still be used once (rotation: each is single-use). */
  private readonly liveRefresh = new Set<string>();
  /** Every refresh token issued, with its family (the grant it descends from). */
  private readonly family = new Map<string, number>();
  /** Families revoked by a reuse (`reuseRevokesFamily`). */
  readonly revokedFamilies = new Set<number>();
  private readonly codes = new Map<
    string,
    { challenge: string; clientId: string; used: boolean; scope: string | null }
  >();
  private readonly clients = new Map<string, string | undefined>();
  private n = 0;

  constructor(public options: FakeOauthOptions = {}) {}

  get mcpUrl(): string {
    return `${this.base}/mcp`;
  }
  get port(): number {
    return Number(new URL(this.base).port);
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  close(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((r) => this.server.close(() => r()));
  }

  /** Plays the browser at /authorize: returns the redirect Kaiju's callback should receive. */
  async authorize(authorizationUrl: string): Promise<URL> {
    const res = await fetch(authorizationUrl, { redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status !== 302 || !location) throw new Error(`authorize answered ${res.status}`);
    return new URL(location);
  }

  private json(res: ServerResponse, body: unknown, status = 200) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  private async refresh(res: ServerResponse, form: URLSearchParams) {
    this.refreshRequests.push(form);
    const o = this.options;
    if (o.refreshDelayMs) await new Promise((r) => setTimeout(r, o.refreshDelayMs));
    if (o.refreshGate) await o.refreshGate;
    if (o.refreshUnavailable) return this.json(res, { error: "temporarily_unavailable" }, 503);
    const presented = form.get("refresh_token") ?? "";
    const family = this.family.get(presented);
    if (o.reuseRevokesFamily && family !== undefined && !this.liveRefresh.has(presented)) {
      this.revokedFamilies.add(family);
      for (const [rt, f] of this.family) if (f === family) this.liveRefresh.delete(rt);
      return this.json(res, { error: "invalid_grant" }, 400);
    }
    if (
      o.refreshRejects ||
      !this.liveRefresh.delete(presented) ||
      form.get("resource") !== this.mcpUrl
    ) {
      return this.json(res, { error: "invalid_grant" }, 400);
    }
    const n = ++this.n;
    const tokens = {
      accessToken: `at-secret-${n}-${randomBytes(8).toString("hex")}`,
      refreshToken: `rt-secret-${n}-${randomBytes(8).toString("hex")}`,
    };
    this.issued.push(tokens);
    this.liveRefresh.add(tokens.refreshToken);
    this.family.set(tokens.refreshToken, family ?? n);
    if (o.refreshDelayAfterRotateMs) {
      await new Promise((r) => setTimeout(r, o.refreshDelayAfterRotateMs));
    }
    if (res.destroyed) return;
    return this.json(res, {
      access_token: tokens.accessToken,
      token_type: "Bearer",
      ...(o.omitExpiresIn ? {} : { expires_in: o.expiresIn ?? 3600 }),
      refresh_token: tokens.refreshToken,
    });
  }

  private async body(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }

  /** Every path requested, for "nothing was contacted" assertions. */
  readonly hits: string[] = [];
  /** Unauthenticated POSTs to the MCP URL: their headers and body (KOBE-1014). */
  readonly probes: { headers: IncomingMessage["headers"]; body: string }[] = [];

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", this.base);
    this.hits.push(url.pathname);
    const o = this.options;
    if (url.pathname === "/mcp" && req.method === "POST") {
      const body = await this.body(req);
      this.probes.push({ headers: req.headers, body });
      let method: unknown;
      try {
        method = (JSON.parse(body || "{}") as { method?: unknown }).method;
      } catch {
        method = undefined;
      }
      if (o.probeEra === "modern" && req.headers["mcp-method"] !== method) {
        return this.json(
          res,
          { jsonrpc: "2.0", id: null, error: { code: -32001, message: "HeaderMismatch" } },
          400,
        );
      }
      if (o.probeEra === "legacy" && method !== "initialize") {
        return this.json(
          res,
          { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Bad Request" } },
          400,
        );
      }
      const params = [
        ...(o.prmHint ? [`resource_metadata="${this.base}/custom-prm"`] : []),
        ...(o.challengeScope === undefined ? [] : [`scope="${o.challengeScope}"`]),
      ];
      if (params.length > 0 || o.probeEra !== undefined) {
        res.writeHead(401, { "www-authenticate": `Bearer ${params.join(", ")}`.trim() });
        return res.end();
      }
    }
    if (url.pathname === "/big") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ pad: "x".repeat(400_000) }));
    }
    if (url.pathname === "/redirect" && o.redirectTo) {
      res.writeHead(302, { location: o.redirectTo });
      return res.end();
    }
    if (
      url.pathname === "/custom-prm" ||
      (url.pathname === "/.well-known/oauth-protected-resource/mcp" && !o.prmHint)
    ) {
      return this.json(res, {
        resource: o.prmResource ?? this.mcpUrl,
        authorization_servers: [o.prmAuthServer ?? this.base],
        scopes_supported: o.prmScopes ?? ["tools"],
      });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return this.json(res, {
        issuer: o.metadataIssuer ?? this.base,
        authorization_endpoint: `${this.base}/authorize`,
        token_endpoint: `${this.base}/token`,
        ...(o.dcr === false ? {} : { registration_endpoint: `${this.base}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "none"],
        ...(o.pkce === false ? {} : { code_challenge_methods_supported: ["S256"] }),
        authorization_response_iss_parameter_supported: o.issSupported ?? true,
        client_id_metadata_document_supported: o.cimd ?? false,
      });
    }
    if (url.pathname === "/register" && req.method === "POST") {
      const reg = JSON.parse(await this.body(req)) as Record<string, unknown>;
      this.registrations.push(reg);
      const clientId = `client-${randomUUID()}`;
      const secret =
        reg.token_endpoint_auth_method === "none" ? undefined : randomBytes(16).toString("hex");
      this.clients.set(clientId, secret);
      return this.json(
        res,
        { client_id: clientId, ...(secret ? { client_secret: secret } : {}) },
        201,
      );
    }
    if (url.pathname === "/authorize") {
      this.authorizeRequests.push(url.searchParams);
      const p = url.searchParams;
      const redirect = p.get("redirect_uri");
      if (!redirect || !p.get("code_challenge") || p.get("code_challenge_method") !== "S256") {
        return this.json(res, { error: "invalid_request" }, 400);
      }
      const code = `code-${randomUUID()}`;
      this.codes.set(code, {
        challenge: p.get("code_challenge") ?? "",
        clientId: p.get("client_id") ?? "",
        used: false,
        scope: p.get("scope"),
      });
      const back = new URL(redirect);
      back.searchParams.set("code", code);
      back.searchParams.set("state", p.get("state") ?? "");
      const iss = o.issuerInRedirect === undefined ? this.base : o.issuerInRedirect;
      if (iss !== null) back.searchParams.set("iss", iss);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await this.body(req));
      this.tokenRequests.push(form);
      this.tokenAuthHeaders.push(req.headers.authorization);
      if (form.get("grant_type") === "refresh_token") return this.refresh(res, form);
      const entry = this.codes.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const clientId = form.get("client_id") ?? basicClient(req.headers.authorization);
      const secret = this.clients.get(clientId ?? "");
      const basicOk =
        secret === undefined || req.headers.authorization === basic(clientId ?? "", secret);
      if (
        !entry ||
        entry.used ||
        entry.challenge !== challenge ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("resource") !== this.mcpUrl ||
        !basicOk
      ) {
        if (entry) entry.used = true;
        return this.json(res, { error: "invalid_grant" }, 400);
      }
      entry.used = true;
      const n = ++this.n;
      const tokens = {
        accessToken: `at-secret-${n}-${randomBytes(8).toString("hex")}`,
        refreshToken: `rt-secret-${n}-${randomBytes(8).toString("hex")}`,
      };
      this.issued.push(tokens);
      this.liveRefresh.add(tokens.refreshToken);
      this.family.set(tokens.refreshToken, n);
      return this.json(res, {
        access_token: tokens.accessToken,
        token_type: "Bearer",
        ...(o.omitExpiresIn ? {} : { expires_in: o.expiresIn ?? 3600 }),
        ...(o.omitRefreshToken ? {} : { refresh_token: tokens.refreshToken }),
        scope: entry.scope ?? "tools",
      });
    }
    this.json(res, { error: "not_found" }, 404);
  }
}

const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`;
const basicClient = (header: string | undefined): string | undefined => {
  if (!header?.startsWith("Basic ")) return undefined;
  const [id] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
  return id ? decodeURIComponent(id) : undefined;
};
