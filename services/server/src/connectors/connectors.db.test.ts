import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KAIJU_BUILTIN_CONNECTOR_ID, seedKaijuBuiltinConnector } from "@kaiju/db";
import { legacyToolHash, toolHash } from "./pin.js";
import { refreshAllConnectors, refreshConnector } from "./refresh.js";
import type { ProbeResult } from "./probe.js";
import { openHarness, type Harness } from "../testing/harness.js";
import type { TestBrowser } from "../testing/browser.js";
import { pinnedTool } from "../testing/mcp-fixtures.js";

const pinned = (connector: string, name: string) => pinnedTool(connector, { name });

/**
 * Connector registry (KOBE-100, D6, D27): site admins register, edit and remove MCP servers;
 * team admins and members can't; URLs must pass the address policy; audit never holds a URL.
 */
const BASE = "/v1/site/connectors";
const teamId = randomUUID();
const PUBLIC = "93.184.216.34";
let h: Harness;
let root: TestBrowser;
let alice: TestBrowser;
let bob: TestBrowser;
let aliceId = "";
let resolved: string[] = [PUBLIC];
let probeAnswer: (url: string) => ProbeResult = () => ({ ok: false, failure: "proxy_unavailable" });
const probedUrls: string[] = [];

const body = (over: Record<string, unknown> = {}) => ({
  name: "github",
  url: "https://mcp.github.example/mcp",
  authKind: "oauth",
  ...over,
});
const create = (over: Record<string, unknown> = {}) => root.post(BASE, body(over));

beforeAll(async () => {
  h = await openHarness({
    connectors: { resolve: async () => resolved },
    connectorProbe: {
      probe: async (url) => {
        probedUrls.push(url);
        return probeAnswer(url);
      },
    },
  });
  await h.createUser("root@conn.test", "admin");
  aliceId = await h.createUser("alice@conn.test");
  await h.createUser("bob@conn.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'finance', 'Finance')`, [
    teamId,
  ]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
    [teamId, aliceId],
  );
  root = await h.signIn("root@conn.test");
  alice = await h.signIn("alice@conn.test");
  bob = await h.signIn("bob@conn.test");
  alice.team = teamId;
});
afterAll(async () => {
  await h?.close();
});

describe("access", () => {
  it("is for site admins only", async () => {
    for (const who of [alice, bob]) {
      expect((await who.get(BASE)).status).toBe(403);
      expect((await who.post(BASE, body())).status).toBe(403);
      expect((await who.patch(`${BASE}/${randomUUID()}`, { name: "x" })).status).toBe(403);
      expect((await who.delete(`${BASE}/${randomUUID()}`)).status).toBe(403);
    }
    expect((await h.browser().get(BASE)).status).toBe(401);
  });
});

describe("create and read", () => {
  it("registers a connector and lists it", async () => {
    const res = await create({ iconUrl: "https://cdn.example/icon.png" });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.connector).toMatchObject({
      name: "github",
      url: "https://mcp.github.example/mcp",
      iconUrl: "https://cdn.example/icon.png",
      authKind: "oauth",
      status: "active",
      toolCount: 0,
    });
    const list = await root.get(BASE);
    expect(list.json.connectors.map((c: { name: string }) => c.name)).toEqual(["github"]);
    const one = await root.get(`${BASE}/${res.json.connector.id}`);
    expect(one.json.connector.id).toBe(res.json.connector.id);
  });

  it("defaults auth to none and refuses duplicates, also across - and _", async () => {
    const ok = await create({
      name: "jira-cloud",
      authKind: undefined,
      url: "https://j.example/mcp",
    });
    expect(ok.status).toBe(201);
    expect(ok.json.connector.authKind).toBe("none");
    for (const name of ["github", "jira_cloud"]) {
      const dup = await create({ name, url: "https://x.example/mcp" });
      expect(dup.status).toBe(409);
      expect(dup.json.code).toBe("name_taken");
    }
  });

  it("refuses the built-in connectors' names, current and pre-rename (KOBE-826 review L1)", async () => {
    for (const name of [
      "kaiju",
      "kaiju_git",
      "kaiju-builtin",
      "kobe",
      "kobe-git",
      "kobe_git_builtin",
    ]) {
      const res = await create({ name, url: "https://x.example/mcp" });
      expect(res.status, name).toBe(409);
      expect(res.json.code).toBe("name_reserved");
      expect(res.json.message).toMatch(/built-in connectors/);
    }
    const mine = await create({ name: "kaiju-docs", url: "https://x.example/mcp" });
    expect(mine.status, JSON.stringify(mine.json)).toBe(201);
    const renamed = await root.patch(`${BASE}/${mine.json.connector.id}`, { name: "kobe" });
    expect(renamed.status).toBe(409);
    expect(renamed.json.code).toBe("name_reserved");
  });

  it("validates fields", async () => {
    for (const bad of [
      { name: "Bad Name" },
      { name: "" },
      { authKind: "basic" },
      { iconUrl: "http://cdn.example/i.png" },
      { iconUrl: "javascript:alert(1)" },
      { iconUrl: "data:image/png;base64,AAAA" },
      { url: 5 },
    ]) {
      const res = await create({ name: "valid-one", ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await root.post(BASE, { ...body({ name: "extra" }), toolsSnapshot: [] })).status).toBe(
      400,
    );
  });
});

describe("URL policy", () => {
  it.each([
    ["http://mcp.example/mcp", "https_required"],
    ["https://127.0.0.1/mcp", "address_not_allowed"],
    ["https://169.254.169.254/latest", "address_not_allowed"],
    ["https://10.0.0.8/mcp", "address_not_allowed"],
    ["https://u:p@mcp.example/mcp", "credentials_in_url"],
    ["https://mcp.example/mcp?key=sekret", "query_in_url"],
  ])("refuses %s", async (url, code) => {
    const res = await create({ name: `p-${randomUUID().slice(0, 6)}`, url });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe(code);
    expect(JSON.stringify(res.json)).not.toContain("u:p");
    expect(JSON.stringify(res.json)).not.toContain("sekret");
  });

  it("refuses a name that resolves to a private address, on create and on edit", async () => {
    resolved = ["10.1.1.1"];
    try {
      const res = await create({ name: "rebind", url: "https://rebind.example/mcp" });
      expect(res.status).toBe(422);
      const list = await root.get(BASE);
      const id = list.json.connectors.find((c: { name: string }) => c.name === "github").id;
      const edit = await root.patch(`${BASE}/${id}`, { url: "https://rebind.example/mcp" });
      expect(edit.status).toBe(422);
      expect(edit.json.code).toBe("address_not_allowed");
    } finally {
      resolved = [PUBLIC];
    }
  });
});

describe("edit", () => {
  it("updates fields, clears the icon and resets the pinned tools when the URL changes", async () => {
    const created = await create({
      name: "edit-me",
      url: "https://a.example/mcp",
      iconUrl: "https://cdn.example/e.png",
    });
    const id = created.json.connector.id as string;
    await h.admin.query(
      `UPDATE connectors SET tools_snapshot = '[{"name":"t"}]'::jsonb, tools_hash = $2 WHERE id = $1`,
      [id, "a".repeat(64)],
    );
    const same = await root.patch(`${BASE}/${id}`, { name: "edit-me-2", authKind: "api_key" });
    expect(same.status).toBe(200);
    expect(same.json.connector).toMatchObject({
      name: "edit-me-2",
      authKind: "api_key",
      toolCount: 1,
    });
    const moved = await root.patch(`${BASE}/${id}`, {
      url: "https://b.example/mcp",
      iconUrl: null,
    });
    expect(moved.json.connector).toMatchObject({
      url: "https://b.example/mcp",
      iconUrl: null,
      toolCount: 0,
    });
    const { rows } = await h.admin.query(`SELECT tools_hash FROM connectors WHERE id = $1`, [id]);
    expect(rows[0].tools_hash).toBeNull();
  });

  it("disables and re-enables, 404s unknown ids, 400s an empty patch, 409s a taken name", async () => {
    const id = (await create({ name: "toggle", url: "https://t.example/mcp" })).json.connector.id;
    expect((await root.patch(`${BASE}/${id}`, { status: "disabled" })).json.connector.status).toBe(
      "disabled",
    );
    expect((await root.patch(`${BASE}/${id}`, { status: "active" })).json.connector.status).toBe(
      "active",
    );
    expect((await root.patch(`${BASE}/${randomUUID()}`, { name: "zzz" })).status).toBe(404);
    expect((await root.patch(`${BASE}/not-a-uuid`, { name: "zzz" })).status).toBe(404);
    expect((await root.patch(`${BASE}/${id}`, {})).status).toBe(400);
    const taken = await root.patch(`${BASE}/${id}`, { name: "github" });
    expect(taken.status).toBe(409);
  });
});

describe("delete", () => {
  it("soft-deletes an unused connector too: never a hard delete", async () => {
    const id = (await create({ name: "unused", url: "https://u.example/mcp" })).json.connector.id;
    const res = await root.delete(`${BASE}/${id}`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ removed: true, soft: true, teams: 0 });
    const { rows } = await h.admin.query(`SELECT deleted_at FROM connectors WHERE id = $1`, [id]);
    expect(rows[0].deleted_at).not.toBeNull();
    expect((await root.delete(`${BASE}/${id}`)).status).toBe(404);
  });

  it("never loses a team's enablement made while the connector is being removed", async () => {
    const id = (await create({ name: "racy", url: "https://r.example/mcp" })).json.connector.id;
    const enable = h.admin.query(
      `INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`,
      [teamId, id, aliceId],
    );
    const [removal] = await Promise.all([root.delete(`${BASE}/${id}`), enable]);
    expect(removal.status).toBe(200);
    const kept = await h.admin.query(`SELECT 1 FROM team_connectors WHERE connector_id = $1`, [id]);
    expect(kept.rows).toHaveLength(1);
  });

  it("keeps a connector teams use as a disabled, hidden row with a clear message", async () => {
    const id = (await create({ name: "in-use", url: "https://i.example/mcp" })).json.connector.id;
    await h.admin.query(
      `INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`,
      [teamId, id, aliceId],
    );
    const res = await root.delete(`${BASE}/${id}`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ removed: true, soft: true, teams: 1 });
    expect(res.json.message).toMatch(/1 team/);
    const { rows } = await h.admin.query(
      `SELECT status, deleted_at FROM connectors WHERE id = $1`,
      [id],
    );
    expect(rows[0].status).toBe("disabled");
    expect(rows[0].deleted_at).not.toBeNull();
    const list = await root.get(BASE);
    expect(list.json.connectors.map((c: { id: string }) => c.id)).not.toContain(id);
    expect((await root.get(`${BASE}/${id}`)).status).toBe(404);
    expect((await root.patch(`${BASE}/${id}`, { status: "active" })).status).toBe(404);
    const again = await create({ name: "in-use", url: "https://i.example/mcp" });
    expect(again.status).toBe(409);
    expect(again.json.message).toMatch(/removed/i);
    // The team's enablement row is kept (a later ticket decides what it means).
    const kept = await h.admin.query(`SELECT 1 FROM team_connectors WHERE connector_id = $1`, [id]);
    expect(kept.rows).toHaveLength(1);
  });
});

describe("teams using a connector (KOBE-641)", () => {
  it("lists each team with the connector enabled and its exposure, for site admins only", async () => {
    const id = (await create({ name: "teams-of", url: "https://t.example/mcp" })).json.connector.id;
    const other = randomUUID();
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'ops', 'Ops')`, [other]);
    await h.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify([pinned("teams-of", "a"), pinned("teams-of", "b")]),
    ]);
    // A stale tick (a tool no longer pinned) is not counted (review L5).
    await h.admin.query(
      `INSERT INTO team_connectors (team_id, connector_id, exposure, enabled_tools, enabled_by)
       VALUES ($1, $2, 'custom', ARRAY['mcp__teams_of__a', 'mcp__teams_of__gone'], $3),
              ($4, $2, 'read_only', '{}', $3)`,
      [teamId, id, aliceId, other],
    );
    const res = await root.get(`${BASE}/${id}/teams`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      teams: [
        { id: teamId, name: "Finance", slug: "finance", exposure: "custom", enabled_tools: 1 },
        { id: other, name: "Ops", slug: "ops", exposure: "read_only", enabled_tools: 0 },
      ],
    });
    // Only these fields: nothing about credentials or headers rides along.
    expect(Object.keys(res.json)).toEqual(["teams"]);
    for (const t of res.json.teams) {
      expect(Object.keys(t).toSorted()).toEqual([
        "enabled_tools",
        "exposure",
        "id",
        "name",
        "slug",
      ]);
    }
    for (const who of [alice, bob]) expect((await who.get(`${BASE}/${id}/teams`)).status).toBe(403);
    expect((await root.get(`${BASE}/${randomUUID()}/teams`)).status).toBe(404);
    expect((await root.get(`${BASE}/not-a-uuid/teams`)).status).toBe(404);
    await h.admin.query(`DELETE FROM team_connectors WHERE connector_id = $1`, [id]);
    expect((await root.get(`${BASE}/${id}/teams`)).json).toEqual({ teams: [] });
  });

  it("404s the built-in Kaiju connector like every other registry route (review L3)", async () => {
    await seedKaijuBuiltinConnector(h.deps.database.db);
    const res = await root.get(`${BASE}/${KAIJU_BUILTIN_CONNECTOR_ID}/teams`);
    expect(res.status).toBe(404);
  });
});

describe("audit", () => {
  it("records ids, names and field names, never URLs or icons", async () => {
    const { rows } = await h.admin.query(
      `SELECT action, team_id, target FROM audit_log WHERE action LIKE 'mcp.connector.%' ORDER BY seq`,
    );
    const actions = new Set(rows.map((r) => r.action));
    expect(actions).toEqual(
      new Set([
        "mcp.connector.registered",
        "mcp.connector.updated",
        "mcp.connector.removed",
        // Every pinning probe records which credential it used (KOBE-431).
        "mcp.connector.probe_credential",
      ]),
    );
    for (const r of rows) {
      expect(r.team_id).toBeNull();
      expect(JSON.stringify(r.target)).not.toMatch(/https?:|example/);
    }
    const updated = rows.find(
      (r) => r.action === "mcp.connector.updated" && r.target.changed.includes("url"),
    );
    expect(updated?.target.changed).toEqual(["url", "iconUrl"]);
  });

  it("writes nothing for a refused request", async () => {
    const before = await h.admin.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'mcp.connector.%'`,
    );
    await create({ name: "refused", url: "http://insecure.example/mcp" });
    const after = await h.admin.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'mcp.connector.%'`,
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

describe("probe and pin (KOBE-101)", () => {
  const issueTool = {
    name: "create_issue",
    description: "Create an issue",
    inputSchema: { type: "object", properties: { title: { type: "string" } } },
  };
  const readTool = { name: "get.issue", inputSchema: { type: "object" } };
  const pinRows = async (id: string) =>
    (await h.admin.query(`SELECT tools_snapshot, tools_hash FROM connectors WHERE id = $1`, [id]))
      .rows[0];

  it("snapshots and pins every tool when a connector is registered (ac-1)", async () => {
    probeAnswer = () => ({ ok: true, tools: [issueTool, readTool] });
    const res = await create({ name: "pinned-one", url: "https://p1.example/mcp" });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.pin).toEqual({ ok: true, tools: 2 });
    expect(res.json.connector.toolCount).toBe(2);
    expect(probedUrls.at(-1)).toBe("https://p1.example/mcp");
    const row = await pinRows(res.json.connector.id);
    expect(row.tools_hash).toMatch(/^[0-9a-f]{64}$/);
    const pinned = row.tools_snapshot as {
      name: string;
      pi_name: string;
      sha256: string;
      status: string;
    }[];
    expect(pinned.map((t) => [t.name, t.pi_name, t.status])).toEqual([
      ["create_issue", "mcp__pinned_one__create_issue", "pinned"],
      ["get.issue", "mcp__pinned_one__get_issue", "pinned"],
    ]);
    expect(pinned[0]?.sha256).toBe(toolHash(issueTool));
    const { rows } = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.pinned'`,
    );
    expect(rows[0].target).toMatchObject({ name: "pinned-one", tools: 2 });
    expect(JSON.stringify(rows[0].target)).not.toMatch(/https?:|example/);
  });

  it("registers an unreachable connector unpinned, and pins on a later probe", async () => {
    probeAnswer = () => ({ ok: false, failure: "unreachable" });
    const res = await create({ name: "late-pin", url: "https://p2.example/mcp" });
    expect(res.status).toBe(201);
    expect(res.json.pin).toMatchObject({ ok: false, failure: "unreachable" });
    expect(res.json.connector.toolCount).toBe(0);
    const id = res.json.connector.id as string;

    probeAnswer = () => ({ ok: true, tools: [issueTool] });
    const again = await root.post(`${BASE}/${id}/pin`, {});
    expect(again.status).toBe(200);
    expect(again.json.pin).toEqual({ ok: true, tools: 1 });
    expect((await pinRows(id)).tools_snapshot).toHaveLength(1);

    // Pins that exist are never replaced by a probe (drift needs re-approval).
    probeAnswer = () => ({ ok: true, tools: [readTool] });
    const third = await root.post(`${BASE}/${id}/pin`, {});
    expect(third.json.pin).toMatchObject({ ok: false, failure: "already_pinned" });
    expect((await pinRows(id)).tools_snapshot[0].name).toBe("create_issue");
  });

  it("pins nothing for a tool list Kaiju cannot pin unambiguously", async () => {
    probeAnswer = () => ({
      ok: true,
      tools: [
        { name: "get-x", inputSchema: {} },
        { name: "get_x", inputSchema: {} },
      ],
    });
    const res = await create({ name: "collide", url: "https://p3.example/mcp" });
    expect(res.json.pin).toMatchObject({ ok: false, failure: "ambiguous_tool_names" });
    expect(res.json.connector.toolCount).toBe(0);
  });

  it("re-pins the new server's tools when the URL changes", async () => {
    probeAnswer = () => ({ ok: true, tools: [issueTool] });
    const created = await create({ name: "moves", url: "https://p4.example/mcp" });
    const id = created.json.connector.id as string;
    const old = await pinRows(id);
    probeAnswer = () => ({ ok: true, tools: [readTool, issueTool] });
    const moved = await root.patch(`${BASE}/${id}`, { url: "https://p5.example/mcp" });
    expect(moved.json.pin).toEqual({ ok: true, tools: 2 });
    expect(moved.json.connector.toolCount).toBe(2);
    expect((await pinRows(id)).tools_hash).not.toBe(old.tools_hash);
    // An edit that keeps the URL does not probe or report a pin.
    const before = probedUrls.length;
    const renamed = await root.patch(`${BASE}/${id}`, { authKind: "none" });
    expect(renamed.json.pin).toBeUndefined();
    expect(probedUrls.length).toBe(before);
  });

  it("is for site admins only and 404s unknown connectors", async () => {
    expect((await alice.post(`${BASE}/${randomUUID()}/pin`, {})).status).toBe(403);
    expect((await root.post(`${BASE}/${randomUUID()}/pin`, {})).status).toBe(404);
  });
});

describe("drift and re-approval (KOBE-102)", () => {
  const quiet = { info: () => undefined, warn: () => undefined };
  const t = (name: string, description = "d") => ({
    name,
    description,
    inputSchema: { type: "object" },
  });
  const state = async (id: string) =>
    (await h.admin.query(`SELECT tools_snapshot, tools_hash FROM connectors WHERE id = $1`, [id]))
      .rows[0] as {
      tools_snapshot: { name: string; status: string; description: string; proposed?: unknown }[];
      tools_hash: string;
    };
  const probeNow = (...tools: ReturnType<typeof t>[]) => {
    probeAnswer = () => ({ ok: true, tools });
  };
  const drifts = async () =>
    (
      await h.admin.query(
        `SELECT actor_kind, target FROM audit_log WHERE action = 'mcp.connector.drift' ORDER BY seq`,
      )
    ).rows;
  const register = async (name: string, ...tools: ReturnType<typeof t>[]) => {
    probeNow(...tools);
    const res = await create({ name, url: `https://${name}.example/mcp` });
    return res.json.connector.id as string;
  };
  const refresh = (id: string) => refreshConnector(h.deps.database.db, h.deps.connectorProbe, id);

  it("disables a tool whose description changed until re-approved (ac-1), then offers it again", async () => {
    const id = await register("drift-a", t("a", "old"), t("b"));
    const hash0 = (await state(id)).tools_hash;
    probeNow(t("a", "new and sneaky"), t("b"));
    expect(await refresh(id)).toEqual({
      status: "drifted",
      changed: 1,
      added: 0,
      removed: 0,
      templates: { changed: 0, added: 0, removed: 0, invalid: 0 },
    });
    const s = await state(id);
    expect(s.tools_snapshot.map((x) => [x.name, x.status])).toEqual([
      ["a", "drifted"],
      ["b", "pinned"],
    ]);
    expect(s.tools_snapshot[0]?.description).toBe("old");
    expect(s.tools_hash).toBe(hash0);

    const events = await drifts();
    expect(events.at(-1)).toMatchObject({
      actor_kind: "system",
      target: { name: "drift-a", changed: ["a"], added: [], removed: [] },
    });
    expect(JSON.stringify(events.at(-1)?.target)).not.toMatch(/sneaky|https?:/);

    // An unchanged live list writes nothing more.
    const before = (await drifts()).length;
    await refresh(id);
    expect((await drifts()).length).toBe(before);

    const review = await root.get(`${BASE}/${id}/tools`);
    const a = review.json.tools.find((x: { name: string }) => x.name === "a");
    expect(a).toMatchObject({
      status: "drifted",
      change: "changed",
      approved: { description: "old" },
      live: { description: "new and sneaky" },
    });
    const listed = (await root.get(BASE)).json.connectors.find((c: { id: string }) => c.id === id);
    expect(listed).toMatchObject({ driftedCount: 1 });

    expect((await alice.post(`${BASE}/${id}/tools/approve`, { tools: [] })).status).toBe(403);
    const stale = await root.post(`${BASE}/${id}/tools/approve`, {
      tools: [{ name: "a", sha256: "0".repeat(64) }],
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("stale");
    const ok = await root.post(`${BASE}/${id}/tools/approve`, {
      tools: [{ name: "a", sha256: a.live.sha256 }],
    });
    expect(ok.json).toEqual({ approved: ["a"], appGrantsCleared: 0 });
    const after = await state(id);
    expect(after.tools_snapshot.map((x) => [x.name, x.status, x.description])).toEqual([
      ["a", "pinned", "new and sneaky"],
      ["b", "pinned", "d"],
    ]);
    expect(after.tools_hash).not.toBe(hash0);
    const { rows } = await h.admin.query(
      `SELECT actor_id, target FROM audit_log WHERE action = 'mcp.connector.reapproved'`,
    );
    expect(rows.at(-1).target).toMatchObject({ name: "drift-a", tools: ["a"] });
    expect(rows.at(-1).actor_id).not.toBeNull();
    // Approving something that is no longer pending is refused.
    const again = await root.post(`${BASE}/${id}/tools/approve`, {
      tools: [{ name: "a", sha256: a.live.sha256 }],
    });
    expect(again.status).toBe(409);
  });

  it("an upgrade re-hashes pins made before KOBE-936 without flagging a tool, unless its annotations changed", async () => {
    const annotated = (annotations: Record<string, unknown>) => ({ ...t("same"), annotations });
    probeAnswer = () => ({ ok: true, tools: [annotated({ readOnlyHint: true }), t("other")] });
    const id = (await create({ name: "drift-936", url: "https://drift-936.example/mcp" })).json
      .connector.id as string;
    const pinnedNow = (await state(id)).tools_snapshot as unknown as {
      name: string;
      description: string;
      input_schema: Record<string, unknown>;
      sha256: string;
    }[];
    // As an install pinned it before KOBE-936: the same entries, hashed without annotations.
    const old = pinnedNow.map((x) => ({
      ...x,
      sha256: legacyToolHash({
        name: x.name,
        description: x.description,
        inputSchema: x.input_schema,
      }),
    }));
    await h.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify(old),
    ]);
    const events = (await drifts()).length;
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect((await drifts()).length).toBe(events);
    const s = await state(id);
    expect(s.tools_snapshot.map((x) => [x.name, x.status])).toEqual([
      ["same", "pinned"],
      ["other", "pinned"],
    ]);
    expect((s.tools_snapshot as unknown as { sha256: string }[]).map((x) => x.sha256)).toEqual(
      pinnedNow.map((x) => x.sha256),
    );
    // On an older pin whose annotations changed meanwhile, the tool is flagged.
    await h.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify(old),
    ]);
    probeAnswer = () => ({ ok: true, tools: [annotated({}), t("other")] });
    expect(await refresh(id)).toMatchObject({ status: "drifted", changed: 1 });
    const flagged = (await root.get(`${BASE}/${id}/tools`)).json.tools.find(
      (x: { name: string }) => x.name === "same",
    );
    expect(flagged).toMatchObject({
      status: "drifted",
      change: "changed",
      approved: { annotations: { readOnlyHint: true } },
      live: { annotations: {} },
    });
  });

  it("drops removed tools and adds new ones disabled (ac-2)", async () => {
    const id = await register("drift-b", t("keep"), t("gone"));
    probeNow(t("keep"), t("fresh", "brand new"));
    await refresh(id);
    const s = await state(id);
    expect(s.tools_snapshot.map((x) => [x.name, x.status])).toEqual([
      ["keep", "pinned"],
      ["fresh", "drifted"],
    ]);
    expect((await drifts()).at(-1)?.target).toMatchObject({
      changed: [],
      added: ["fresh"],
      removed: ["gone"],
    });
    const review = (await root.get(`${BASE}/${id}/tools`)).json.tools;
    expect(review.find((x: { name: string }) => x.name === "fresh")).toMatchObject({
      change: "added",
      live: { description: "brand new" },
    });
  });

  it("keeps the snapshot when the probe fails or the live list is unusable", async () => {
    const id = await register("drift-c", t("a"));
    const hash = (await state(id)).tools_hash;
    probeAnswer = () => ({ ok: false, failure: "unreachable" });
    expect(await refresh(id)).toEqual({ status: "skipped", reason: "unreachable" });
    probeNow(t("get-x"), t("get_x"));
    expect(await refresh(id)).toMatchObject({ status: "skipped" });
    expect((await state(id)).tools_hash).toBe(hash);
  });

  it("skips unpinned and disabled connectors, and a pass survives them", async () => {
    probeAnswer = () => ({ ok: false, failure: "unreachable" });
    const unpinned = (await create({ name: "drift-d", url: "https://drift-d.example/mcp" })).json
      .connector.id as string;
    expect(await refresh(unpinned)).toEqual({ status: "skipped", reason: "not_pinned" });
    const off = await register("drift-e", t("a"));
    await root.patch(`${BASE}/${off}`, { status: "disabled" });
    expect(await refresh(off)).toMatchObject({ status: "skipped" });
    const summary = await refreshAllConnectors(h.deps.database.db, h.deps.connectorProbe, quiet);
    expect(summary.failed).toBe(0);
    expect(summary.checked).toBeGreaterThan(0);
  });

  it("does not write if the connector's URL changed during the probe", async () => {
    const id = await register("drift-f", t("a"));
    const hash = (await state(id)).tools_hash;
    const slow = {
      probe: async () => {
        await h.admin.query(
          `UPDATE connectors SET url = 'https://elsewhere.example/mcp' WHERE id = $1`,
          [id],
        );
        return { ok: true as const, tools: [t("a", "changed")] };
      },
    };
    expect(await refreshConnector(h.deps.database.db, slow, id)).toEqual({
      status: "skipped",
      reason: "changed",
    });
    expect((await state(id)).tools_hash).toBe(hash);
  });

  it("x-mcp-header (KOBE-1013): invalid tools are left out with why; adopting headers is drift", async () => {
    const headered = (name: string, header: string, description = "d") => ({
      name,
      description,
      inputSchema: {
        type: "object",
        properties: { region: { type: "string", "x-mcp-header": header } },
      },
    });
    const id = await register(
      "hdr-a",
      t("plain"),
      headered("ok", "Region"),
      headered("bad", "Cookie"),
    );
    const pinned = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.pinned' AND target->>'name' = 'hdr-a'`,
    );
    expect(pinned.rows[0]?.target).toMatchObject({
      tools: 2,
      excluded: [{ name: "bad", reason: "reserved_name" }],
    });
    const review = await root.get(`${BASE}/${id}/tools`);
    expect(review.json.excluded).toEqual([
      { name: "bad", reason: "reserved_name", argument: "region" },
    ]);
    const ok = review.json.tools.find((x: { name: string }) => x.name === "ok");
    expect(ok.approved.headers).toEqual([{ argument: "region", header: "Mcp-Param-Region" }]);
    const plain = review.json.tools.find((x: { name: string }) => x.name === "plain");
    expect(plain.approved).not.toHaveProperty("headers");

    // The server adopts a header on "plain" (held for re-approval, D-3) and breaks "ok".
    probeNow(headered("plain", "Region"), headered("ok", "A B"), headered("bad", "Cookie"));
    expect(await refresh(id)).toMatchObject({ status: "drifted", changed: 1, removed: 1 });
    const s = await state(id);
    expect(s.tools_snapshot.map((x) => [x.name, x.status])).toEqual([["plain", "drifted"]]);
    const after = await root.get(`${BASE}/${id}/tools`);
    expect(after.json.excluded).toEqual([
      { name: "ok", reason: "invalid_name", argument: "region" },
      { name: "bad", reason: "reserved_name", argument: "region" },
    ]);
    const drifted = after.json.tools.find((x: { name: string }) => x.name === "plain");
    expect(drifted.approved).not.toHaveProperty("headers");
    expect(drifted.live.headers).toEqual([{ argument: "region", header: "Mcp-Param-Region" }]);
  });
});
