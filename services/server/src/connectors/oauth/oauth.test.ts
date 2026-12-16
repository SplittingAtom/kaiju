import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadEnvelope } from "@kaiju/db";
import {
  authorizationUrl,
  clientMetadataDocument,
  kaijuOrigin,
  MAX_SCOPES,
  obtainClient,
  scopesToRequest,
  scopeUnion,
} from "./client.js";
import { bearerChallenge, sameUrl, wellKnown, type AuthServerInfo } from "./discovery.js";
import type { OauthIo } from "./http.js";
import { challengeOf, newVerifier } from "./pkce.js";
import { openState, sealState, STATE_TTL_MS } from "./state.js";

const loaded = loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) });
if (!loaded) throw new Error("envelope not loaded");
const envelope = loaded;
const info: AuthServerInfo = {
  resource: "https://mcp.example.com/mcp",
  scopes: [],
  challengedScope: undefined,
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  registrationEndpoint: undefined,
  cimd: true,
  issParameterSupported: true,
  tokenAuthMethods: ["none"],
};
const io: OauthIo = {
  policy: {} as never,
  timeoutMs: 1000,
};

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B vector", () => {
    expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
  it("makes distinct 43-character verifiers", () => {
    const [a, b] = [newVerifier(), newVerifier()];
    expect(a).toHaveLength(43);
    expect(a).not.toBe(b);
  });
});

describe("client identity", () => {
  it("uses the metadata document URL as client_id over https when the server supports CIMD", async () => {
    const kaiju = kaijuOrigin("https://kaiju.example.com/");
    expect(await obtainClient(io, info, kaiju)).toEqual({
      clientId: "https://kaiju.example.com/v1/oauth/client-metadata.json",
      clientSecret: undefined,
    });
    expect(clientMetadataDocument(kaiju)).toMatchObject({
      client_id: kaiju.clientMetadataUrl,
      redirect_uris: ["https://kaiju.example.com/v1/connector-grants/oauth/callback"],
    });
  });
  it("needs registration when CIMD cannot be used", async () => {
    await expect(
      obtainClient(io, { ...info, cimd: false }, kaijuOrigin("https://kaiju.example.com")),
    ).rejects.toMatchObject({ code: "oauth_unsupported" });
    await expect(obtainClient(io, info, kaijuOrigin("http://kaiju.test"))).rejects.toMatchObject({
      code: "oauth_unsupported",
    });
  });
});

describe("discovery URLs", () => {
  it("inserts the well-known segment between host and path (RFC 8615)", () => {
    expect(wellKnown("https://h.example/a/mcp", "oauth-protected-resource")).toBe(
      "https://h.example/.well-known/oauth-protected-resource/a/mcp",
    );
    expect(wellKnown("https://h.example/", "oauth-authorization-server")).toBe(
      "https://h.example/.well-known/oauth-authorization-server",
    );
  });
  it("compares resources by origin and path", () => {
    expect(sameUrl("https://h.example/mcp/", "https://h.example/mcp")).toBe(true);
    expect(sameUrl("https://h.example/mcp", "https://evil.example/mcp")).toBe(false);
  });
});

describe("flow state", () => {
  const subject = { teamId: randomUUID(), userId: randomUUID(), connectorId: randomUUID() };
  const payload = {
    verifier: newVerifier(),
    resource: info.resource,
    issuer: info.issuer,
    issRequired: true,
    tokenEndpoint: info.tokenEndpoint,
    clientId: "c",
  };
  const now = new Date("2026-10-09T12:00:00Z");

  it("opens for its user and holds no readable verifier", () => {
    const state = sealState(envelope, subject, payload, now);
    expect(state).not.toContain(payload.verifier);
    expect(openState(envelope, state, subject.userId, now).payload.verifier).toBe(payload.verifier);
  });
  it.each([
    ["another user", (s: string) => [s, randomUUID()] as const],
    ["a tampered state", (s: string) => [`${s}A`, subject.userId] as const],
    [
      "a swapped connector",
      (s: string) => [s.replace(subject.connectorId, randomUUID()), subject.userId] as const,
    ],
    [
      "a swapped team",
      (s: string) => [s.replace(subject.teamId, randomUUID()), subject.userId] as const,
    ],
    ["garbage", () => ["nonsense", subject.userId] as const],
  ])("refuses %s", (_n, mutate) => {
    const [state, user] = mutate(sealState(envelope, subject, payload, now));
    expect(() => openState(envelope, state, user, now)).toThrow("invalid_state");
  });
  it("expires", () => {
    const state = sealState(envelope, subject, payload, now);
    const later = new Date(now.getTime() + STATE_TTL_MS + 1);
    expect(() => openState(envelope, state, subject.userId, later)).toThrow("invalid_state");
  });
});

describe("authorization endpoint", () => {
  const base = {
    client: { clientId: "c", clientSecret: undefined },
    redirectUri: "https://kaiju.example.com/cb",
    state: "s",
    verifier: newVerifier(),
    scopes: [] as string[],
  };
  it("requires https unless the operator allows http", () => {
    const http = { ...info, authorizationEndpoint: "http://auth.example.com/authorize" };
    expect(() => authorizationUrl({ ...base, info: http, allowHttp: false })).toThrow(
      "oauth_unsupported",
    );
    expect(authorizationUrl({ ...base, info: http, allowHttp: true })).toContain("code_challenge=");
    expect(authorizationUrl({ ...base, info, allowHttp: false })).toContain("response_type=code");
  });
});

describe("Bearer challenges (RFC 6750)", () => {
  it("reads quoted and token auth-params, names lowercased", () => {
    expect(
      bearerChallenge(
        'Bearer realm="x", error="insufficient_scope", SCOPE="files:read files:write", resource_metadata="https://h/.well-known/p"',
      ),
    ).toEqual({
      realm: "x",
      error: "insufficient_scope",
      scope: "files:read files:write",
      resource_metadata: "https://h/.well-known/p",
    });
    expect(bearerChallenge('Basic realm="a", Bearer error=invalid_token')).toEqual({
      error: "invalid_token",
    });
  });
  it("answers nothing for no Bearer challenge or an oversized header, and never throws", () => {
    expect(bearerChallenge(undefined)).toEqual({});
    expect(bearerChallenge('Basic realm="a"')).toEqual({});
    expect(bearerChallenge(`Bearer scope="${"a".repeat(9000)}"`)).toEqual({});
    expect(() => bearerChallenge('Bearer scope="unterminated, x=')).not.toThrow();
  });
});

describe("scope selection and step-up (KOBE-1014)", () => {
  it("keeps each scope-token once, in order, and drops anything else", () => {
    expect(scopeUnion("a b", ["b", "c"], undefined, 'd"q e')).toEqual(["a", "b", "c", "e"]);
    expect(scopeUnion(Array.from({ length: 100 }, (_, i) => `s${i}`))).toHaveLength(MAX_SCOPES);
  });
  it("asks for the challenge's scope first, else scopes_supported", () => {
    expect(scopesToRequest({ ...info, scopes: ["all"] }, undefined)).toEqual(["all"]);
    expect(
      scopesToRequest({ ...info, scopes: ["all"], challengedScope: "read" }, undefined),
    ).toEqual(["read"]);
  });
  it("adds the previous grant's and the step-up scopes for the same issuer only", () => {
    const previous = { issuer: info.issuer, scope: "read", stepUpScope: "write admin" };
    expect(scopesToRequest({ ...info, scopes: ["read"] }, previous)).toEqual([
      "read",
      "write",
      "admin",
    ]);
    expect(
      scopesToRequest({ ...info, scopes: ["read"] }, { ...previous, issuer: "https://other" }),
    ).toEqual(["read"]);
  });
  it("puts the chosen scopes on the authorization URL", () => {
    const url = new URL(
      authorizationUrl({
        info,
        scopes: ["read", "write"],
        client: { clientId: "c", clientSecret: undefined },
        redirectUri: "https://kaiju.example.com/cb",
        state: "s",
        verifier: newVerifier(),
        allowHttp: false,
      }),
    );
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.get("resource")).toBe(info.resource);
  });
});
