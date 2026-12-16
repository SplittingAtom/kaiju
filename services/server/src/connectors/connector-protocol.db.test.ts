import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInternalApp } from "../routes/internal.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { INTERNAL_KEY, MCP_VERIFY_KEYS } from "../testing/mcp-fixtures.js";
import { loadTeamConnector } from "../mcp/catalog.js";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import type { ProbeResult } from "./probe.js";
import { recheckProtocols, requestProtocolRecheck } from "./protocol-recheck.js";
import { refreshConnector } from "./refresh.js";

/**
 * Per-connector MCP protocol (KOBE-1012, MCP-1b): the pinning probe and the refresh record the
 * era and version next to the pinned snapshot; a change without tool changes is audited only
 * (Chris D-2), with tool changes the drift rules apply as before; calls read it; a call that
 * found it stale asks for a re-probe, which the refresh job runs soon, at most once per window.
 */
const BASE = "/v1/site/connectors";
const teamId = randomUUID();
let h: Harness;
let root: TestBrowser;
let rootId = "";
let internal: ReturnType<typeof createInternalApp>;
let probeAnswer: () => ProbeResult = () => ({ ok: false, failure: "proxy_unavailable" });
let probes = 0;
const quiet = { info: () => undefined, warn: () => undefined };

const MODERN = { era: "modern", version: "2026-07-28", discover: { ttlMs: 60000 } } as const;
const LEGACY = { era: "legacy", version: "2025-11-25" } as const;
const tool = (name: string, description = "d") => ({
  name,
  description,
  inputSchema: { type: "object" },
});

beforeAll(async () => {
  h = await openHarness({
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async () => {
        probes += 1;
        return probeAnswer();
      },
    },
  });
  rootId = await h.createUser("root@protocol.test", "admin");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'proto', 'Proto')`, [teamId]);
  root = await h.signIn("root@protocol.test");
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

const register = async (name: string, protocol: ProbeResult) => {
  probeAnswer = () => protocol;
  const res = await root.post(BASE, { name, url: `https://${name}.example/mcp`, authKind: "none" });
  expect(res.status).toBe(201);
  return res.json.connector.id as string;
};
const columns = async (id: string) =>
  (
    await h.admin.query(
      `SELECT protocol_era, protocol_version, protocol_discover, protocol_recheck_at
         FROM connectors WHERE id = $1`,
      [id],
    )
  ).rows[0] as {
    protocol_era: string | null;
    protocol_version: string | null;
    protocol_discover: unknown;
    protocol_recheck_at: Date | null;
  };
const events = async (id: string, action: string) =>
  (
    await h.admin.query(
      `SELECT actor_kind, target FROM audit_log WHERE action = $1 AND target->>'connectorId' = $2 ORDER BY seq`,
      [action, id],
    )
  ).rows as { actor_kind: string; target: Record<string, unknown> }[];
const refresh = (id: string) => refreshConnector(h.deps.database.db, h.deps.connectorProbe, id);
const internalPost = (path: string) =>
  internal.request(path, { method: "POST", headers: { authorization: `Bearer ${INTERNAL_KEY}` } });

describe("pinning records the protocol (KOBE-1012)", () => {
  it("stores the era, version and discover result and shows the version to site admins", async () => {
    const id = await register("proto-pin", { ok: true, tools: [tool("a")], protocol: MODERN });
    expect(await columns(id)).toMatchObject({
      protocol_era: "modern",
      protocol_version: "2026-07-28",
      protocol_discover: { ttlMs: 60000 },
      protocol_recheck_at: null,
    });
    const shown = (await root.get(`${BASE}/${id}`)).json.connector;
    expect(shown).toMatchObject({ protocolEra: "modern", protocolVersion: "2026-07-28" });
    expect(shown.protocolDiscover).toBeUndefined();
  });

  it("is cleared with the pins when the URL changes, and recorded again by the new pin", async () => {
    const id = await register("proto-move", { ok: true, tools: [tool("a")], protocol: MODERN });
    probeAnswer = () => ({ ok: false, failure: "unreachable" });
    await root.patch(`${BASE}/${id}`, { url: "https://proto-moved.example/mcp" });
    expect(await columns(id)).toMatchObject({ protocol_era: null, protocol_version: null });
    probeAnswer = () => ({ ok: true, tools: [tool("a")], protocol: LEGACY });
    await root.post(`${BASE}/${id}/pin`, {});
    expect(await columns(id)).toMatchObject({
      protocol_era: "legacy",
      protocol_version: "2025-11-25",
      protocol_discover: null,
    });
  });
});

describe("refresh and the protocol (KOBE-1012, D-2)", () => {
  it("audits a version change without tool changes and holds nothing for re-approval", async () => {
    const id = await register("proto-ver", { ok: true, tools: [tool("a")], protocol: LEGACY });
    probeAnswer = () => ({ ok: true, tools: [tool("a")], protocol: MODERN });
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(await columns(id)).toMatchObject({ protocol_era: "modern" });
    const snapshot = (
      await h.admin.query(`SELECT tools_snapshot FROM connectors WHERE id = $1`, [id])
    ).rows[0].tools_snapshot as { status: string }[];
    expect(snapshot.map((t) => t.status)).toEqual(["pinned"]);
    expect(await events(id, "mcp.connector.drift")).toEqual([]);
    expect((await events(id, "mcp.connector.protocol_changed")).map((e) => e)).toEqual([
      {
        actor_kind: "system",
        target: {
          connectorId: id,
          name: "proto-ver",
          era: "modern",
          version: "2026-07-28",
          previousEra: "legacy",
          previousVersion: "2025-11-25",
          toolsChanged: false,
        },
      },
    ]);
    // The same protocol again (a new discover result too) is no event.
    probeAnswer = () => ({
      ok: true,
      tools: [tool("a")],
      protocol: { ...MODERN, discover: { ttlMs: 1 } },
    });
    await refresh(id);
    expect(await events(id, "mcp.connector.protocol_changed")).toHaveLength(1);
    expect((await columns(id)).protocol_discover).toEqual({ ttlMs: 1 });
  });

  it("with tool changes, the drift rules apply and the protocol change is audited too", async () => {
    const id = await register("proto-drift", { ok: true, tools: [tool("a")], protocol: LEGACY });
    probeAnswer = () => ({ ok: true, tools: [tool("a", "new")], protocol: MODERN });
    expect(await refresh(id)).toMatchObject({ status: "drifted", changed: 1 });
    expect(await events(id, "mcp.connector.drift")).toHaveLength(1);
    expect((await events(id, "mcp.connector.protocol_changed"))[0]?.target).toMatchObject({
      toolsChanged: true,
    });
  });

  it("keeps the stored record when the prober reports none (an older proxy)", async () => {
    const id = await register("proto-old", { ok: true, tools: [tool("a")], protocol: LEGACY });
    probeAnswer = () => ({ ok: true, tools: [tool("a")] });
    await refresh(id);
    expect(await columns(id)).toMatchObject({ protocol_era: "legacy" });
    expect(await events(id, "mcp.connector.protocol_changed")).toEqual([]);
  });

  it("records a first protocol on refresh without an event (connectors pinned before 1b)", async () => {
    const id = await register("proto-first", { ok: true, tools: [tool("a")] });
    expect(await columns(id)).toMatchObject({ protocol_era: null });
    probeAnswer = () => ({ ok: true, tools: [tool("a")], protocol: LEGACY });
    await refresh(id);
    expect(await columns(id)).toMatchObject({ protocol_era: "legacy" });
    expect(await events(id, "mcp.connector.protocol_changed")).toEqual([]);
  });
});

describe("calls read the stored protocol (KOBE-1012)", () => {
  it("carries it on the registry endpoint lookup and the team connector", async () => {
    const id = await register("proto-call", { ok: true, tools: [tool("a")], protocol: MODERN });
    await h.admin.query(
      `INSERT INTO team_connectors (team_id, connector_id, exposure, enabled_by) VALUES ($1, $2, 'all', $3)`,
      [teamId, id, rootId],
    );
    const res = await internal.request(`/internal/v1/mcp/connectors/${id}/endpoint`, {
      headers: { authorization: `Bearer ${INTERNAL_KEY}` },
    });
    expect(await res.json()).toEqual({
      url: "https://proto-call.example/mcp",
      protocol: MODERN,
    });
    const loaded = await loadTeamConnector(h.deps.database.db, teamId, id);
    expect(loaded?.protocol).toEqual(MODERN);
  });
});

describe("a call that found the protocol stale asks for a re-probe (KOBE-1012)", () => {
  it("flags the connector once per window; the job re-probes it and clears the flag", async () => {
    const id = await register("proto-stale", { ok: true, tools: [tool("a")], protocol: LEGACY });
    // Just probed: a mismatch report inside the window is not a new re-probe.
    expect(await requestProtocolRecheck(h.deps.database.db, id)).toBe(false);
    await h.admin.query(
      `UPDATE connectors SET refreshed_at = now() - interval '1 hour', updated_at = now() - interval '1 hour' WHERE id = $1`,
      [id],
    );
    const res = await internalPost(`/internal/v1/mcp/connectors/${id}/protocol-mismatch`);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ requested: true });
    expect((await columns(id)).protocol_recheck_at).not.toBeNull();
    // A second report while one is pending changes nothing.
    expect(await requestProtocolRecheck(h.deps.database.db, id)).toBe(false);

    probeAnswer = () => ({ ok: true, tools: [tool("a")], protocol: MODERN });
    const before = probes;
    const ran = await recheckProtocols(h.deps.database.db, h.deps.connectorProbe, quiet);
    expect(ran).toBeGreaterThanOrEqual(1);
    expect(probes).toBeGreaterThan(before);
    expect(await columns(id)).toMatchObject({ protocol_era: "modern", protocol_recheck_at: null });
    expect(await events(id, "mcp.connector.protocol_changed")).toHaveLength(1);
    // Nothing flagged: the next tick probes nothing.
    const after = probes;
    await recheckProtocols(h.deps.database.db, h.deps.connectorProbe, quiet);
    expect(probes).toBe(after);
  });

  it("flags a connector again when its refresh lock is held elsewhere (review M3)", async () => {
    const id = await register("proto-busy", { ok: true, tools: [tool("a")], protocol: LEGACY });
    await h.admin.query(`UPDATE connectors SET protocol_recheck_at = now() WHERE id = $1`, [id]);
    const busy = { runExclusive: async () => ({ ran: false }) } as unknown as ReconcileLock;
    const before = probes;
    await recheckProtocols(h.deps.database.db, h.deps.connectorProbe, quiet, {
      connectorLock: () => busy,
    });
    expect(probes).toBe(before);
    expect((await columns(id)).protocol_recheck_at).not.toBeNull();
    await h.admin.query(`UPDATE connectors SET protocol_recheck_at = NULL WHERE id = $1`, [id]);
  });

  it("rejects an era without a version (check constraint, review M1)", async () => {
    const id = await register("proto-check", { ok: true, tools: [tool("a")] });
    await expect(
      h.admin.query(`UPDATE connectors SET protocol_era = 'modern' WHERE id = $1`, [id]),
    ).rejects.toThrow(/connectors_protocol/);
  });

  it("needs the internal key and a known connector", async () => {
    const res = await internal.request(
      `/internal/v1/mcp/connectors/${randomUUID()}/protocol-mismatch`,
      { method: "POST" },
    );
    expect(res.status).toBe(401);
    const unknown = await internalPost(
      `/internal/v1/mcp/connectors/${randomUUID()}/protocol-mismatch`,
    );
    expect(unknown.status).toBe(202);
    expect(await unknown.json()).toEqual({ requested: false });
  });
});
