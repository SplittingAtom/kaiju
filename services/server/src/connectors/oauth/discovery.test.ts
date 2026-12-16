import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { FakeOauthServer } from "../../testing/fake-oauth-server.js";
import { kaijuOrigin, obtainClient } from "./client.js";
import { discoverAuthServer, MODERN_PROTOCOL_VERSION } from "./discovery.js";
import type { OauthIo } from "./http.js";
import { createIssuerCache } from "./issuer-cache.js";

/** The discovery probe, DCR's application type and the issuer cache (KOBE-1014). */
const fake = new FakeOauthServer();
let io: OauthIo;
beforeAll(async () => {
  await fake.start();
  io = {
    timeoutMs: 2000,
    policy: {
      allowHttp: true,
      allowedPorts: [fake.port],
      allowedInternalCidrs: [],
      addresses: withTestLoopback(),
      deniedCidrs: [],
      resolve: () => Promise.resolve(["127.0.0.1"]),
    },
  };
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.options = {};
  fake.probes.length = 0;
});

describe("the discovery probe", () => {
  it("is a well-formed modern server/discover request", async () => {
    fake.options = { prmHint: true, probeEra: "modern" };
    const info = await discoverAuthServer(io, fake.mcpUrl);
    expect(info.issuer).toBe(fake.base);
    expect(fake.probes).toHaveLength(1);
    const [probe] = fake.probes;
    expect(probe?.headers["mcp-method"]).toBe("server/discover");
    expect(probe?.headers["mcp-protocol-version"]).toBe(MODERN_PROTOCOL_VERSION);
    expect(probe?.headers.accept).toContain("text/event-stream");
    const body = JSON.parse(probe?.body ?? "") as Record<string, any>;
    expect(body).toMatchObject({ jsonrpc: "2.0", method: "server/discover" });
    expect(body.params._meta["io.modelcontextprotocol/protocolVersion"]).toBe(
      MODERN_PROTOCOL_VERSION,
    );
    expect(probe?.headers.authorization).toBeUndefined();
  });

  it("falls back to a legacy initialize when the server refuses the modern probe", async () => {
    fake.options = { prmHint: true, probeEra: "legacy" };
    const info = await discoverAuthServer(io, fake.mcpUrl);
    expect(info.issuer).toBe(fake.base);
    expect(fake.probes.map((p) => JSON.parse(p.body).method)).toEqual([
      "server/discover",
      "initialize",
    ]);
    expect(fake.probes[1]?.headers["mcp-method"]).toBeUndefined();
  });

  it("keeps the challenge's scope (RFC 6750) for scope selection", async () => {
    fake.options = { prmHint: true, challengeScope: "files:read" };
    expect((await discoverAuthServer(io, fake.mcpUrl)).challengedScope).toBe("files:read");
    fake.options = {};
    expect((await discoverAuthServer(io, fake.mcpUrl)).challengedScope).toBeUndefined();
  });
});

describe("Dynamic Client Registration", () => {
  it("names the application type when CIMD is not offered (D-4)", async () => {
    const info = await discoverAuthServer(io, fake.mcpUrl);
    await obtainClient(io, info, kaijuOrigin("https://kaiju.example.com"));
    expect(fake.registrations.at(-1)).toMatchObject({
      application_type: "web",
      redirect_uris: ["https://kaiju.example.com/v1/connector-grants/oauth/callback"],
    });
  });
  it("uses CIMD instead when the server offers it, registering nothing", async () => {
    fake.options = { cimd: true };
    const before = fake.registrations.length;
    const info = await discoverAuthServer(io, fake.mcpUrl);
    const client = await obtainClient(io, info, kaijuOrigin("https://kaiju.example.com"));
    expect(client.clientId).toBe("https://kaiju.example.com/v1/oauth/client-metadata.json");
    expect(fake.registrations).toHaveLength(before);
  });
});

describe("the issuer cache", () => {
  it("discovers once per TTL and keeps what a sign-in found", async () => {
    let t = 0;
    const cache = createIssuerCache({ ttlMs: 1000, now: () => t });
    const hits = () => fake.hits.filter((h) => h.includes("oauth-authorization-server")).length;
    const start = hits();
    expect(await cache.issuerOf(io, fake.mcpUrl)).toBe(fake.base);
    expect(await cache.issuerOf(io, fake.mcpUrl)).toBe(fake.base);
    expect(hits() - start).toBe(1);
    cache.remember(fake.mcpUrl, "https://other.example");
    expect(await cache.issuerOf(io, fake.mcpUrl)).toBe("https://other.example");
    t = 2000;
    expect(await cache.issuerOf(io, fake.mcpUrl)).toBe(fake.base);
  });
  it("answers unknown, never a guess, when discovery fails or is slow", async () => {
    const cache = createIssuerCache();
    fake.options = { pkce: false };
    expect(await cache.issuerOf(io, fake.mcpUrl)).toBeUndefined();
    const slow = createIssuerCache({ deadlineMs: 1 });
    fake.options = {};
    const unreachable = `http://127.0.0.1:${fake.port}/nowhere`;
    expect(await slow.issuerOf(io, unreachable)).toBeUndefined();
  });
});
