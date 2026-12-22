import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PromptAnswer, PromptCall, ProbeResult } from "./probe.js";
import { refreshConnector } from "./refresh.js";
import { enableConnector, registerConnector } from "../testing/mcp-fixtures.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-988 (MCP-6): connector prompts are listed and pinned by the refresh, held on drift,
 * approved per prompt by a Site admin, enabled per Workspace, and expanded server-side for the
 * member's composer; every step is audited without prompt text.
 */
const SITE = "/v1/site/connectors";
const BASE = "/v1/connector-prompts";
const teamA = randomUUID();
const teamB = randomUUID();
const slug = () => `cp-${randomUUID().slice(0, 12)}`;

let h: Harness;
let adminId = "";
let root: TestBrowser;
let wsAdmin: TestBrowser;
let member: TestBrowser;
let other: TestBrowser;
const up: {
  prompts: Record<string, unknown>[];
  list?: PromptAnswer | undefined;
  get?: PromptAnswer | undefined;
  calls: PromptCall[];
} = { prompts: [], calls: [] };

const summarize = (description = "Summarize a table") => ({
  name: "summarize",
  title: "Summarize",
  description,
  arguments: [{ name: "table", required: true }],
});

beforeAll(async () => {
  h = await openHarness({
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async (): Promise<ProbeResult> => ({ ok: true, tools: [] }),
      prompts: async (_url, _secret, _id, _kind, call): Promise<PromptAnswer> => {
        up.calls.push(call);
        if (call.method === "prompts/list") {
          return up.list ?? { ok: true, prompts: up.prompts, invalid: 0, truncated: false };
        }
        if (call.method === "prompts/get") {
          return up.get ?? { ok: true, text: `Summarize ${call.arguments.table ?? "?"}` };
        }
        return { ok: true, values: ["sales", "salaries"], hasMore: false };
      },
    },
  });
  await h.createUser("root@prompts.test", "admin");
  adminId = await h.createUser("wa@prompts.test");
  const memberId = await h.createUser("wm@prompts.test");
  const otherId = await h.createUser("wo@prompts.test");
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
  root = await h.signIn("root@prompts.test");
  wsAdmin = await h.signIn("wa@prompts.test");
  member = await h.signIn("wm@prompts.test");
  other = await h.signIn("wo@prompts.test");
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
  up.prompts = [summarize()];
  up.list = undefined;
  up.get = undefined;
  up.calls.length = 0;
});

const db = () => h.deps.database.db;
const refresh = (id: string) => refreshConnector(db(), h.deps.connectorProbe, id);

async function connector(): Promise<string> {
  const c = await registerConnector(h.admin, { name: `pr-${randomUUID().slice(0, 8)}`, tools: [] });
  await h.admin.query(`UPDATE connectors SET tools_hash = $2 WHERE id = $1`, [
    c.id,
    "a".repeat(64),
  ]);
  await enableConnector(h.admin, teamA, c.id, adminId);
  await enableConnector(h.admin, teamB, c.id, adminId);
  return c.id;
}

const audits = async (action: string, connectorId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown>; team_id: string | null }>(
      `SELECT target, team_id FROM audit_log WHERE action = $1 AND target->>'connectorId' = $2 ORDER BY id`,
      [action, connectorId],
    )
  ).rows;

/** The member's list for one connector (other tests' connectors are enabled too). */
const listed = async (b: TestBrowser, id: string) =>
  ((await b.get(BASE)).json.prompts as { connector_id: string }[]).filter(
    (p) => p.connector_id === id,
  );

const review = async (id: string) =>
  (await root.get(`${SITE}/${id}/prompts`)).json as {
    skipped: string | null;
    prompts: {
      name: string;
      state: string;
      hash: string;
      definition: Record<string, unknown> | null;
      proposed: { hash: string; definition: Record<string, unknown> } | null;
    }[];
  };

async function approve(id: string, name = "summarize") {
  const p = (await review(id)).prompts.find((x) => x.name === name);
  const hash = p?.state === "drifted" ? p.proposed?.hash : p?.hash;
  return root.post(`${SITE}/${id}/prompts/review`, { name, hash, decision: "approve" });
}

describe("pin, review and drift (KOBE-988)", () => {
  it("pins the first listing as proposed, audited with counts", async () => {
    const id = await connector();
    const outcome = await refresh(id);
    expect(outcome).toMatchObject({ status: "unchanged", prompts: { added: 0 } });
    expect((await review(id)).prompts).toMatchObject([{ name: "summarize", state: "proposed" }]);
    expect(await audits("mcp.connector.prompts_pinned", id)).toMatchObject([
      { target: { listed: 1, invalid: 0, truncated: false }, team_id: null },
    ]);
    // Not approved: offered nowhere, not even after a Workspace admin tries to enable it.
    expect((await wsAdmin.put(`${BASE}/${id}`, { enabled: ["summarize"] })).status).toBe(422);
    expect(await listed(member, id)).toEqual([]);
  });

  it("approves by hash, refuses a stale hash and members never review", async () => {
    const id = await connector();
    await refresh(id);
    const stale = await root.post(`${SITE}/${id}/prompts/review`, {
      name: "summarize",
      hash: "b".repeat(64),
      decision: "approve",
    });
    expect(stale.status).toBe(409);
    expect((await member.get(`${SITE}/${id}/prompts`)).status).toBe(403);
    expect((await approve(id)).json).toEqual({ name: "summarize", state: "approved" });
    const [event] = await audits("mcp.connector.prompt_reviewed", id);
    expect(event?.target).toMatchObject({ command: "summarize", decision: "approved" });
    expect(JSON.stringify(event?.target)).not.toContain("Summarize a table");
  });

  it("holds a changed approved prompt until approved again", async () => {
    const id = await connector();
    await refresh(id);
    await approve(id);
    await wsAdmin.put(`${BASE}/${id}`, { enabled: ["summarize"] });
    expect(await listed(member, id)).toHaveLength(1);

    up.prompts = [summarize("Now different")];
    const outcome = await refresh(id);
    expect(outcome).toMatchObject({ prompts: { changed: 1, added: 0, removed: 0 } });
    // The approved definition comes back alongside the pending one (KOBE-1043, View diff).
    expect((await review(id)).prompts[0]).toMatchObject({
      state: "drifted",
      definition: { description: "Summarize a table" },
      proposed: { definition: { description: "Now different" } },
    });
    expect(await audits("mcp.connector.prompts_drift", id)).toMatchObject([
      { target: { changed: ["summarize"], added: [], removed: [] } },
    ]);
    // Held: not offered, not expandable.
    expect(await listed(member, id)).toEqual([]);
    expect(
      (await member.post(`${BASE}/${id}/expand`, { name: "summarize", arguments: { table: "t" } }))
        .status,
    ).toBe(404);
    await approve(id);
    expect(await listed(member, id)).toMatchObject([
      { name: "summarize", description: "Now different", enabled: true },
    ]);
  });

  it("removes prompts missing from a full listing and keeps them on a failed one", async () => {
    const id = await connector();
    await refresh(id);
    up.list = { ok: false, failure: "auth_required" };
    expect(await refresh(id)).toMatchObject({ prompts: { skipped: "auth_required" } });
    expect((await review(id)).skipped).toBe("auth_required");
    expect((await review(id)).prompts).toHaveLength(1);
    expect(await audits("mcp.connector.prompts_skipped", id)).toHaveLength(1);
    await refresh(id);
    expect(await audits("mcp.connector.prompts_skipped", id)).toHaveLength(1);

    up.list = { ok: false, failure: "rpc_error", code: -32601 };
    await refresh(id);
    expect(await review(id)).toEqual({ skipped: null, prompts: [] });
  });
});

describe("Workspace enablement and use (KOBE-988)", () => {
  it("offers a prompt only where a Workspace admin enabled it, and expands it for the member", async () => {
    const id = await connector();
    await refresh(id);
    await approve(id);
    expect(await listed(member, id)).toMatchObject([{ name: "summarize", enabled: false }]);
    expect((await member.put(`${BASE}/${id}`, { enabled: ["summarize"] })).status).toBe(403);
    expect((await wsAdmin.put(`${BASE}/${id}`, { enabled: ["summarize"] })).json).toEqual({
      enabled: ["summarize"],
    });
    const [changed] = await audits("mcp.connector.prompts_team_changed", id);
    expect(changed).toMatchObject({ team_id: teamA, target: { commands: ["summarize"] } });

    // Workspace B did not enable it.
    expect(
      (await other.post(`${BASE}/${id}/expand`, { name: "summarize", arguments: { table: "t" } }))
        .status,
    ).toBe(404);

    const missing = await member.post(`${BASE}/${id}/expand`, { name: "summarize", arguments: {} });
    expect(missing.status).toBe(422);
    const unknown = await member.post(`${BASE}/${id}/expand`, {
      name: "summarize",
      arguments: { table: "t", other: "x" },
    });
    expect(unknown.status).toBe(422);

    const expanded = await member.post(`${BASE}/${id}/expand`, {
      name: "summarize",
      arguments: { table: "sales" },
    });
    expect(expanded.json).toEqual({ text: "Summarize sales" });
    expect(up.calls.at(-1)).toEqual({
      method: "prompts/get",
      name: "summarize",
      arguments: { table: "sales" },
    });
    const [used] = await audits("mcp.connector.prompt_used", id);
    expect(used).toMatchObject({ team_id: teamA, target: { command: "summarize", arguments: 1 } });
    expect(JSON.stringify(used?.target)).not.toContain("sales");

    const completed = await member.post(`${BASE}/${id}/complete`, {
      name: "summarize",
      argument: { name: "table", value: "sa" },
    });
    expect(completed.json).toEqual({ values: ["sales", "salaries"], has_more: false });
  });

  it("refuses an embedded resource with a reason, and over-long text", async () => {
    const id = await connector();
    await refresh(id);
    await approve(id);
    await wsAdmin.put(`${BASE}/${id}`, { enabled: ["summarize"] });
    up.get = { ok: false, failure: "prompt_refused", reason: "embedded_resource" };
    const refused = await member.post(`${BASE}/${id}/expand`, {
      name: "summarize",
      arguments: { table: "t" },
    });
    expect(refused.status).toBe(422);
    expect(refused.json).toMatchObject({ code: "prompt_refused", reason: "embedded_resource" });
    up.get = { ok: true, text: "x".repeat(64 * 1024 + 1) };
    const large = await member.post(`${BASE}/${id}/expand`, {
      name: "summarize",
      arguments: { table: "t" },
    });
    expect(large.json).toMatchObject({ code: "prompt_refused", reason: "too_large" });
    expect(await audits("mcp.connector.prompt_used", id)).toEqual([]);
  });

  it("drops prompts when the connector's URL changes", async () => {
    const id = await connector();
    await refresh(id);
    await approve(id);
    const res = await root.patch(`${SITE}/${id}`, { url: "https://other.example/mcp" });
    expect(res.status).toBeLessThan(300);
    expect((await review(id)).prompts).toEqual([]);
  });
});
