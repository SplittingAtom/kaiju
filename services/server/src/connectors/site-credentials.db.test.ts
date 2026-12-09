import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnvelope, sql, withTeam } from "@kaiju/db";
import { credentialFor, loadTeamConnector } from "../mcp/catalog.js";
import { createInternalApp } from "../routes/internal.js";
import { loadUserCredentialFacts } from "../runs/run-mcp.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { INTERNAL_KEY, mcpToken, activeSandbox, MCP_VERIFY_KEYS } from "../testing/mcp-fixtures.js";
import { deleteDeactivatedUserGrants } from "./grant-departures.js";
import { adminProbeGrant, dropConnectorGrants, storeGrant } from "./grants.js";
import { serializeOauthBundle } from "./oauth/bundle.js";
import { runWithAuditContext } from "../audit/context.js";
import { loadSiteCredentialFacts } from "./site-credential-store.js";

/**
 * Site-level member credentials (KOBE-934, docs/specs/site-member-credentials.md): set once in My
 * connectors, used in every Workspace that enables the connector (ac-2); never served to another
 * member and never readable by an admin (ac-3); Workspace grant > Site credential, the Workspace
 * switch, deactivation and connector changes (ac-4); audited in the Site log without the secret.
 */
const KEY = "sk-site-AbCdEf0123456789XyZ";
const KEY2 = "sk-site-Second0123456789Qq";
const TEAM_KEY = "sk-team-Workspace0123456789";
const BASE = "/v1/site-credentials";
const teamT = randomUUID();
const teamU = randomUUID();
const teamV = randomUUID();
let h: Harness;
let alice: TestBrowser;
let bob: TestBrowser;
let aliceId = "";
let bobId = "";
let keyed = "";
let siteMode = "";
let notEnabled = "";
let internal: ReturnType<typeof createInternalApp>;

function envelope() {
  const loaded = loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) });
  if (!loaded) throw new Error("envelope not loaded");
  return loaded;
}

async function connector(
  name: string,
  enableFor: string[],
  source = "member",
  authKind = "api_key",
): Promise<string> {
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO connectors (name, url, auth_kind, credential_source)
     VALUES ($1, 'https://mcp.example.com/mcp', $3, $2) RETURNING id`,
    [`${name}-${randomUUID().slice(0, 6)}`, source, authKind],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error("connector insert returned nothing");
  for (const team of enableFor) {
    await h.admin.query(
      `INSERT INTO team_connectors (team_id, connector_id, exposure, enabled_by) VALUES ($1, $2, 'all', $3)`,
      [team, id, aliceId],
    );
  }
  return id;
}

beforeAll(async () => {
  h = await openHarness({ envelope: envelope() });
  aliceId = await h.createUser("alice@site-cred.test");
  bobId = await h.createUser("bob@site-cred.test");
  for (const [id, slug] of [
    [teamT, "st"],
    [teamU, "su"],
    [teamV, "sv"],
  ] as const) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [id, slug]);
  }
  for (const [team, user, role] of [
    [teamT, aliceId, "member"],
    [teamT, bobId, "team_admin"],
    [teamU, aliceId, "member"],
    [teamV, aliceId, "member"],
  ] as const) {
    await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      team,
      user,
      role,
    ]);
  }
  keyed = await connector("keyed", [teamT, teamU]);
  siteMode = await connector("sitewide", [teamT], "site");
  notEnabled = await connector("elsewhere", []);
  alice = await h.signIn("alice@site-cred.test");
  bob = await h.signIn("bob@site-cred.test");
  for (const who of [alice, bob]) {
    expect((await who.put("/v1/me/teams/active", { teamId: teamT })).status).toBe(200);
    who.team = teamT;
  }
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
});

const reveal = async (team: string, user: string, connectorId: string) => {
  const token = mcpToken({
    sandboxId: await activeSandbox(h.admin, team, user),
    teamId: team,
    userId: user,
  });
  const res = await internal.request(`/internal/v1/mcp/connectors/${connectorId}/grant`, {
    method: "POST",
    headers: { authorization: `Bearer ${INTERNAL_KEY}`, "kaiju-sandbox-token": token },
  });
  return { status: res.status, body: res.status === 200 ? JSON.parse(await res.text()) : null };
};

/** Site facts as the callers read them: before the team transaction, in the member's own. */
const siteFactsOf = new Map<string, Awaited<ReturnType<typeof loadSiteCredentialFacts>>>();
const readFacts = async (...users: string[]) => {
  for (const u of users) siteFactsOf.set(u, await loadSiteCredentialFacts(h.deps.database.db, u));
};

const siteAudit = async () =>
  (
    await h.admin.query<{ action: string; team_id: string | null; target: unknown }>(
      `SELECT action, team_id, target FROM audit_log WHERE action LIKE 'mcp.site_credential.%' ORDER BY seq`,
    )
  ).rows;

describe("setting a Site credential once (ac-2)", () => {
  it("stores it sealed, returns only a masked hint, and audits it in the Site log", async () => {
    const res = await alice.put(`${BASE}/${keyed}`, { api_key: KEY });
    expect(res.status, res.text).toBe(201);
    expect(res.json).toMatchObject({
      credential: { connector_id: keyed, hint: `••••${KEY.slice(-4)}`, kind: "api_key" },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.text).not.toContain(KEY);
    const { rows } = await h.admin.query(`SELECT * FROM member_connector_credentials`);
    expect(rows).toHaveLength(1);
    expect(rows[0].sealed).toMatch(/^e1\./);
    expect(JSON.stringify(rows)).not.toContain(KEY);
    const audit = await siteAudit();
    expect(audit).toEqual([
      {
        action: "mcp.site_credential.added",
        team_id: null,
        target: { connectorId: keyed, name: expect.any(String), kind: "api_key" },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain(KEY.slice(-4));
  });

  it("is used in every Workspace that enables the connector", async () => {
    for (const team of [teamT, teamU]) {
      const served = await reveal(team, aliceId, keyed);
      expect(served.body).toEqual({ kind: "api_key", api_key: KEY, source: "member_site" });
    }
    await readFacts(aliceId);
    const facts = await withTeam(h.deps.database.db, teamU, (tx) =>
      loadUserCredentialFacts(tx, teamU, aliceId, siteFactsOf.get(aliceId) ?? []),
    );
    expect(facts.facts).toEqual([
      { connectorId: keyed, kind: "api_key", expiresAt: null, source: "member_site" },
    ]);
  });

  it("lists the member's own and replaces it (200)", async () => {
    const list = await alice.get(BASE);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(KEY);
    expect((list.json as { credentials: unknown[] }).credentials).toHaveLength(1);
    expect((await bob.get(BASE)).json).toEqual({ credentials: [] });
    const res = await alice.put(`${BASE}/${keyed}`, { api_key: KEY2 });
    expect(res.status).toBe(200);
    expect((await reveal(teamU, aliceId, keyed)).body.api_key).toBe(KEY2);
    expect((await siteAudit()).at(-1)?.action).toBe("mcp.site_credential.replaced");
  });

  it("refuses connectors none of the member's Workspaces enable, site-mode ones, bad bodies", async () => {
    expect((await alice.put(`${BASE}/${notEnabled}`, { api_key: KEY })).status).toBe(404);
    expect((await alice.put(`${BASE}/${randomUUID()}`, { api_key: KEY })).status).toBe(404);
    expect((await alice.put(`${BASE}/${siteMode}`, { api_key: KEY })).status).toBe(409);
    expect((await alice.put(`${BASE}/${keyed}`, { api_key: "short" })).status).toBe(400);
    expect((await h.browser().put(`${BASE}/${keyed}`, { api_key: KEY })).status).toBe(401);
  });
});

describe("nobody else can read or use it (ac-3)", () => {
  it("never serves it to another member of the same Workspace, a Workspace admin", async () => {
    expect((await reveal(teamT, bobId, keyed)).status).toBe(404);
    await readFacts(bobId);
    const facts = await withTeam(h.deps.database.db, teamT, (tx) =>
      loadUserCredentialFacts(tx, teamT, bobId, siteFactsOf.get(bobId) ?? []),
    );
    expect(facts.facts).toEqual([]);
    expect((await bob.delete(`${BASE}/${keyed}`)).status).toBe(404);
    expect((await alice.get(BASE)).json).toMatchObject({ credentials: [{ connector_id: keyed }] });
  });

  it("is not visible to the app role in a team transaction or without the member set", async () => {
    const pool = h.deps.database.pool;
    expect(
      (await pool.query(`SELECT count(*)::int AS n FROM member_connector_credentials`)).rows,
    ).toEqual([{ n: 0 }]);
    const n = await withTeam(h.deps.database.db, teamT, async (tx) => {
      const r = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM member_connector_credentials`,
      );
      return r.rows[0]?.n;
    });
    expect(n).toBe(0);
  });
});

describe("precedence and the Workspace switch (ac-4)", () => {
  it("prefers the member's Workspace credential", async () => {
    expect((await alice.put(`/v1/connector-grants/${keyed}`, { api_key: TEAM_KEY })).status).toBe(
      201,
    );
    expect((await reveal(teamT, aliceId, keyed)).body).toEqual({
      kind: "api_key",
      api_key: TEAM_KEY,
      source: "member",
    });
    expect((await reveal(teamU, aliceId, keyed)).body.source).toBe("member_site");
    const used = async (teamId: string, userId: string) => {
      const c = await loadTeamConnector(h.deps.database.db, teamId, keyed, userId);
      if (!c) throw new Error("connector not enabled");
      return credentialFor(h.deps.database.db, { teamId, userId }, c);
    };
    expect(await used(teamT, aliceId)).toBe("member");
    expect(await used(teamU, aliceId)).toBe("member_site");
    // Review of #891: the switch alone is not a Site credential.
    expect(await used(teamT, bobId)).toBe("member");
    expect((await alice.delete(`/v1/connector-grants/${keyed}`)).status).toBe(204);
  });

  it("switch off: a Workspace credential is needed, with no fallback", async () => {
    expect(
      (await alice.put(`/v1/team/connectors/${keyed}/member-site-credentials`, { enabled: false }))
        .status,
    ).toBe(403);
    const off = await bob.put(`/v1/team/connectors/${keyed}/member-site-credentials`, {
      enabled: false,
    });
    expect(off.status, off.text).toBe(200);
    expect(off.json).toMatchObject({ connector: { id: keyed, member_site_credentials: false } });
    expect((await reveal(teamT, aliceId, keyed)).status).toBe(404);
    await readFacts(aliceId);
    const facts = await withTeam(h.deps.database.db, teamT, (tx) =>
      loadUserCredentialFacts(tx, teamT, aliceId, siteFactsOf.get(aliceId) ?? []),
    );
    expect(facts.facts).toEqual([]);
    expect([...facts.workspaceRequired]).toEqual([keyed]);
    // Still used in the other Workspace.
    expect((await reveal(teamU, aliceId, keyed)).body.source).toBe("member_site");
    const { rows } = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.team_changed' AND team_id = $1 ORDER BY seq DESC LIMIT 1`,
      [teamT],
    );
    expect(rows[0]?.target).toMatchObject({
      change: "member_site_credentials",
      memberSiteCredentials: false,
    });
    expect(
      (await bob.put(`/v1/team/connectors/${keyed}/member-site-credentials`, { enabled: true }))
        .status,
    ).toBe(200);
    expect((await reveal(teamT, aliceId, keyed)).body.source).toBe("member_site");
  });
});

describe("promoting a Workspace credential (decision 7)", () => {
  it("copies it re-sealed, keeps the Workspace copy, refuses when one exists", async () => {
    expect((await alice.delete(`${BASE}/${keyed}`)).status).toBe(204);
    expect((await alice.post(`${BASE}/${keyed}/promote`, {})).status).toBe(404);
    expect((await alice.put(`/v1/connector-grants/${keyed}`, { api_key: TEAM_KEY })).status).toBe(
      201,
    );
    const res = await alice.post(`${BASE}/${keyed}/promote`, {});
    expect(res.status, res.text).toBe(201);
    expect(res.json).toMatchObject({ moved: false });
    expect(res.text).not.toContain(TEAM_KEY);
    expect((await reveal(teamU, aliceId, keyed)).body).toEqual({
      kind: "api_key",
      api_key: TEAM_KEY,
      source: "member_site",
    });
    expect((await reveal(teamT, aliceId, keyed)).body.source).toBe("member");
    expect((await siteAudit()).at(-1)).toMatchObject({
      action: "mcp.site_credential.added",
      target: { reason: "promoted" },
    });
    expect((await alice.post(`${BASE}/${keyed}/promote`, {})).status).toBe(409);
    expect((await alice.delete(`/v1/connector-grants/${keyed}`)).status).toBe(204);
  });
});

describe("a Site admin cannot use another member's Site credential (ac-3, review of #891)", () => {
  it("is not served to a Site admin in the same Workspace nor used for their probes", async () => {
    const adminId = await h.createUser("admin@site-cred.test", "admin");
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
      [teamT, adminId],
    );
    expect((await reveal(teamT, adminId, keyed)).status).toBe(404);
    expect(
      await adminProbeGrant(h.deps.database.db, h.deps.envelope, adminId, keyed, "api_key"),
    ).toBeUndefined();
    const admin = await h.signIn("admin@site-cred.test");
    expect((await admin.put("/v1/me/teams/active", { teamId: teamT })).status).toBe(200);
    admin.team = teamT;
    expect((await admin.get(BASE)).json).toEqual({ credentials: [] });
    expect((await admin.delete(`${BASE}/${keyed}`)).status).toBe(404);
    expect((await reveal(teamT, aliceId, keyed)).body.source).toBe("member_site");
  });
});

describe("no pool starvation (review of #891)", () => {
  it("serves more concurrent run starts and connector lists than the main pool has connections", async () => {
    const input = (i: number) => ({
      teamId: teamT,
      ownerUserId: aliceId,
      threadId: randomUUID(),
      runId: randomUUID(),
      trigger: "user" as const,
      agentScope: null,
      agentId: null,
      agentVersion: null,
      approvalMode: "ask-on-write" as const,
      ...(i < 0 ? { skillEval: true as const } : {}),
    });
    const many = 3 * 10; // three times the main pool (DEFAULT_POOL_MAX)
    const started = Date.now();
    const results = await Promise.all([
      ...Array.from({ length: many }, (_, i) =>
        withTeam(h.deps.database.db, teamT, (tx) => h.deps.runAgents.resolve(tx, input(i))),
      ),
      ...Array.from({ length: many }, () => alice.get("/v1/threads/connectors")),
    ]);
    expect(results).toHaveLength(2 * many);
    expect(results.slice(many).every((r) => (r as { status: number }).status === 200)).toBe(true);
    // A starved pool waits for its 10 s acquire timeout; this must finish well before.
    expect(Date.now() - started).toBeLessThan(8_000);
  });
});

describe("promoting an OAuth sign-in moves it (review of #891, Chris 2026-12-09)", () => {
  it("stores it at Site level and removes the Workspace grant, audited", async () => {
    const oauth = await connector("signin", [teamT, teamU], "member", "oauth");
    const env = h.deps.envelope;
    if (!env) throw new Error("no envelope");
    const stored = await runWithAuditContext(
      { actor: { kind: "user", id: aliceId }, ip: null, userAgent: null },
      () =>
        storeGrant(
          h.deps.database.db,
          env,
          { teamId: teamT, userId: aliceId, connectorId: oauth },
          {
            kind: "oauth",
            hint: "••••",
            resource: "https://mcp.example.com/mcp",
            expiresAt: new Date(Date.now() + 3600_000),
            plaintext: serializeOauthBundle({
              access_token: "at-workspace",
              refresh_token: "rt-workspace",
              client_id: "c",
              token_endpoint: "https://auth.example.com/token",
              issuer: "https://auth.example.com",
              resource: "https://mcp.example.com/mcp",
            }),
          },
        ),
    );
    expect(stored.ok).toBe(true);
    const res = await alice.post(`${BASE}/${oauth}/promote`, {});
    expect(res.status, res.text).toBe(201);
    expect(res.json).toMatchObject({ moved: true, credential: { kind: "oauth" } });
    const { rows } = await h.admin.query(
      `SELECT count(*)::int AS n FROM connector_grants WHERE connector_id = $1`,
      [oauth],
    );
    expect(rows).toEqual([{ n: 0 }]);
    expect((await reveal(teamU, aliceId, oauth)).body).toEqual({
      kind: "oauth",
      access_token: "at-workspace",
      source: "member_site",
    });
    const removed = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'mcp.grant.removed' AND team_id = $1 ORDER BY seq DESC LIMIT 1`,
      [teamT],
    );
    expect(removed.rows[0]?.target).toMatchObject({ connectorId: oauth, reason: "moved_to_site" });
    // Promoting again while the Site credential exists is refused, whatever is in the Workspace.
    expect((await alice.post(`${BASE}/${oauth}/promote`, {})).status).toBe(404);
    expect((await alice.delete(`${BASE}/${oauth}`)).status).toBe(204);
  });
});

describe("promote recovery and races (re-review of #891)", () => {
  const bundle = (token: string) =>
    serializeOauthBundle({
      access_token: token,
      refresh_token: `rt-${token}`,
      client_id: "c",
      token_endpoint: "https://auth.example.com/token",
      issuer: "https://auth.example.com",
      resource: "https://mcp.example.com/mcp",
    });
  const grantOauth = (connectorId: string, token: string) => {
    const env = h.deps.envelope;
    if (!env) throw new Error("no envelope");
    return runWithAuditContext(
      { actor: { kind: "user", id: aliceId }, ip: null, userAgent: null },
      () =>
        storeGrant(
          h.deps.database.db,
          env,
          { teamId: teamT, userId: aliceId, connectorId },
          {
            kind: "oauth",
            hint: "••••",
            resource: "https://mcp.example.com/mcp",
            expiresAt: new Date(Date.now() + 3600_000),
            plaintext: bundle(token),
          },
        ),
    );
  };
  const grantCount = async (connectorId: string) =>
    (
      await h.admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM connector_grants WHERE connector_id = $1`,
        [connectorId],
      )
    ).rows[0]?.n;

  it("an OAuth promote whose Workspace delete never happened finishes the move when re-run", async () => {
    const oauth = await connector("halfdone", [teamT], "member", "oauth");
    expect((await grantOauth(oauth, "at-half")).ok).toBe(true);
    // Half done: the Site row committed, the Workspace delete did not (simulated: copy it back).
    expect((await alice.post(`${BASE}/${oauth}/promote`, {})).status).toBe(201);
    expect((await grantOauth(oauth, "at-half")).ok).toBe(true);
    expect(await grantCount(oauth)).toBe(1);
    const again = await alice.post(`${BASE}/${oauth}/promote`, {});
    expect(again.status, again.text).toBe(201);
    expect(again.json).toMatchObject({ moved: true, credential: { connector_id: oauth } });
    expect(await grantCount(oauth)).toBe(0);
    expect((await reveal(teamT, aliceId, oauth)).body.source).toBe("member_site");
    expect((await alice.delete(`${BASE}/${oauth}`)).status).toBe(204);
  });

  it("two concurrent promotes leave one Site credential and one added row", async () => {
    const racy = await connector("racy", [teamT]);
    expect((await alice.put(`/v1/connector-grants/${racy}`, { api_key: TEAM_KEY })).status).toBe(
      201,
    );
    const before = (await siteAudit()).length;
    const results = await Promise.all([
      alice.post(`${BASE}/${racy}/promote`, {}),
      alice.post(`${BASE}/${racy}/promote`, {}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const { rows } = await h.admin.query(
      `SELECT count(*)::int AS n FROM member_connector_credentials WHERE connector_id = $1`,
      [racy],
    );
    expect(rows).toEqual([{ n: 1 }]);
    const added = (await siteAudit())
      .slice(before)
      .filter((r) => (r.target as { connectorId?: string }).connectorId === racy);
    expect(added).toEqual([
      expect.objectContaining({
        action: "mcp.site_credential.added",
        target: expect.objectContaining({ reason: "promoted" }),
      }),
    ]);
    expect(await grantCount(racy)).toBe(1);
    expect((await alice.delete(`${BASE}/${racy}`)).status).toBe(204);
    expect((await alice.delete(`/v1/connector-grants/${racy}`)).status).toBe(204);
  });
});

describe("lifecycle (decision 4)", () => {
  it("survives leaving a Workspace", async () => {
    await h.admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [
      teamU,
      aliceId,
    ]);
    expect((await alice.get(BASE)).json).toMatchObject({ credentials: [{ connector_id: keyed }] });
    expect((await reveal(teamT, aliceId, keyed)).body.source).toBe("member_site");
  });

  it("stops counting at once when the URL changes, and the connector change deletes it", async () => {
    await h.admin.query(
      `UPDATE connectors SET url = 'https://other.example.com/mcp' WHERE id = $1`,
      [keyed],
    );
    expect((await reveal(teamT, aliceId, keyed)).status).toBe(404);
    expect(await dropConnectorGrants(h.deps.database.db, keyed, "keyed")).toBe(1);
    expect((await alice.get(BASE)).json).toEqual({ credentials: [] });
    expect((await siteAudit()).at(-1)).toMatchObject({
      action: "mcp.site_credential.removed",
      target: { userId: aliceId, reason: "connector_changed" },
    });
  });

  it("is deleted on deactivation", async () => {
    expect((await alice.put(`${BASE}/${keyed}`, { api_key: KEY })).status).toBe(201);
    await h.admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [aliceId]);
    expect(await deleteDeactivatedUserGrants(h.deps.database.db, aliceId)).toBeGreaterThan(0);
    const { rows } = await h.admin.query(
      `SELECT count(*)::int AS n FROM member_connector_credentials WHERE user_id = $1`,
      [aliceId],
    );
    expect(rows).toEqual([{ n: 0 }]);
    expect((await siteAudit()).at(-1)).toMatchObject({
      action: "mcp.site_credential.removed",
      target: { userId: aliceId, reason: "deactivated" },
    });
    await h.admin.query(`UPDATE users SET deactivated_at = NULL WHERE id = $1`, [aliceId]);
  });
});
