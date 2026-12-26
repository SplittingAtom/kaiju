import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ProbeResult, ResourceProbeAnswer, ResourceProbeCall } from "./probe.js";
import { refreshConnector } from "./refresh.js";
import { enableConnector, registerConnector } from "../testing/mcp-fixtures.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing");
  return value;
}

/**
 * KOBE-1119 (RS-1): connector resource templates are listed and pinned by the refresh, disabled on
 * drift until approved again, approved or disabled by hash by a Site admin; the Site switch is off
 * by default, each Workspace's on by default and only its own admin can change it; the read cap
 * is a Site setting within the chart's ceiling. Every step is audited without URIs or content.
 */
const SITE = "/v1/site/connectors";
const TEAM = "/v1/connector-resources";
const teamA = randomUUID();
const teamB = randomUUID();
const slug = () => `cr-${randomUUID().slice(0, 12)}`;

let h: Harness;
let adminId = "";
let root: TestBrowser;
let wsAdmin: TestBrowser;
let member: TestBrowser;
let other: TestBrowser;
const up: {
  templates: Record<string, unknown>[];
  count: number;
  templatesAnswer?: ResourceProbeAnswer | undefined;
  calls: ResourceProbeCall[];
} = { templates: [], count: 0, calls: [] };

const table = (description = "One table") => ({
  uriTemplate: "db://tables/{table}",
  name: "table",
  description,
  _meta: { x: 1 },
});

beforeAll(async () => {
  h = await openHarness({
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async (): Promise<ProbeResult> => ({ ok: true, tools: [] }),
      resources: async (_url, _secret, _id, _kind, call): Promise<ResourceProbeAnswer> => {
        up.calls.push(call);
        if (call.method === "resources/list") return { ok: true, count: up.count };
        return up.templatesAnswer ?? { ok: true, templates: up.templates };
      },
    },
  });
  await h.createUser("root@resources.test", "admin");
  adminId = await h.createUser("wa@resources.test");
  const memberId = await h.createUser("wm@resources.test");
  const otherId = await h.createUser("wo@resources.test");
  for (const t of [teamA, teamB]) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [t, slug()]);
  }
  for (const [t, u, role] of [
    [teamA, adminId, "team_admin"],
    [teamA, memberId, "member"],
    [teamB, otherId, "team_admin"],
  ] as const) {
    await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      t,
      u,
      role,
    ]);
  }
  root = await h.signIn("root@resources.test");
  wsAdmin = await h.signIn("wa@resources.test");
  member = await h.signIn("wm@resources.test");
  other = await h.signIn("wo@resources.test");
  wsAdmin.team = teamA;
  member.team = teamA;
  other.team = teamB;
  for (const [b, t] of [
    [wsAdmin, teamA],
    [member, teamA],
    [other, teamB],
  ] as const) {
    expect((await b.put("/v1/me/teams/active", { teamId: t })).status).toBe(200);
  }
});
afterAll(async () => {
  await h?.close();
});
beforeEach(() => {
  up.templates = [table()];
  up.count = 37;
  up.templatesAnswer = undefined;
  up.calls.length = 0;
});

const db = () => h.deps.database.db;
const refresh = (id: string) => refreshConnector(db(), h.deps.connectorProbe, id);

async function connector(): Promise<string> {
  const c = await registerConnector(h.admin, { name: `rs-${randomUUID().slice(0, 8)}`, tools: [] });
  await h.admin.query(`UPDATE connectors SET tools_hash = $2 WHERE id = $1`, [
    c.id,
    "a".repeat(64),
  ]);
  await enableConnector(h.admin, teamA, c.id, adminId);
  return c.id;
}

const audits = async (action: string, connectorId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown>; team_id: string | null }>(
      `SELECT target, team_id FROM audit_log WHERE action = $1 AND target->>'connectorId' = $2 ORDER BY id`,
      [action, connectorId],
    )
  ).rows;

interface ReviewBody {
  enabled: boolean;
  listed: number | null;
  skipped: string | null;
  templates: {
    id: string;
    state: string;
    hash: string;
    definition: Record<string, unknown> | null;
    definition_text: string | null;
    proposed: { hash: string; definition: Record<string, unknown>; definition_text: string } | null;
  }[];
}
const review = async (id: string) => (await root.get(`${SITE}/${id}/resources`)).json as ReviewBody;

async function approve(id: string) {
  const t = must((await review(id)).templates[0]);
  return root.post(`${SITE}/${id}/resource-templates/review`, {
    template_id: t.id,
    hash: t.proposed?.hash ?? t.hash,
    decision: "approve",
  });
}

describe("pin, review and drift (KOBE-1119)", () => {
  it("pins the first listing as pending, with the count, audited with counts", async () => {
    const id = await connector();
    const outcome = await refresh(id);
    expect(outcome).toMatchObject({ resources: { listed: 37, added: 0 } });
    expect(up.calls.map((c) => c.method)).toEqual(["resources/list", "resources/templates/list"]);
    const r = await review(id);
    expect(r).toMatchObject({ enabled: false, listed: 37, skipped: null });
    expect(r.templates).toMatchObject([
      { state: "pending", definition: { uriTemplate: "db://tables/{table}", name: "table" } },
    ]);
    expect(r.templates[0]?.definition_text).toContain("uriTemplate: db://tables/{table}");
    expect(await audits("mcp.connector.resource_templates_pinned", id)).toMatchObject([
      { target: { listed: 1, invalid: 0, truncated: false }, team_id: null },
    ]);
  });

  it("approves by hash, refuses a stale hash; members never review", async () => {
    const id = await connector();
    await refresh(id);
    const t = must((await review(id)).templates[0]);
    const stale = await root.post(`${SITE}/${id}/resource-templates/review`, {
      template_id: t.id,
      hash: "b".repeat(64),
      decision: "approve",
    });
    expect(stale.status).toBe(409);
    expect((await member.get(`${SITE}/${id}/resources`)).status).toBe(403);
    expect((await approve(id)).json).toEqual({ template_id: t.id, state: "approved" });
    const [event] = await audits("mcp.connector.resource_template_reviewed", id);
    expect(event?.target).toMatchObject({ templateId: t.id, decision: "approved" });
    expect(JSON.stringify(event?.target)).not.toContain("db://");
  });

  it("disables a changed approved template until approved again", async () => {
    const id = await connector();
    await refresh(id);
    await approve(id);
    up.templates = [table("Now different")];
    expect(await refresh(id)).toMatchObject({ resources: { changed: 1, added: 0, removed: 0 } });
    expect((await review(id)).templates[0]).toMatchObject({
      state: "disabled",
      definition: { description: "One table" },
      proposed: { definition: { description: "Now different" } },
    });
    expect(await audits("mcp.connector.resource_templates_drift", id)).toMatchObject([
      { target: { changed: 1, added: 0, removed: 0 } },
    ]);
    // KOBE-1122 (RS-4): the registry row says it waits, so the row's Review shows it.
    const waiting = async () => (await root.get(`${SITE}/${id}`)).json.connector;
    expect(await waiting()).toMatchObject({
      resourceTemplatesCount: 1,
      resourceTemplatesWaitingCount: 1,
    });
    expect((await approve(id)).json).toMatchObject({ state: "approved" });
    expect(await waiting()).toMatchObject({
      resourceTemplatesCount: 1,
      resourceTemplatesWaitingCount: 0,
    });
    expect((await review(id)).templates[0]).toMatchObject({
      state: "approved",
      definition: { description: "Now different" },
      proposed: null,
    });
  });

  it("keeps the templates when a listing fails, audited once per reason", async () => {
    const id = await connector();
    await refresh(id);
    up.templatesAnswer = { ok: false, failure: "auth_required" };
    await refresh(id);
    await refresh(id);
    expect(await review(id)).toMatchObject({ skipped: "auth_required", templates: [{}] });
    expect(await audits("mcp.connector.resource_templates_skipped", id)).toHaveLength(1);
    // An upstream without resources lists none.
    up.templatesAnswer = { ok: false, failure: "rpc_error", code: -32601 };
    await refresh(id);
    expect(await review(id)).toMatchObject({ skipped: null, templates: [] });
  });

  it("drops templates and turns the switch off when the URL changes", async () => {
    const id = await connector();
    await refresh(id);
    await root.put(`${SITE}/${id}/resources`, { enabled: true });
    expect((await root.patch(`${SITE}/${id}`, { url: "https://other.example/mcp" })).status).toBe(
      200,
    );
    expect(await review(id)).toMatchObject({ enabled: false, listed: null, templates: [] });
  });
});

describe("switches (CR-1, CR-3)", () => {
  it("the Site switch is off by default and audited on a change", async () => {
    const id = await connector();
    expect((await review(id)).enabled).toBe(false);
    expect((await root.put(`${SITE}/${id}/resources`, { enabled: true })).json).toEqual({
      enabled: true,
    });
    await root.put(`${SITE}/${id}/resources`, { enabled: true });
    expect(await audits("mcp.connector.resources_set", id)).toMatchObject([
      { target: { enabled: true }, team_id: null },
    ]);
    expect((await wsAdmin.put(`${SITE}/${id}/resources`, { enabled: false })).status).toBe(403);
  });

  it("a Workspace's switch is on by default; only its admin changes it, in its own team", async () => {
    const id = await connector();
    await root.put(`${SITE}/${id}/resources`, { enabled: true });
    const mine = async (b: TestBrowser) =>
      ((await b.get(TEAM)).json.connectors as { connector_id: string }[]).find(
        (c) => c.connector_id === id,
      );
    expect(await mine(member)).toMatchObject({ site_enabled: true, enabled: true });
    expect((await member.put(`${TEAM}/${id}`, { enabled: false })).status).toBe(403);
    // Team B never enabled it: it neither sees nor changes team A's row (RLS).
    expect(await mine(other)).toBeUndefined();
    expect((await other.put(`${TEAM}/${id}`, { enabled: false })).status).toBe(404);
    expect((await wsAdmin.put(`${TEAM}/${id}`, { enabled: false })).json).toEqual({
      enabled: false,
    });
    expect(await mine(member)).toMatchObject({ enabled: false });
    expect(await audits("mcp.connector.resources_team_changed", id)).toMatchObject([
      { target: { enabled: false }, team_id: teamA },
    ]);
  });
});

describe("read cap (CR-6)", () => {
  it("defaults to 4 MiB and stays within the ceiling", async () => {
    const get = async () => (await root.get("/v1/site/settings")).json;
    expect(await get()).toMatchObject({ mcpResourceReadMaxMib: 4, mcpResourceReadCeilingMib: 16 });
    expect((await root.put("/v1/site/settings", { mcpResourceReadMaxMib: 17 })).status).toBe(400);
    expect((await root.put("/v1/site/settings", { mcpResourceReadMaxMib: 0 })).status).toBe(400);
    expect((await root.put("/v1/site/settings", { mcpResourceReadMaxMib: 8 })).status).toBe(200);
    expect(await get()).toMatchObject({ mcpResourceReadMaxMib: 8 });
    await root.put("/v1/site/settings", { mcpResourceReadMaxMib: 4 });
  });
});
