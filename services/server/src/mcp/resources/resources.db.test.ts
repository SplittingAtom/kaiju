import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  fx,
  listTools,
  post,
  auth,
  useMcpWorld,
  world,
  type Body,
  type World,
} from "../mcp.test-helpers.js";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing");
  return value;
}

/**
 * KOBE-1119 (RS-1): the server's decision before each upstream resources/* request of the MCP
 * proxy. Off by default (CR-1), on in Workspaces with the connector unless their admin turns it
 * off (CR-3), URIs checked (CR-5), the read cap from the Site setting (CR-6), approved templates
 * only (CR-2), and every decision audited with the URI's hash and scheme only (CR-9).
 */
useMcpWorld();

async function resourceWorld(options: { site?: boolean; team?: boolean } = {}): Promise<World> {
  const w = await world();
  await fx.admin.query(
    `UPDATE connectors SET tools_hash = $2, resources_enabled = $3 WHERE id = $1`,
    [w.connector.id, "a".repeat(64), options.site ?? true],
  );
  await fx.admin.query(
    `UPDATE team_connectors SET resources_enabled = $3 WHERE team_id = $1 AND connector_id = $2`,
    [w.team, w.connector.id, options.team ?? true],
  );
  return w;
}

const ask = (w: World, body: Body, token = w.token) =>
  post(`/connectors/${w.connector.id}/resources`, { thread_id: w.threadId, ...body }, auth(token));

async function resourceAudits(team: string) {
  const { rows } = await fx.admin.query<{ action: string; target: Body }>(
    `SELECT action, target FROM audit_log WHERE team_id = $1 AND action LIKE 'mcp.resource_%' ORDER BY seq`,
    [team],
  );
  return rows;
}

const URI = "postgres://warehouse/customers/acme-corp";

describe("resource decisions (KOBE-1119)", () => {
  it("allows a read with the cap and audits only the URI's hash and scheme", async () => {
    const w = await resourceWorld();
    const res = await ask(w, { op: "resource_read", uri: URI, tool_call_id: "call-1" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      decision: "allow",
      op: "resource_read",
      connector: { id: w.connector.id, name: w.connector.name },
      tool: { pi_name: "read_mcp_resource" },
      max_bytes: 4 * 1024 * 1024,
    });
    const audits = await resourceAudits(w.team);
    expect(audits).toHaveLength(1);
    expect(must(audits[0]).action).toBe("mcp.resource_read");
    expect(must(audits[0]).target).toMatchObject({
      decision: "allowed",
      scheme: "postgres",
      uriSha256: createHash("sha256").update(URI).digest("hex"),
      maxBytes: 4 * 1024 * 1024,
    });
    expect(JSON.stringify(audits)).not.toContain("acme");
  });

  it("is off until a Site admin turns it on, and a Workspace admin can turn it off", async () => {
    for (const w of [await resourceWorld({ site: false }), await resourceWorld({ team: false })]) {
      const res = await ask(w, { op: "resource_list" });
      expect(res.json).toMatchObject({ decision: "deny", code: "not_available" });
      expect(must((await resourceAudits(w.team))[0]).target).toMatchObject({
        decision: "denied",
        kind: "resources",
      });
    }
  });

  it("refuses ui:// and malformed URIs, and a URI on a listing", async () => {
    const w = await resourceWorld();
    for (const uri of ["ui://app/view", "no-scheme", `file:///${"a".repeat(3000)}`]) {
      expect((await ask(w, { op: "resource_read", uri })).json).toMatchObject({
        decision: "deny",
        code: "invalid_input",
      });
    }
    expect((await ask(w, { op: "resource_list", uri: URI })).json).toMatchObject({
      code: "invalid_input",
    });
  });

  it("needs the thread's active run, with the connector not turned off", async () => {
    const w = await resourceWorld();
    expect((await ask(w, { op: "resource_list", thread_id: randomUUID() })).json).toMatchObject({
      code: "run_not_active",
    });
    await fx.admin.query(
      `INSERT INTO thread_connectors_off (team_id, thread_id, connector_id, turned_off_by)
       SELECT $1, $2, $3, owner_user_id FROM threads WHERE id = $2`,
      [w.team, w.threadId, w.connector.id],
    );
    expect((await ask(w, { op: "resource_list" })).json).toMatchObject({
      code: "connector_not_in_run",
    });
  });

  it("passes on only approved templates", async () => {
    const w = await resourceWorld();
    const def = (uriTemplate: string) => JSON.stringify({ uriTemplate, name: "t" });
    await fx.admin.query(
      `INSERT INTO connector_resource_templates (connector_id, uri_template, definition, pinned_hash, state, approved_at)
       VALUES ($1, 'db://a/{x}', $2::jsonb, $4, 'approved', now()),
              ($1, 'db://b/{x}', $3::jsonb, $4, 'pending', NULL)`,
      [w.connector.id, def("db://a/{x}"), def("db://b/{x}"), "b".repeat(64)],
    );
    const res = await ask(w, { op: "resource_templates" });
    expect(res.json).toMatchObject({
      decision: "allow",
      tool: { pi_name: "list_mcp_resource_templates" },
    });
    expect(res.json.templates).toEqual([{ uriTemplate: "db://a/{x}", name: "t" }]);
  });

  it("uses the Site's cap, never above the ceiling", async () => {
    const w = await resourceWorld();
    await fx.admin.query(
      `INSERT INTO site_settings (key, value) VALUES ('mcp.resource_read_max_mib', '64')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    );
    try {
      const res = await ask(w, { op: "resource_read", uri: URI });
      expect(res.json.max_bytes).toBe(16 * 1024 * 1024);
    } finally {
      await fx.admin.query(`DELETE FROM site_settings WHERE key = 'mcp.resource_read_max_mib'`);
    }
  });

  it("refuses another team's connector", async () => {
    const a = await resourceWorld();
    const b = await resourceWorld();
    const res = await post(
      `/connectors/${a.connector.id}/resources`,
      { op: "resource_list", thread_id: b.threadId },
      auth(b.token),
    );
    expect(res.json).toMatchObject({ decision: "deny", code: "connector_not_enabled" });
  });

  it("tells the proxy's tool listing whether resources are on here (KOBE-1120)", async () => {
    const on = await resourceWorld();
    expect((await listTools(on)).json).toMatchObject({ resources: true });
    for (const off of [
      await resourceWorld({ site: false }),
      await resourceWorld({ team: false }),
    ]) {
      const listed = await listTools(off);
      expect(listed.status).toBe(200);
      expect(listed.json.resources).toBeUndefined();
    }
  });
});
