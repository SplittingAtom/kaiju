import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { loadEnvelope } from "@kaiju/db";
import { createInternalApp } from "../routes/internal.js";
import type { TestBrowser } from "../testing/browser.js";
import { FakeOauthServer } from "../testing/fake-oauth-server.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { INTERNAL_KEY, activeSandbox, mcpToken, MCP_VERIFY_KEYS } from "../testing/mcp-fixtures.js";
import { issuerCache } from "./oauth/issuer-cache.js";

/**
 * MCP 2026-07-28 OAuth alignment (KOBE-1014): DCR names its application type, a 403
 * `insufficient_scope` makes the next reconnect ask for the union of scopes, and grants are bound
 * to the issuer that issued them.
 */
const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("expected a value");
  return v;
};
const BASE = "/v1/connector-grants";
const SITE = "/v1/site-credentials";
const team = randomUUID();
const fake = new FakeOauthServer();
/** A second authorization server the connector may move to. */
const other = new FakeOauthServer();
let h: Harness;
let alice: TestBrowser;
let aliceId = "";
let connectorId = "";
let internal: ReturnType<typeof createInternalApp>;

beforeAll(async () => {
  await fake.start();
  await other.start();
  h = await openHarness({
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: {
      allowHttp: true,
      allowedPorts: [fake.port, other.port],
      allowedInternalCidrs: [],
      addresses: withTestLoopback(),
    },
  });
  aliceId = await h.createUser("alice@stepup.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'su', 'su')`, [team]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
    [team, aliceId],
  );
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO connectors (name, url, auth_kind) VALUES ($1, $2, 'oauth') RETURNING id`,
    [`stepup-${randomUUID().slice(0, 6)}`, fake.mcpUrl],
  );
  connectorId = must(rows[0]).id;
  await h.admin.query(
    `INSERT INTO team_connectors (team_id, connector_id, exposure, enabled_by) VALUES ($1, $2, 'all', $3)`,
    [team, connectorId, aliceId],
  );
  alice = await h.signIn("alice@stepup.test");
  expect((await alice.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  alice.team = team;
  internal = createInternalApp({
    internalKey: INTERNAL_KEY,
    mcp: h.deps.mcp,
    auth: {
      db: h.deps.database.db,
      sessionVerifyKeys: MCP_VERIFY_KEYS,
      liveness: { isLive: () => Promise.resolve(true) },
    },
  });
});
afterAll(async () => {
  await h?.close();
  await fake.close();
  await other.close();
});
beforeEach(() => {
  fake.options = {};
  issuerCache.clear();
});

async function connect(base = BASE): Promise<URL> {
  const started = await alice.post(`${base}/${connectorId}/oauth/start`);
  expect(started.status, started.text).toBe(200);
  const url = new URL((started.json as { authorization_url: string }).authorization_url);
  const back = await fake.authorize(url.toString());
  const done = await alice.get(`${BASE}/oauth/callback${back.search}`);
  expect(done.status, done.text).toBe(303);
  return url;
}

async function internalPost(path: string, body?: unknown) {
  const res = await internal.request(`/internal/v1/mcp/connectors/${connectorId}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${INTERNAL_KEY}`,
      "kaiju-sandbox-token": mcpToken({
        sandboxId: await activeSandbox(h.admin, team, aliceId),
        teamId: team,
        userId: aliceId,
      }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, text: await res.text() };
}

const listed = async (base = BASE) => {
  const res = await alice.get(base);
  const json = res.json as Record<string, { connector_id: string; more_access: boolean }[]>;
  return (json.grants ?? json.credentials ?? []).find((g) => g.connector_id === connectorId);
};

describe("Dynamic Client Registration (D-4)", () => {
  it("registers with application_type web when the server offers no CIMD", async () => {
    await connect();
    expect(fake.registrations.at(-1)).toMatchObject({ application_type: "web" });
  });
});

describe("step-up on 403 insufficient_scope", () => {
  it("keeps the challenged scope, shows it needs more access, and reconnects with the union", async () => {
    fake.options = { prmScopes: ["tools"] };
    await connect();
    expect((await listed())?.more_access).toBe(false);
    const reported = await internalPost("/step-up", {
      source: "member",
      scope: "issues:write tools",
    });
    expect(reported.status, reported.text).toBe(204);
    expect((await listed())?.more_access).toBe(true);
    // The audit log and the listing carry no token; the scope names are not secret.
    const again = await connect();
    expect(again.searchParams.get("scope")).toBe("tools issues:write");
    expect((await listed())?.more_access).toBe(false);
  });

  it("refuses a malformed report and answers not_connected without an OAuth grant", async () => {
    expect((await internalPost("/step-up", { source: "member", scope: 'a"b' })).status).toBe(400);
    expect((await internalPost("/step-up", { source: "site", scope: "a" })).status).toBe(400);
    expect((await alice.delete(`${BASE}/${connectorId}`)).status).toBe(204);
    expect((await internalPost("/step-up", { source: "member", scope: "a" })).status).toBe(404);
  });

  it("records it on the member's Site sign-in when that served the call", async () => {
    await connect(SITE);
    expect(
      (await internalPost("/step-up", { source: "member_site", scope: "files:read" })).status,
    ).toBe(204);
    expect((await listed(SITE))?.more_access).toBe(true);
    const again = await connect(SITE);
    expect(again.searchParams.get("scope")).toBe("tools files:read");
    expect((await listed(SITE))?.more_access).toBe(false);
    expect((await alice.delete(`${SITE}/${connectorId}`)).status).toBe(204);
  });
});

describe("grants bound to their issuer", () => {
  it("does not mix a previous issuer's scopes into a sign-in at another", async () => {
    await connect();
    await internalPost("/step-up", { source: "member", scope: "old:scope" });
    fake.options = { prmAuthServer: other.base };
    const started = await alice.post(`${BASE}/${connectorId}/oauth/start`);
    expect(started.status, started.text).toBe(200);
    const url = new URL((started.json as { authorization_url: string }).authorization_url);
    expect(url.origin).toBe(other.base);
    expect(url.searchParams.get("scope")).toBe("tools");
  });

  it("never spends a refresh token once the connector names another issuer", async () => {
    await connect();
    await h.admin.query(
      `UPDATE connector_grants SET expires_at = now() - interval '1 minute' WHERE connector_id = $1`,
      [connectorId],
    );
    const before = fake.refreshRequests.length;
    fake.options = { prmAuthServer: other.base };
    // The sign-in's own discovery is kept for a while (ISSUER_TTL_MS); this is after it ran out.
    issuerCache.clear();
    expect((await internalPost("/grant")).status).toBe(404);
    expect(fake.refreshRequests.length).toBe(before);
    expect(other.tokenRequests).toHaveLength(0);
    const { rows } = await h.admin.query<{ target: { reason: string } }>(
      `SELECT target FROM audit_log WHERE action = 'mcp.grant.refresh_failed' ORDER BY at DESC LIMIT 1`,
    );
    expect(rows[0]?.target.reason).toBe("issuer_changed");
  });

  it("still refreshes at the issuer that issued the grant", async () => {
    await connect();
    await h.admin.query(
      `UPDATE connector_grants SET expires_at = now() - interval '1 minute' WHERE connector_id = $1`,
      [connectorId],
    );
    const before = fake.refreshRequests.length;
    expect((await internalPost("/grant")).status).toBe(200);
    expect(fake.refreshRequests.length).toBe(before + 1);
  });
});
