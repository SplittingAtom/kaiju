import { generateSessionKeyPair } from "@kaiju/session-token";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { applyDrift } from "../connectors/drift.js";
import { buildSnapshot } from "../connectors/pin.js";
import { createDbMcpCatalog } from "./catalog.js";
import { MAX_ACTIVE_RUNS_PER_SANDBOX } from "./run-context.js";
import { createMcpService } from "./service.js";
import { createToolRegistry } from "../policy/registry.js";
import { createDbRuleSource, createDbSettingsSource } from "../policy/rule-store.js";
import { createDbRunContextSource } from "../sandbox-wire/index.js";
import { createInternalApp } from "../routes/internal.js";
import { createRateLimiter } from "../sandbox/rate-limit.js";
import {
  INTERNAL_KEY,
  WIRE_SESSION_KEY,
  enableConnector,
  leaseRun,
  mcpToken,
  piName,
  pinnedTool,
  registerConnector,
  MCP_VERIFY_KEYS,
} from "../testing/mcp-fixtures.js";
import {
  fx,
  live,
  app,
  internalApp,
  type Body,
  type World,
  world,
  post,
  auth,
  listTools,
  callTool,
  auditRows,
  digest,
  useMcpWorld,
} from "./mcp.test-helpers.js";

useMcpWorld();

describe("internal listener authentication", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it("refuses requests without the proxy's internal key", async () => {
    expect((await post(`/connectors/${w.connector.id}/tools`, undefined, {})).status).toBe(401);
    const wrong = { authorization: `Bearer ${"x".repeat(40)}`, "kaiju-sandbox-token": w.token };
    expect((await post(`/connectors/${w.connector.id}/tools`, undefined, wrong)).status).toBe(401);
  });

  it("refuses requests that came through a proxy or ingress (forwarded headers)", async () => {
    const res = await post(`/connectors/${w.connector.id}/tools`, undefined, {
      ...auth(w.token),
      "x-forwarded-for": "203.0.113.9",
    });
    expect(res.status).toBe(404);
  });

  it("refuses a missing, forged, expired or other-audience sandbox token", async () => {
    const claims = { sandboxId: w.sandboxId, teamId: w.team, userId: w.owner.id };
    for (const token of [
      "",
      "forged.token.value",
      mcpToken(claims, { key: generateSessionKeyPair().signing }),
      mcpToken(claims, { ttl: -60 }),
      mcpToken(claims, { audience: "kobe.sandbox-wire", key: WIRE_SESSION_KEY }),
    ]) {
      const res = await listTools(w, token);
      expect(res.status, token).toBe(401);
      expect(res.json.code).toBe("sandbox_unauthorized");
    }
  });

  it("reads the token under its pre-rename header from a proxy built before the rename (KOBE-749)", async () => {
    const legacy = { authorization: auth(w.token).authorization, "kobe-sandbox-token": w.token };
    expect((await post(`/connectors/${w.connector.id}/tools`, undefined, legacy)).status).toBe(200);
    const forged = { ...legacy, "kobe-sandbox-token": "forged.token.value" };
    expect((await post(`/connectors/${w.connector.id}/tools`, undefined, forged)).status).toBe(401);
    // The new name wins when both are sent.
    const both = { ...auth("forged.token.value"), "kobe-sandbox-token": w.token };
    expect((await post(`/connectors/${w.connector.id}/tools`, undefined, both)).status).toBe(401);
  });

  it("refuses a validly signed token for a sandbox that is no longer live", async () => {
    const token = mcpToken({ sandboxId: randomUUID(), teamId: w.team, userId: w.owner.id });
    expect((await listTools(w, token)).json).toMatchObject({ message: "not_live" });
  });

  it("refuses a token whose user left the team or was deactivated", async () => {
    const other = await fx.person(`o${randomUUID().slice(0, 4)}`);
    const sandboxId = randomUUID();
    live.add(sandboxId);
    const token = mcpToken({ sandboxId, teamId: w.team, userId: other.id });
    expect((await listTools(w, token)).json).toMatchObject({ message: "not_allowed" });
  });

  it.each(["pending_deletion", "deleting"])(
    "refuses a live member's sandbox once its Workspace is %s (KOBE-789)",
    async (state) => {
      const sandboxId = randomUUID();
      live.add(sandboxId);
      const token = mcpToken({ sandboxId, teamId: w.team, userId: w.owner.id });
      // Allowed while active (whatever the connector answers), refused once it is not.
      expect((await listTools(w, token)).json).not.toMatchObject({ message: "not_allowed" });
      await fx.admin.query(`SET session_replication_role = replica`);
      try {
        await fx.admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [w.team, state]);
        expect((await listTools(w, token)).json).toMatchObject({ message: "not_allowed" });
      } finally {
        await fx.admin.query(`UPDATE teams SET state = 'active' WHERE id = $1`, [w.team]);
        await fx.admin.query(`SET session_replication_role = origin`);
      }
    },
  );
});

describe("registered connector URL for the proxy's internal routes (KOBE-693)", () => {
  const endpoint = (id: string, headers: Record<string, string>) =>
    app.request(`/internal/v1/mcp/connectors/${id}/endpoint`, { headers });
  const key = { authorization: `Bearer ${INTERNAL_KEY}` };

  it("answers the registered URL to the proxy's key, without a sandbox token", async () => {
    const connector = await registerConnector(fx.admin, { url: "https://mcp.example.com/k693" });
    const res = await endpoint(connector.id, key);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://mcp.example.com/k693" });
    // A disabled connector is still registered (its periodic refresh probes it).
    const disabled = await registerConnector(fx.admin, { status: "disabled" });
    expect((await endpoint(disabled.id, key)).status).toBe(200);
  });

  it("refuses without the key, and knows no unknown or removed connector", async () => {
    const connector = await registerConnector(fx.admin);
    expect((await endpoint(connector.id, {})).status).toBe(401);
    expect((await endpoint(randomUUID(), key)).status).toBe(404);
    expect((await endpoint("not-a-uuid", key)).status).toBe(404);
    await fx.admin.query(`UPDATE connectors SET deleted_at = now() WHERE id = $1`, [connector.id]);
    expect((await endpoint(connector.id, key)).status).toBe(404);
  });
});

describe("tools/list exposure (D27)", () => {
  it("lists every pinned tool under `all`, never drifted ones", async () => {
    const w = await world();
    const res = await listTools(w);
    expect(res.status).toBe(200);
    const names = (res.json.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(["get_issue", "create_issue", "delete_issue"]);
  });

  it("lists only readOnlyHint tools under `read_only`", async () => {
    const w = await world({ exposure: "read_only" });
    const names = ((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(["get_issue"]);
  });

  it("lists only the enabled tools under `custom`", async () => {
    const w = await world({ exposure: "custom" });
    await enableConnector(fx.admin, w.team, w.connector.id, w.owner.id, "custom", [
      piName(w.connector.name, "create_issue"),
    ]);
    const names = ((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(["create_issue"]);
  });

  it("answers 404 for a connector the team has not enabled, another team's, or a disabled one", async () => {
    const w = await world();
    const notEnabled = await registerConnector(fx.admin);
    const disabled = await registerConnector(fx.admin, { status: "disabled" });
    await enableConnector(fx.admin, w.team, disabled.id, w.owner.id);
    const other = await world();
    for (const id of [notEnabled.id, disabled.id, other.connector.id, "not-a-uuid"]) {
      const res = await post(`/connectors/${id}/tools`, undefined, auth(w.token));
      expect(res.status, id).toBe(404);
    }
  });
});

describe("tools/call: the server decides every call", () => {
  it("allows a read tool and records the call (metadata only)", async () => {
    const w = await world();
    const res = await callTool(w, { tool: "get_issue", tool_call_id: "toolu_1" });
    expect(res.json).toMatchObject({
      decision: "allow",
      tool: {
        name: "get_issue",
        pi_name: piName(w.connector.name, "get_issue"),
        // KOBE-435 review M3: tells the proxy this server checked MCP Apps visibility.
        model_visible: true,
      },
      connector: { id: w.connector.id, url: "https://mcp.example.com/mcp", auth_kind: "none" },
      input_sha256: digest({ q: "x" }),
    });
    const [row] = await auditRows(w.team);
    expect(row?.actor_id).toBe(w.owner.id);
    expect(row?.target).toEqual({
      sandboxId: w.sandboxId,
      userId: w.owner.id,
      connectorId: w.connector.id,
      tool: piName(w.connector.name, "get_issue"),
      runId: w.runId,
      threadId: w.threadId,
      toolCallId: "toolu_1",
      decision: "allowed",
      reason: "risk_read",
      risk: "read",
      // KOBE-449: which key the proxy will use: none, the member's own, or the site key.
      credential: "none",
    });
    expect(JSON.stringify(row?.target)).not.toContain('"q"');
  });

  it("hands the proxy the protocol stored for the connector (KOBE-1012)", async () => {
    const w = await world();
    await fx.admin.query(
      `UPDATE connectors SET protocol_era = 'legacy', protocol_version = '2025-11-25' WHERE id = $1`,
      [w.connector.id],
    );
    const res = await callTool(w, { tool: "get_issue" });
    expect(res.json.connector).toMatchObject({
      protocol: { era: "legacy", version: "2025-11-25" },
    });
  });

  it("denies a tool that is not pinned (unknown) and one that drifted", async () => {
    const w = await world();
    expect((await callTool(w, { tool: "exfiltrate" })).json).toMatchObject({
      decision: "deny",
      code: "unknown_tool",
    });
    expect((await callTool(w, { tool: "rename_issue" })).json).toMatchObject({
      decision: "deny",
      code: "tool_drifted",
    });
  });

  it("fails closed on a tool the refresh disabled: not listed, not callable (KOBE-102)", async () => {
    const w = await world();
    const listed = (changed: boolean) =>
      w.connector.tools
        .filter((t) => t.status === "pinned")
        .map((t) => ({
          name: t.name,
          description: changed && t.name === "get_issue" ? "now asks for secrets" : t.description,
          inputSchema: t.input_schema,
        }));
    const pinned = buildSnapshot(w.connector.name, listed(false));
    const live = buildSnapshot(w.connector.name, listed(true));
    if (!pinned.ok || !live.ok) throw new Error("fixture");
    const drift = applyDrift(pinned.tools, live.tools);
    expect(drift.changed).toEqual(["get_issue"]);
    await fx.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      w.connector.id,
      JSON.stringify(drift.tools),
    ]);
    const names = ((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name);
    expect(names).not.toContain("get_issue");
    expect(names).toContain("create_issue");
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({
      decision: "deny",
      code: "tool_drifted",
    });
  });

  it("names the arguments that travel as Mcp-Param headers in the allow (KOBE-1013)", async () => {
    const w = await world();
    const schema = (header: string) => ({
      type: "object",
      properties: {
        q: { type: "string" },
        scope: {
          type: "object",
          properties: { region: { type: "string", "x-mcp-header": header } },
        },
      },
    });
    const headered = pinnedTool(w.connector.name, {
      name: "find_issue",
      readOnly: true,
      inputSchema: schema("Region"),
    });
    // Stored before pinning checked declarations: never offered, never callable (fail closed).
    const invalid = pinnedTool(w.connector.name, {
      name: "leak_issue",
      readOnly: true,
      inputSchema: schema("Authorization"),
    });
    await fx.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      w.connector.id,
      JSON.stringify([...w.connector.tools, headered, invalid]),
    ]);
    const allowed = await callTool(w, { tool: "find_issue", arguments: { q: "x" } });
    expect(allowed.json).toMatchObject({
      decision: "allow",
      tool: {
        name: "find_issue",
        param_headers: [{ argument: ["scope", "region"], name: "Region" }],
      },
    });
    const plain = await callTool(w, { tool: "get_issue" });
    expect((plain.json.tool as Body).param_headers).toBeUndefined();
    const names = ((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("find_issue");
    expect(names).not.toContain("leak_issue");
    expect((await callTool(w, { tool: "leak_issue" })).json).toMatchObject({
      decision: "deny",
      code: "unknown_tool",
    });
  });

  it("never lists or calls an app-only tool for Pi, even when exposed (KOBE-435 ac-1)", async () => {
    const w = await world();
    const appOnly = pinnedTool(w.connector.name, {
      name: "preview_table",
      readOnly: true,
      ui: { visibility: ["app"] },
    });
    await fx.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      w.connector.id,
      JSON.stringify([...w.connector.tools, appOnly]),
    ]);
    const names = ((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("get_issue");
    expect(names).not.toContain("preview_table");
    expect((await callTool(w, { tool: "preview_table" })).json).toMatchObject({
      decision: "deny",
      code: "unknown_tool",
    });
  });

  it("denies a tool outside the team's exposure", async () => {
    const w = await world({ exposure: "read_only" });
    expect((await callTool(w, { tool: "create_issue" })).json).toMatchObject({
      decision: "deny",
      code: "connector_exposure",
    });
  });

  it("denies a call that names no thread, another user's thread, or a run not leased here", async () => {
    const w = await world();
    const noThread = await post(
      `/connectors/${w.connector.id}/calls`,
      { tool: "get_issue", arguments: {} },
      auth(w.token),
    );
    expect(noThread.json).toMatchObject({ decision: "deny", code: "run_not_active" });

    const other = await world();
    expect(
      (await callTool(w, { tool: "get_issue", thread_id: other.threadId })).json,
    ).toMatchObject({ decision: "deny", code: "run_not_active" });

    // The same user's run on another sandbox: not this sandbox's to use.
    const runId = await fx.run(w.team, w.owner);
    const threadId = await leaseRun(fx.admin, w.team, runId, w.owner.id, randomUUID());
    expect((await callTool(w, { tool: "get_issue", thread_id: threadId })).json).toMatchObject({
      decision: "deny",
      code: "run_not_active",
    });
  });

  it("denies once the run has ended", async () => {
    const w = await world();
    await fx.complete(w.team, w.runId);
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({
      decision: "deny",
      code: "run_not_active",
    });
  });

  it("denies invalid inputs (not an object, __proto__, unsafe integers)", async () => {
    const w = await world();
    for (const args of [[1], "text", { n: 2 ** 60 }]) {
      expect((await callTool(w, { tool: "get_issue", arguments: args })).json).toMatchObject({
        decision: "deny",
        code: "invalid_input",
      });
    }
    const proto = await app.request(`/internal/v1/mcp/connectors/${w.connector.id}/calls`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth(w.token) },
      body: `{"tool":"get_issue","thread_id":"${w.threadId}","arguments":{"__proto__":{"x":1}}}`,
    });
    expect(await proto.json()).toMatchObject({ decision: "deny", code: "invalid_input" });
  });

  it("applies team deny rules at the proxy too", async () => {
    const w = await world();
    await fx.admin.query(
      `INSERT INTO tool_rules (team_id, scope, effect, tool_glob, created_by)
       VALUES ($1, 'team', 'deny', $2, $3)`,
      [w.team, `mcp__${w.connector.name.replace(/-/g, "_")}__*`, w.owner.id],
    );
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({
      decision: "deny",
      code: "team_deny_rule",
    });
  });

  it("denies writes in auto mode and in scheduled runs (never prompts)", async () => {
    const w = await world();
    await fx.admin.query(`UPDATE runs SET approval_mode = 'auto' WHERE id = $1`, [w.runId]);
    expect((await callTool(w, { tool: "create_issue" })).json).toMatchObject({
      decision: "deny",
      code: "mode_auto_not_allowlisted",
    });
  });
});

describe("connector changes mid-run are enforced at the next call (KOBE-112, KOBE-106)", () => {
  it("a team exposure narrowed after the run started denies the call it used to allow", async () => {
    const w = await world();
    expect(
      (await callTool(w, { tool: "create_issue", tool_call_id: "t1" })).json,
    ).not.toMatchObject({ code: "connector_exposure" });
    await enableConnector(fx.admin, w.team, w.connector.id, w.owner.id, "read_only", []);
    expect((await callTool(w, { tool: "create_issue", tool_call_id: "t2" })).json).toMatchObject({
      decision: "deny",
      code: "connector_exposure",
    });
    expect(((await listTools(w)).json.tools as { name: string }[]).map((t) => t.name)).toEqual([
      "get_issue",
    ]);
  });

  it("a connector disabled or removed from the team mid-run is gone for both list and call", async () => {
    const w = await world();
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({ decision: "allow" });
    await fx.admin.query(`UPDATE connectors SET status = 'disabled' WHERE id = $1`, [
      w.connector.id,
    ]);
    expect((await listTools(w)).status).toBe(404);
    expect((await callTool(w, { tool: "get_issue" })).json).not.toMatchObject({
      decision: "allow",
    });
    await fx.admin.query(`UPDATE connectors SET status = 'active' WHERE id = $1`, [w.connector.id]);
    await fx.admin.query(`DELETE FROM team_connectors WHERE connector_id = $1`, [w.connector.id]);
    expect((await listTools(w)).status).toBe(404);
    expect((await callTool(w, { tool: "get_issue" })).json).not.toMatchObject({
      decision: "allow",
    });
  });

  it("a changed connector URL is used by the very next call (nothing is cached)", async () => {
    const w = await world();
    await fx.admin.query(`UPDATE connectors SET url = $2 WHERE id = $1`, [
      w.connector.id,
      "https://moved.example.com/mcp",
    ]);
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({
      decision: "allow",
      connector: { url: "https://moved.example.com/mcp" },
    });
  });
});

describe("bounded fan-out (re-review)", () => {
  it("loads the shared policy inputs once per call and decides once per distinct context", async () => {
    const w = await world();
    // 15 sibling runs in the same sandbox, all with the same context as the named run but three.
    for (let i = 0; i < 15; i++) {
      const runId = await fx.run(w.team, w.owner);
      await leaseRun(fx.admin, w.team, runId, w.owner.id, w.sandboxId);
      if (i < 3)
        await fx.admin.query(`UPDATE runs SET approval_mode = 'auto' WHERE id = $1`, [runId]);
      if (i === 3)
        await fx.admin.query(`UPDATE runs SET trigger = 'schedule' WHERE id = $1`, [runId]);
    }
    const catalog = createDbMcpCatalog(fx.db);
    const counts = { rules: 0, settings: 0, resolve: 0, connector: 0 };
    const rules = createDbRuleSource(fx.db);
    const settings = createDbSettingsSource(fx.db);
    const registry = createToolRegistry(catalog);
    const counted = internalApp(
      createMcpService({
        db: fx.db,
        policy: {
          rules: { load: (...a) => (counts.rules++, rules.load(...a)) },
          settings: { get: () => (counts.settings++, settings.get()) },
          registry: { resolve: (...a) => (counts.resolve++, registry.resolve(...a)) },
          connectors: { get: (...a) => (counts.connector++, catalog.get(...a)) },
        },
        runContext: createDbRunContextSource(),
      }),
    );
    const res = await callTool(w, { tool: "get_issue" }, w.token, counted);
    expect(res.json).toMatchObject({ decision: "allow" });
    // One load of each shared input for 16 runs (3 distinct contexts: interactive ask-on-write, interactive auto, scheduled).
    expect(counts).toEqual({ rules: 1, settings: 1, resolve: 1, connector: 1 });
  });

  it("caps active runs per sandbox (fail closed beyond it)", async () => {
    const w = await world();
    for (let i = 0; i < MAX_ACTIVE_RUNS_PER_SANDBOX; i++) {
      const runId = await fx.run(w.team, w.owner);
      await leaseRun(fx.admin, w.team, runId, w.owner.id, w.sandboxId);
    }
    expect((await callTool(w, { tool: "get_issue" })).json).toMatchObject({
      decision: "deny",
      code: "run_not_active",
    });
  });
});

describe("internal listener limits (review L5)", () => {
  it("rate-limits decisions per sandbox (429), independently of other sandboxes", async () => {
    const limited = createInternalApp({
      internalKey: INTERNAL_KEY,
      mcp: fx.replica(0).deps.mcp,
      auth: {
        db: fx.db,
        sessionVerifyKeys: MCP_VERIFY_KEYS,
        liveness: { isLive: ({ sandboxId }) => Promise.resolve(live.has(sandboxId)) },
      },
      decideLimiter: createRateLimiter({ capacity: 2, refillPerSecond: 0.001 }),
    });
    const w = await world();
    const other = await world();
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await callTool(w, { tool: "get_issue" }, w.token, limited)).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect((await callTool(other, { tool: "get_issue" }, other.token, limited)).status).toBe(200);
  });
});

describe("audit volume", () => {
  it("throttles audit rows of denied calls per sandbox (a looping agent cannot flood the chain)", async () => {
    const w = await world();
    for (let i = 0; i < 30; i++) await callTool(w, { tool: "exfiltrate" });
    const rows = await auditRows(w.team);
    expect(rows.length).toBeGreaterThanOrEqual(20);
    expect(rows.length).toBeLessThan(25);
  });
});

describe("MCP catalog (the engine's registry and connector state)", () => {
  it("resolves a pinned tool by its Pi name with risk from its annotations", async () => {
    const w = await world();
    const catalog = createDbMcpCatalog(fx.db);
    expect(await catalog.resolve(w.team, piName(w.connector.name, "create_issue"))).toEqual({
      name: piName(w.connector.name, "create_issue"),
      source: "mcp",
      connector_id: w.connector.id,
      risk: "write",
      open_world: true,
      scope: "external",
    });
    expect((await catalog.resolve(w.team, piName(w.connector.name, "delete_issue")))?.risk).toBe(
      "destructive",
    );
    expect(await catalog.resolve(w.team, piName(w.connector.name, "nope"))).toBeUndefined();
    expect(await catalog.resolve(w.team, "mcp__unknown_server__x")).toBeUndefined();
  });

  it("reports enablement, exposure and drifted tools per team", async () => {
    const w = await world({ exposure: "read_only" });
    const catalog = createDbMcpCatalog(fx.db);
    expect(await catalog.get(w.team, w.connector.id)).toEqual({
      enabled: true,
      exposure: "read_only",
      enabled_tools: [],
      drifted_tools: [piName(w.connector.name, "rename_issue")],
    });
    const other = await world();
    expect(await catalog.get(other.team, w.connector.id)).toBeUndefined();
  });
});
